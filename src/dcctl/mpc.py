"""24 h receding-horizon LP for the greenhouse / heat-store plant (ARCH: "MPC (control module; formulation EXACT)").

Pure module: builds the LP from its inputs and solves it with ``scipy.optimize.linprog(method="highs")``. It is not
wired into ``decide`` here (``control.mpc_policy`` does that). All physics comes from ``dccore.rules``; it never imports
``dcsim`` (AC18).

Variables per block k (kW averages): g (DC -> greenhouse), c (tank charge), d (tank discharge), y (dry cooler),
w (tower), b (boiler heat), u (training served), s_lo / s_hi (K comfort slack), plus the states T_{k+1}, E_{k+1}.

Amendment 2026-12-10 (model fidelity; weights unchanged):

(a) causality: ``sum_{j<=k} u_j dt_j <= B + TRAINING_MEAN_KW*scale*(t_k + dt_k - now)/h`` for every block k (the LP
    cannot serve training work that has not arrived yet).
(b) running jobs cannot be stopped: ``u_0 >= training_kw`` (``latest.training_kw``, clipped to the training capacity
    and to what (a) allows in block 0, so a job that finishes inside block 0 never makes the LP infeasible).
(c) nothing waiting (``training_min_slack_min >= 1440``): ``u_0 <= training_kw`` (block 0 runs exactly what runs).
(d) boiler fidelity. The command sends the boiler thermostat ``sp_b = default_boiler_setpoint_c(heating_sp, leads)``
    (``leads = latest.gh_pump_ok``); the real P-boiler only fires below sp_b, so gas cannot buy comfort between sp_b
    and heating_sp. The exact relation ("b > 0 only while T < sp_b") is non-convex, so the LP uses this linear form.
    A boiler-lift state Z (``Z_{k+1} = a_k Z_k + (1 - a_k) b_k / UA``, ``Z_0 = 0``) is the part of T that gas has
    added since ``now`` (superposition in the linear ZOH model), so ``T - Z`` is the DC-only temperature. Comfort:
      ``T_{k+1} + s_lo >= sp_b``                       gas and DC heat both count: gas holds the boiler setpoint;
      ``mean_k(T - Z) + s_band >= heating_sp``          only while sp_b < heating_sp: the band above sp_b is DC heat
    where ``mean_k(X) = (1 - phi_k)(Tout_k + (g_k + d_k + solar_k)/UA) + phi_k X_k``, ``phi_k = (1 - a_k) C/(UA dt_k)``
    is the exact ZOH block mean of the DC-only temperature (X_k = T_k - Z_k, X_0 = T0). s_lo and s_band are both
    weighted ``W_COMFORT`` per K.h. Gas never earns anything above sp_b (b only reduces s_lo), matching the plant
    thermostat. The block MEAN (not the block-end sample) is used for the band because with gas holding sp_b the LP
    is otherwise indifferent to WHEN DC heat is delivered, and end sampling values a kWh in a 15 min block ~12 % below
    one in a 60 min block, which made the LP store DC heat in the fine blocks while burning gas. Approximation: while
    the DC-only temperature is below sp_b, s_band also counts that depth, i.e. DC heat is over-valued in deep cold
    (W_COMFORT/K on top of the gas it displaces); that only pushes DC heat to the greenhouse sooner, never towards gas.
    When the boiler does not lead (pump fault: sp_b == heating_sp) s_band is fixed at 0 and only the first bound
    (now ``T_{k+1} + s_lo >= heating_sp``, the original ARCH form) remains.
(e) command mapping lives in ``dcctl.policy._mpc_command``.
"""

from __future__ import annotations

import math
import time
from dataclasses import dataclass
from datetime import datetime, timedelta

import numpy as np
from scipy.optimize import linprog

from dccore import constants as C
from dccore import rules
from dccore.contracts import Overrides, Reading, SiteConfig, WeatherForecast

_PLAN_BLOCKS = 8  # blocks reported in ``MpcPlan.to_dict`` (ARCH: Decision.plan)
_TIE_BREAK = 1e-4  # prefer serving training earlier (objective term 1e-4 * k * u)

# variable layout: name -> position (column index = pos * K + k); Z = boiler lift (K), SBAND = band slack (K)
_G, _C, _D, _Y, _W, _B, _U, _SLO, _SHI, _T, _E, _Z, _SBAND = range(13)
_NVAR = 13


@dataclass(frozen=True)
class MpcPlan:
    status: str  # "optimal" | "infeasible" | "time_limit" | "error"
    ok: bool
    g: tuple[float, ...]
    c: tuple[float, ...]
    d: tuple[float, ...]
    y: tuple[float, ...]
    w: tuple[float, ...]
    b: tuple[float, ...]
    u: tuple[float, ...]
    T: tuple[float, ...]  # T_1 .. T_K
    E: tuple[float, ...]  # E_1 .. E_K
    objective: float
    forecast_issued_at: datetime | None
    solve_ms: float  # build + solve wall time
    blocks_min: tuple[int, ...]

    def to_dict(self) -> dict:
        n = _PLAN_BLOCKS
        return {
            "forecast_issued_at": self.forecast_issued_at.strftime("%Y-%m-%dT%H:%M:%SZ")
            if self.forecast_issued_at is not None
            else None,
            "blocks_min": list(self.blocks_min[:n]),
            "g": list(self.g[:n]),
            "c": list(self.c[:n]),
            "d": list(self.d[:n]),
            "b": list(self.b[:n]),
            "u": list(self.u[:n]),
            "T": list(self.T[:n]),
            "E": list(self.E[:n]),
            "objective": self.objective,
            "status": self.status,
            "solve_ms": self.solve_ms,
        }


def _failed(status: str, issued: datetime | None, t0: float) -> MpcPlan:
    empty: tuple[float, ...] = ()
    return MpcPlan(
        status=status, ok=False, g=empty, c=empty, d=empty, y=empty, w=empty, b=empty, u=empty, T=empty, E=empty,
        objective=0.0, forecast_issued_at=issued, solve_ms=(time.perf_counter() - t0) * 1000.0,
        blocks_min=tuple(C.MPC_BLOCKS_MIN),
    )  # fmt: skip


def _clip(x: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, x))


def solve_plan(
    *,
    sim_now: datetime,
    latest: Reading,
    site: SiteConfig,
    forecast: WeatherForecast | None,
    heating_sp: float,
    overrides: Overrides,
    time_limit_s: float | None = None,
) -> MpcPlan:
    """Build and solve the ARCH MPC LP. Raises ValueError only for an unknown greenhouse temperature (caller's
    problem); infeasibility, time limit or any solver trouble returns ``ok=False`` with a status."""
    if latest.gh_temp_c is None:
        raise ValueError("MPC needs a known greenhouse temperature (latest.gh_temp_c is None)")
    t_wall = time.perf_counter()
    issued = forecast.issued_at if forecast is not None else None
    try:
        return _solve(sim_now, latest, site, forecast, heating_sp, overrides, time_limit_s, t_wall)
    except Exception:  # noqa: BLE001 - never raise on solver trouble
        return _failed("error", issued, t_wall)


def _solve(
    sim_now: datetime,
    latest: Reading,
    site: SiteConfig,
    forecast: WeatherForecast | None,
    heating_sp: float,
    overrides: Overrides,
    time_limit_s: float | None,
    t_wall: float,
) -> MpcPlan:
    blocks = tuple(C.MPC_BLOCKS_MIN)
    K = len(blocks)
    dt_h = np.array([m / 60.0 for m in blocks])  # block lengths, hours
    starts_min = np.concatenate(([0], np.cumsum(blocks)[:-1]))
    ends_min = np.cumsum(blocks)

    scale = rules.workload_scale(site)
    ua = rules.gh_ua_kw_per_k(site)
    cap_c = rules.gh_heat_capacity_kwh_per_k(site)
    lam = rules.tank_loss_kw(1.0)  # standing loss fraction per hour
    t0_gh = float(latest.gh_temp_c)  # type: ignore[arg-type]
    e0 = _clip(float(latest.tank_soc_kwh), 0.0, site.tank_capacity_kwh)

    # --- operator overrides (heating_sp already overridden by the caller) -> caps
    gh_cap = rules.gh_loop_capacity_kw(latest.gh_pump_ok, site)  # 0 on pump fault (tank can still charge)
    if overrides.gh_max_kw is not None:
        lo, hi = rules.override_bounds("gh_max_kw", site)
        gh_cap = min(gh_cap, _clip(overrides.gh_max_kw, lo, hi))
    dry_ov = None
    if overrides.dry_max_kw is not None:
        lo, hi = rules.override_bounds("dry_max_kw", site)
        dry_ov = _clip(overrides.dry_max_kw, lo, hi)

    # --- per-block inputs
    t_out = np.empty(K)
    sw = np.empty(K)
    load = np.empty(K)
    for k in range(K):
        t_k = sim_now + timedelta(minutes=int(starts_min[k]))
        t_end = sim_now + timedelta(minutes=int(ends_min[k]))
        mid = t_k + timedelta(minutes=blocks[k] / 2)
        if forecast is not None:
            t_out[k] = forecast.temp_at(mid)
            sw[k] = forecast.sw_mean(t_k, t_end)
        else:  # persistence of the latest observation
            t_out[k] = latest.t_out_c
            sw[k] = latest.sw_wm2
        load[k] = rules.inference_mean_kw(mid, site.lon, site)
    dry_cap = np.array([rules.dry_capacity_kw(float(t), site) for t in t_out])
    if dry_ov is not None:
        dry_cap = np.minimum(dry_cap, dry_ov)
    solar = np.array([rules.solar_gain_kw(float(s), site) for s in sw])
    a = np.exp(-ua * dt_h / cap_c)

    train_cap = C.TRAINING_CAPACITY_KW * scale
    backlog = max(0.0, float(latest.training_backlog_kwh))
    train_mean = C.TRAINING_MEAN_KW * scale
    train_energy = backlog + train_mean * 24.0
    # (a) cumulative arrivals by the end of block k
    arrived = backlog + train_mean * ends_min / 60.0
    # (b) running jobs are non-deferrable; (c) nothing waiting -> block 0 serves exactly what runs
    running = _clip(float(latest.training_kw), 0.0, train_cap)
    u0_lo = min(running, arrived[0] / dt_h[0])
    u0_hi = running if latest.training_min_slack_min >= 1440 else train_cap
    u0_hi = max(u0_hi, u0_lo)
    # (d) boiler setpoint the command will actually send
    boiler_sp = rules.default_boiler_setpoint_c(heating_sp, bool(latest.gh_pump_ok))
    band = boiler_sp < heating_sp

    n = _NVAR * K

    def col(v: int, k: int) -> int:
        return v * K + k

    # --- objective
    water_w = C.MPC_W_WATER_PER_L * rules.water_l(1.0)
    elec = C.MPC_W_ELEC_PER_KWH
    cost = np.zeros(n)
    slack_min = latest.training_min_slack_min
    for k in range(K):
        h = dt_h[k]
        cost[col(_B, k)] = h * C.MPC_W_GAS_PER_KWH / C.BOILER_EFFICIENCY
        cost[col(_W, k)] = h * (water_w + elec * C.TOWER_FAN_KWE_PER_KWTH)
        for v in (_G, _C, _D):
            cost[col(v, k)] = h * elec * C.GH_PUMP_KWE_PER_KWTH
        cost[col(_Y, k)] = h * elec * C.DRY_FAN_KWE_PER_KWTH
        late = C.MPC_W_LATE_PER_KWH if ends_min[k] > slack_min else 0.0
        cost[col(_U, k)] = h * (late + _TIE_BREAK * k)
        cost[col(_SLO, k)] = h * C.MPC_W_COMFORT_PER_KH
        cost[col(_SBAND, k)] = h * C.MPC_W_COMFORT_PER_KH
        cost[col(_SHI, k)] = h * C.MPC_W_OVERHEAT_PER_KH
    w_terminal = C.MPC_TERMINAL_VALUE_FRAC * C.MPC_W_GAS_PER_KWH / C.BOILER_EFFICIENCY
    cost[col(_E, K - 1)] -= w_terminal

    # --- bounds
    bounds: list[tuple[float | None, float | None]] = [(0.0, None)] * n
    for k in range(K):
        bounds[col(_G, k)] = (0.0, gh_cap)
        bounds[col(_C, k)] = (0.0, site.tank_max_kw)
        bounds[col(_D, k)] = (0.0, site.tank_max_kw)
        bounds[col(_Y, k)] = (0.0, float(dry_cap[k]))
        bounds[col(_B, k)] = (0.0, site.boiler_capacity_kw)
        bounds[col(_U, k)] = (0.0, train_cap)
        bounds[col(_T, k)] = (None, None)
        bounds[col(_E, k)] = (0.0, site.tank_capacity_kwh)
        bounds[col(_Z, k)] = (None, None)
        bounds[col(_SBAND, k)] = (0.0, None if band else 0.0)
    bounds[col(_U, 0)] = (u0_lo, u0_hi)

    # --- equalities: energy balance, tank dynamics, greenhouse ZOH, training energy, boiler lift
    a_eq = np.zeros((4 * K + 1, n))
    b_eq = np.zeros(4 * K + 1)
    for k in range(K):
        r = k  # g + c + y + w - u = L
        a_eq[r, col(_G, k)] = 1.0
        a_eq[r, col(_C, k)] = 1.0
        a_eq[r, col(_Y, k)] = 1.0
        a_eq[r, col(_W, k)] = 1.0
        a_eq[r, col(_U, k)] = -1.0
        b_eq[r] = load[k]

        r = K + k  # E_{k+1} - (1 - lam*dt) E_k - (c - d) dt = 0
        a_eq[r, col(_E, k)] = 1.0
        a_eq[r, col(_C, k)] = -dt_h[k]
        a_eq[r, col(_D, k)] = dt_h[k]
        decay = 1.0 - lam * dt_h[k]
        if k == 0:
            b_eq[r] = decay * e0
        else:
            a_eq[r, col(_E, k - 1)] = -decay

        r = 2 * K + k  # T_{k+1} - a T_k - (1-a)(g+d+b)/UA = (1-a)(Tout + solar/UA)
        a_eq[r, col(_T, k)] = 1.0
        f = (1.0 - a[k]) / ua
        a_eq[r, col(_G, k)] = -f
        a_eq[r, col(_D, k)] = -f
        a_eq[r, col(_B, k)] = -f
        rhs = (1.0 - a[k]) * (t_out[k] + solar[k] / ua)
        if k == 0:
            b_eq[r] = rhs + a[k] * t0_gh
        else:
            a_eq[r, col(_T, k - 1)] = -a[k]
            b_eq[r] = rhs
    for k in range(K):
        a_eq[3 * K, col(_U, k)] = dt_h[k]
    b_eq[3 * K] = train_energy
    for k in range(K):  # (d) Z_{k+1} - a Z_k - (1-a) b / UA = 0, Z_0 = 0
        r = 3 * K + 1 + k
        a_eq[r, col(_Z, k)] = 1.0
        a_eq[r, col(_B, k)] = -(1.0 - a[k]) / ua
        if k > 0:
            a_eq[r, col(_Z, k - 1)] = -a[k]

    # --- inequalities: g + d <= gh_cap ; comfort slacks ; (d) DC-only band ; (a) training causality
    n_ub = 5 * K - 1
    a_ub = np.zeros((n_ub, n))
    b_ub = np.zeros(n_ub)
    vent_sp = site.vent_setpoint_c
    for k in range(K):
        a_ub[k, col(_G, k)] = 1.0
        a_ub[k, col(_D, k)] = 1.0
        b_ub[k] = gh_cap
        r = K + k  # -T_{k+1} - s_lo <= -boiler_sp   (== heating_sp when the boiler does not lead)
        a_ub[r, col(_T, k)] = -1.0
        a_ub[r, col(_SLO, k)] = -1.0
        b_ub[r] = -boiler_sp
        r = 2 * K + k  # T_{k+1} - s_hi <= vent_sp
        a_ub[r, col(_T, k)] = 1.0
        a_ub[r, col(_SHI, k)] = -1.0
        b_ub[r] = vent_sp
        if band:  # -avg_k(T - Z) - s_band <= -heating_sp  (exact ZOH block mean of the DC-only temperature)
            r = 3 * K + k
            phi = (1.0 - a[k]) * (cap_c / ua) / dt_h[k]
            a_ub[r, col(_G, k)] = -(1.0 - phi) / ua
            a_ub[r, col(_D, k)] = -(1.0 - phi) / ua
            a_ub[r, col(_SBAND, k)] = -1.0
            b_ub[r] = -heating_sp + (1.0 - phi) * (t_out[k] + solar[k] / ua)
            if k == 0:
                b_ub[r] += phi * t0_gh  # Z_0 = 0
            else:
                a_ub[r, col(_T, k - 1)] = -phi
                a_ub[r, col(_Z, k - 1)] = phi
    for k in range(K - 1):  # (a) sum_{j<=k} u_j dt_j <= arrived_k (k = K-1 is the energy equality)
        r = 4 * K + k
        for j in range(k + 1):
            a_ub[r, col(_U, j)] = dt_h[j]
        b_ub[r] = arrived[k]

    options: dict[str, float] = {}
    if time_limit_s is not None:
        options["time_limit"] = float(time_limit_s)
    issued = forecast.issued_at if forecast is not None else None
    try:
        res = linprog(
            cost, A_ub=a_ub, b_ub=b_ub, A_eq=a_eq, b_eq=b_eq, bounds=bounds, method="highs", options=options
        )
    except Exception:  # noqa: BLE001 - solver exceptions -> status error
        return _failed("error", issued, t_wall)

    if res.status == 2:
        return _failed("infeasible", issued, t_wall)
    if res.status == 1:
        return _failed("time_limit", issued, t_wall)
    if res.status != 0 or res.x is None or not math.isfinite(float(res.fun)):
        return _failed("error", issued, t_wall)

    x = res.x

    def seg(v: int) -> tuple[float, ...]:
        return tuple(float(z) for z in x[v * K : (v + 1) * K])

    return MpcPlan(
        status="optimal", ok=True,
        g=seg(_G), c=seg(_C), d=seg(_D), y=seg(_Y), w=seg(_W), b=seg(_B), u=seg(_U), T=seg(_T), E=seg(_E),
        objective=float(res.fun), forecast_issued_at=issued,
        solve_ms=(time.perf_counter() - t_wall) * 1000.0, blocks_min=blocks,
    )  # fmt: skip
