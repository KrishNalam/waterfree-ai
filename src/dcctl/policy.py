"""Controller policies ``none``, ``rule`` and ``mpc`` (ARCH: "Controller precedence", "Controller precedence v2").

``decide`` is pure: it only mutates the given ``ControllerState``. Every rule (needs-heat, dry-cooler availability,
vent, staleness, reason texts) comes from ``dccore.rules``; nothing is re-implemented here. This module must never
import ``dcsim`` (AC18).

Reason codes, reason text, ``safe_mode``, ``command_changed`` and alert events are all derived AFTER the setpoints are
final, from the final values.
"""

from __future__ import annotations

import math
from dataclasses import replace
from datetime import timedelta
from typing import TYPE_CHECKING, Any

from dccore import constants as C
from dccore import rules
from dccore.alerts import AlertTracker
from dccore.contracts import (
    AlertEvent,
    Command,
    ControllerInput,
    ControllerName,
    ControllerState,
    Decision,
    Overrides,
    Reading,
    SiteConfig,
)

if TYPE_CHECKING:
    from dcctl.mpc import MpcPlan

_mpc_time_limit_s: float | None = None  # live: HiGHS time limit; None (batch) = unlimited, fully deterministic


def solve_plan(**kwargs: Any) -> MpcPlan:
    """``dcctl.mpc.solve_plan``, imported lazily so none/rule processes do not pay the numpy/scipy import."""
    from dcctl.mpc import solve_plan as _solve_plan

    return _solve_plan(**kwargs)


def configure_mpc(time_limit_s: float | None) -> None:
    """Set the HiGHS time limit used by the ``mpc`` controller (live mode); ``None`` = no limit (batch default)."""
    global _mpc_time_limit_s
    _mpc_time_limit_s = None if time_limit_s is None else float(time_limit_s)


def _minutes_since_valid(inp: ControllerInput) -> float:
    return (inp.sim_now - inp.last_valid_gh_temp_time) / timedelta(minutes=1)


def _effective_overrides(ov: Overrides, site: SiteConfig) -> Overrides:
    """The overrides clamped to ``rules.override_bounds`` (defensive; the DB already enforces the bounds)."""

    def clamp(param: str, v: float | None) -> float | None:
        if v is None:
            return None
        lo, hi = rules.override_bounds(param, site)  # type: ignore[arg-type]
        return max(lo, min(hi, float(v)))

    return Overrides(
        heating_setpoint_c=clamp("heating_setpoint_c", ov.heating_setpoint_c),
        gh_max_kw=clamp("gh_max_kw", ov.gh_max_kw),
        dry_max_kw=clamp("dry_max_kw", ov.dry_max_kw),
        ids=ov.ids,
    )


def _setpoints(
    controller: ControllerName, inp: ControllerInput, site: SiteConfig, state: ControllerState, stale: bool
) -> tuple[float, float, float, bool, float, float]:
    """(gh_max_kw, dry_max_kw, vent_frac, defer_training, tank_charge_kw, tank_discharge_kw) before overrides.

    ``site`` already carries the heating-setpoint override. No codes/text here.
    """
    latest = inp.latest
    if latest is None:  # 1. startup
        return 0.0, 0.0, 0.0, False, 0.0, 0.0
    t_out = latest.t_out_c
    dry = rules.dry_capacity_kw(t_out, site) if rules.dry_available(t_out) else 0.0
    if stale:  # 3. safe mode (either controller): tank 0/0
        prev_vent = state.prev_command.vent_frac if state.prev_command is not None else 0.0
        return 0.0, (dry if controller == "rule" else 0.0), prev_vent, False, 0.0, 0.0
    vent = rules.vent_fraction(latest.gh_temp_c, t_out, site)
    if controller == "none":  # 4.
        return 0.0, 0.0, vent, False, 0.0, 0.0
    # 5. rule
    tank = float(site.tank_max_kw)
    if not latest.gh_pump_ok:
        return 0.0, dry, vent, False, tank, 0.0
    gh_full = rules.gh_loop_capacity_kw(True, site)
    if (
        latest.gh_temp_c is None
    ):  # unknown temp, not yet stale: hold the last valid decision (fail warm if none)
        prev = state.prev_command
        if prev is None:
            return gh_full, dry, vent, False, 0.0, 0.0
        return prev.gh_max_kw, dry, vent, prev.defer_training, prev.tank_charge_kw, prev.tank_discharge_kw
    if rules.needs_heat(latest.gh_temp_c, site):
        return gh_full, dry, vent, False, 0.0, tank
    return 0.0, dry, vent, True, tank, 0.0


def _round_kw(x: float) -> float:
    step = float(C.MPC_ROUND_KW)
    return max(0.0, math.floor(x / step + 0.5) * step)


def _mpc_command(
    plan: MpcPlan, latest: Reading, site: SiteConfig, dry: float, vent: float
) -> tuple[float, float, float, bool, float, float]:
    """Block-0 setpoints of an optimal plan (ARCH "Command from block 0" + amendment 2026-12-10 (e)), before overrides.

    (e) below the lead boiler setpoint the greenhouse takes all the DC heat the loop can carry (never spill to the dry
    cooler while it is cold); and when the plan rejects heat in block 0 (``y_0 + w_0 >= 1 kW``) without discharging,
    the tank charge cap opens fully (the plant clamps the charge to the heat actually left over).
    """
    gh_max = _round_kw(plan.g[0])
    charge, discharge = _round_kw(plan.c[0]), _round_kw(plan.d[0])
    if charge > 0 and discharge > 0:  # never both: the smaller one is forced to 0
        if charge >= discharge:
            discharge = 0.0
        else:
            charge = 0.0
    assert latest.gh_temp_c is not None
    if latest.gh_temp_c < rules.default_boiler_setpoint_c(site.heating_setpoint_c, True):
        gh_max = rules.gh_loop_capacity_kw(latest.gh_pump_ok, site)
    if discharge == 0 and plan.y[0] + plan.w[0] >= 1.0:
        charge = float(site.tank_max_kw)
    delta0_h = plan.blocks_min[0] / 60.0
    served = plan.u[0] * delta0_h
    due = min(latest.training_backlog_kwh, C.TRAINING_CAPACITY_KW * rules.workload_scale(site) * delta0_h)
    return gh_max, dry, vent, served < due - 1.0, charge, discharge


def _mpc_solve(
    inp: ControllerInput, site: SiteConfig, state: ControllerState, ov: Overrides, dry: float, vent: float
) -> tuple[tuple[float, float, float, bool, float, float] | None, dict | None]:
    """Run the LP for this step. Returns (setpoints | None on fallback, plan dict | None). Never raises."""
    latest = inp.latest
    assert latest is not None
    cache = state.mpc_cache
    if not isinstance(cache, dict):
        cache = state.mpc_cache = {"solves": 0, "fallbacks": 0}
    cache["solves"] += 1
    plan: MpcPlan | None = None
    try:
        plan = solve_plan(
            sim_now=inp.sim_now,
            latest=latest,
            site=site,
            forecast=inp.forecast,
            heating_sp=site.heating_setpoint_c,
            overrides=ov,
            time_limit_s=_mpc_time_limit_s,
        )
        if plan.ok:
            return _mpc_command(plan, latest, site, dry, vent), plan.to_dict()
    except Exception:  # noqa: BLE001 - the controller never raises; this step falls back to the rule result
        plan = None
    cache["fallbacks"] += 1
    return None, plan.to_dict() if plan is not None else None


def _apply_overrides(
    ov: Overrides, gh_max: float, dry_max: float, tank_discharge: float
) -> tuple[float, float, float]:
    """Step 6: operator overrides applied LAST; only ever further caps, never raise a value."""
    if ov.gh_max_kw is not None:
        gh_max = min(gh_max, ov.gh_max_kw)
        tank_discharge = min(tank_discharge, max(ov.gh_max_kw - gh_max, 0.0))
    if ov.dry_max_kw is not None:
        dry_max = min(dry_max, ov.dry_max_kw)
    return gh_max, dry_max, tank_discharge


def _boiler_setpoint_c(
    controller: ControllerName, inp: ControllerInput, site: SiteConfig, stale: bool
) -> float:
    """Boiler thermostat setpoint for the command (ARCH "Boiler setpoint in the command").

    ``none``, safe mode and startup hold the full heating setpoint; ``rule`` lets DC heat lead (setpoint - offset)
    while the greenhouse pump is OK and the controller is not in safe mode.
    """
    latest = inp.latest
    if controller == "none" or stale:
        return site.heating_setpoint_c
    return rules.default_boiler_setpoint_c(site.heating_setpoint_c, latest is None or latest.gh_pump_ok)


def _codes(
    controller: ControllerName,
    inp: ControllerInput,
    stale: bool,
    site: SiteConfig,
    vent: float,
    defer: bool,
    boiler_leads: bool,
    tank_charge: float,
    tank_discharge: float,
    ov: Overrides,
    mpc: str | None = None,
) -> tuple[str, ...]:
    """Reason codes in field order [MPC_PLAN|MPC_FALLBACK], gh, tank, dry, vent, defer, boiler, safe, override —
    from the FINAL values. ``mpc`` is None (none/rule/MPC outside the LP), ``"plan"`` or ``"fallback"``."""
    ov_codes = tuple(
        code
        for code, v in (
            ("OVERRIDE_SETPOINT", ov.heating_setpoint_c),
            ("OVERRIDE_GH_MAX", ov.gh_max_kw),
            ("OVERRIDE_DRY_MAX", ov.dry_max_kw),
        )
        if v is not None
    )
    base = _base_codes(
        controller, inp, stale, site, vent, defer, boiler_leads, tank_charge, tank_discharge, plan=mpc == "plan"
    )
    prefix = {"plan": ("MPC_PLAN",), "fallback": ("MPC_FALLBACK",)}.get(mpc or "", ())
    return prefix + base + ov_codes


def _base_codes(
    controller: ControllerName,
    inp: ControllerInput,
    stale: bool,
    site: SiteConfig,
    vent: float,
    defer: bool,
    boiler_leads: bool,
    tank_charge: float,
    tank_discharge: float,
    plan: bool = False,
) -> tuple[str, ...]:
    latest = inp.latest
    if latest is None:
        return ("STARTUP",)
    dry_code = "DRY_AVAILABLE" if rules.dry_available(latest.t_out_c) else "DRY_UNAVAILABLE"
    boiler_code = "BOILER_LEADS" if boiler_leads else "BOILER_FULL"
    if stale:
        gh_codes = ("SAFE_NO_GH", dry_code if controller == "rule" else "BASELINE_TOWER")
        return (*gh_codes, "SAFE_VENT_HOLD", "SAFE_RUN_JOBS", boiler_code, "SAFE_MODE")
    vent_code = "VENT_OPEN" if vent > 0 else "VENT_CLOSED"
    if plan:  # MPC LP command (rule codes below are the fallback / unknown-temperature path)
        tank_code = "MPC_TANK_CHARGE" if tank_charge > 0 else "MPC_TANK_DISCHARGE" if tank_discharge > 0 else "MPC_TANK_IDLE"
        return ("MPC_GH", tank_code, dry_code, vent_code, "MPC_DEFER" if defer else "MPC_RUN", boiler_code)
    if controller == "none":
        return ("BASELINE_TOWER", vent_code, "BASELINE_RUN_JOBS", boiler_code)
    unknown = latest.gh_pump_ok and latest.gh_temp_c is None
    if not latest.gh_pump_ok:
        gh_code = "PUMP_FAULT"
    elif unknown:
        gh_code = "GH_UNKNOWN_HOLD"
    elif rules.needs_heat(latest.gh_temp_c, site):
        gh_code = "GH_NEEDS_HEAT"
    else:
        gh_code = "GH_NO_HEAT_NEED"
    if not latest.gh_pump_ok:
        defer_code = "RUN_PUMP_FAULT"
    elif unknown:
        defer_code = "DEFER_HELD" if defer else "RUN_HELD"
    elif defer:
        defer_code = "DEFER_NO_HEAT_NEED"
    else:
        defer_code = "RUN_HEAT_NEEDED"
    if tank_charge > 0:
        tank_code = "TANK_CHARGE"
    elif tank_discharge > 0:
        tank_code = "TANK_DISCHARGE"
    else:
        tank_code = "TANK_IDLE"
    return (gh_code, tank_code, dry_code, vent_code, defer_code, boiler_code)


def _ctx(
    latest: Reading | None,
    site: SiteConfig,
    minutes_since_valid: float,
    gh_max: float,
    dry_max: float,
    vent: float,
    boiler_setpoint_c: float,
    tank_charge: float,
    tank_discharge: float,
    ov: Overrides,
) -> dict[str, float]:
    """Template context built from the final command values and the inputs. Unknown values are left out ("n/a")."""
    ctx: dict[str, float] = {
        "heating_setpoint_c": site.heating_setpoint_c,
        "vent_setpoint_c": site.vent_setpoint_c,
        "gh_max_kw": gh_max,
        "dry_limit_c": float(C.LOOP_TEMP_C - C.DRY_APPROACH_K),
        "dry_max_kw": dry_max,
        "vent_frac": vent,
        "boiler_setpoint_c": boiler_setpoint_c,
        "minutes_since_valid": minutes_since_valid,
        "stale_after_min": float(C.STALE_AFTER_MIN),
        "tank_charge_kw": tank_charge,
        "tank_discharge_kw": tank_discharge,
    }
    if ov.heating_setpoint_c is not None:
        ctx["override_heating_setpoint_c"] = ov.heating_setpoint_c
    if ov.gh_max_kw is not None:
        ctx["override_gh_max_kw"] = ov.gh_max_kw
    if ov.dry_max_kw is not None:
        ctx["override_dry_max_kw"] = ov.dry_max_kw
    if latest is not None:
        ctx["t_out_c"] = latest.t_out_c
        if latest.gh_temp_c is not None:
            ctx["gh_temp_c"] = latest.gh_temp_c
    return ctx


def decide(
    controller: ControllerName, inp: ControllerInput, site: SiteConfig, state: ControllerState
) -> Decision:
    """One control step. Pure apart from updating ``state`` (prev_command, safe_mode, prev_overrides)."""
    latest = inp.latest
    minutes_since_valid = _minutes_since_valid(inp)
    # 2. staleness (a startup step has no readings yet and is never stale)
    stale = latest is not None and rules.is_stale(inp.sim_now, inp.last_valid_gh_temp_time)

    ov = _effective_overrides(inp.overrides, site)
    if ov.heating_setpoint_c is not None:  # an INPUT: feeds needs_heat, the boiler setpoint and the text
        site = replace(site, heating_setpoint_c=ov.heating_setpoint_c)

    kind: ControllerName = "none" if controller == "none" else "rule"  # mpc shares the rule's non-LP behaviour
    gh_max, dry_max, vent, defer, tank_charge, tank_discharge = _setpoints(kind, inp, site, state, stale)
    mpc_mode: str | None = None
    plan_dict: dict | None = None
    # 5b. the LP needs a known greenhouse temperature; startup / safe mode / unknown temp are exactly the rule's step
    if controller == "mpc" and latest is not None and not stale and latest.gh_temp_c is not None:
        sp, plan_dict = _mpc_solve(inp, site, state, ov, dry_max, vent)
        if sp is None:
            mpc_mode = "fallback"
        else:
            mpc_mode = "plan"
            gh_max, dry_max, vent, defer, tank_charge, tank_discharge = sp
    gh_max, dry_max, tank_discharge = _apply_overrides(ov, gh_max, dry_max, tank_discharge)  # 6.
    boiler_sp = _boiler_setpoint_c(kind, inp, site, stale)
    safe = stale

    # --- everything below is derived from the final values ---
    boiler_leads = boiler_sp < site.heating_setpoint_c
    codes = _codes(kind, inp, stale, site, vent, defer, boiler_leads, tank_charge, tank_discharge, ov, mpc_mode)
    reason = rules.build_reason(
        codes,
        _ctx(
            latest, site, minutes_since_valid, gh_max, dry_max, vent, boiler_sp, tank_charge, tank_discharge, ov
        ),
    )
    cmd = Command(
        id=None,
        effective_sim_time=inp.sim_now,
        gh_max_kw=gh_max,
        dry_max_kw=dry_max,
        vent_frac=vent,
        defer_training=defer,
        safe_mode=safe,
        reason=reason,
        reason_codes=codes,
        boiler_setpoint_c=boiler_sp,
        tank_charge_kw=tank_charge,
        tank_discharge_kw=tank_discharge,
    )
    prev = state.prev_command
    changed = not cmd.same_setpoints(prev)
    final = cmd if changed else prev  # unchanged → carry the previous command object (same id)
    assert final is not None

    # 8. sensor_stale alerts on a flip of the stale flag (state.safe_mode is last step's stale)
    tracker = AlertTracker(site)
    if state.safe_mode:
        tracker.on_decision(inp.sim_now, True)  # replay "already open"; nothing to emit
    alerts: tuple[AlertEvent, ...] = tuple(tracker.on_decision(inp.sim_now, stale))

    override_applied = not inp.overrides.same_values(state.prev_overrides)
    state.prev_command = final
    state.safe_mode = safe
    state.prev_overrides = inp.overrides

    inputs = {
        "gh_temp_c": latest.gh_temp_c if latest is not None else None,
        "t_out_c": latest.t_out_c if latest is not None else None,
        "it_kw": latest.it_kw if latest is not None else None,
        "gh_pump_ok": latest.gh_pump_ok if latest is not None else None,
        "minutes_since_valid": minutes_since_valid,
        "overrides": inp.overrides.to_dict(),
        "overrides_ids": list(inp.overrides.ids),
        "forecast_issued_at": inp.forecast.issued_at.strftime("%Y-%m-%dT%H:%M:%SZ")
        if inp.forecast is not None
        else None,
    }
    return Decision(
        sim_time=inp.sim_now,
        controller=controller,
        command=final,
        command_changed=changed,
        stale=stale,
        inputs=inputs,
        alerts=alerts,
        reason=reason,
        reason_codes=codes,
        override_applied=override_applied,
        plan=plan_dict,
    )
