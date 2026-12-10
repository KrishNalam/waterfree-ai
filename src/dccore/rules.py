"""Shared rules: the ONLY Python home of needs-heat, sink allocation, dry-cooler, vent, boiler, staleness,
water accounting and reason texts (ARCH: dccore.rules). dcsim and dcctl both import from here."""

from __future__ import annotations

import math
import string
from collections.abc import Mapping, Sequence
from datetime import datetime, timedelta
from typing import Any

from . import constants as C
from .contracts import OverrideParam, SiteConfig

STEP_H = C.PHYSICS_STEP_S / 3600


def _clamp(x: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, x))


def needs_heat(gh_temp_c: float | None, site: SiteConfig) -> bool:
    """Greenhouse is below the heating setpoint. Unknown temperature (sensor dropout) -> False.

    ``False`` here does NOT mean "no heat needed": the ``rule`` policy handles an unknown temperature itself (holds
    the previous command, ``GH_UNKNOWN_HOLD``) before ever calling this.
    """
    return gh_temp_c is not None and gh_temp_c < site.heating_setpoint_c


def in_band(gh_temp_c: float, site: SiteConfig) -> bool:
    return site.band_low_c <= gh_temp_c <= site.band_high_c


def dry_available(t_out_c: float) -> bool:
    return t_out_c <= C.LOOP_TEMP_C - C.DRY_APPROACH_K


def dry_capacity_kw(t_out_c: float, site: SiteConfig | None = None) -> float:
    """Dry-cooler capacity; ``site=None`` -> the M1 constant ``DRY_MAX_KW``."""
    cap = float(C.DRY_MAX_KW) if site is None else site.dry_max_kw
    return _clamp(C.DRY_UA_KW_PER_K * (C.LOOP_TEMP_C - C.DRY_APPROACH_K - t_out_c), 0.0, cap)


def gh_loop_capacity_kw(pump_ok: bool, site: SiteConfig | None = None) -> float:
    """Greenhouse loop capacity (0 on pump failure); ``site=None`` -> the M1 constant."""
    if not pump_ok:
        return 0.0
    return float(C.GH_LOOP_CAPACITY_KW) if site is None else site.gh_loop_capacity_kw


def allocate_heat(
    it_kw: float, gh_max_kw: float, dry_max_kw: float, gh_cap_kw: float, dry_cap_kw: float
) -> tuple[float, float, float]:
    """Split IT heat (gh, dry, tower). Fixed priority: greenhouse, then dry cooler, then tower (remainder)."""
    gh = _clamp(min(gh_max_kw, gh_cap_kw), 0.0, it_kw)
    rem = it_kw - gh
    dry = _clamp(min(dry_max_kw, dry_cap_kw), 0.0, rem)
    tower = rem - dry
    return gh, dry, tower


def vent_fraction(gh_temp_c: float | None, t_out_c: float, site: SiteConfig) -> float:
    if gh_temp_c is None or gh_temp_c <= site.vent_setpoint_c or t_out_c >= gh_temp_c:
        return 0.0
    return _clamp((gh_temp_c - site.vent_setpoint_c) / C.VENT_P_BAND_K, 0.0, 1.0)


# --- M2: sizing-aware greenhouse physics (plant and MPC model both call these) -------------------------
def gh_ua_kw_per_k(site: SiteConfig) -> float:
    return C.GH_UA_KW_PER_K * (site.gh_floor_m2 / C.GH_FLOOR_M2)


def gh_heat_capacity_kwh_per_k(site: SiteConfig) -> float:
    return C.GH_HEAT_CAPACITY_KJ_PER_M2K * site.gh_floor_m2 / 3600


def solar_gain_kw(sw_wm2: float, site: SiteConfig) -> float:
    return C.SOLAR_TRANSMITTANCE * C.SOLAR_SENSIBLE_FRACTION * sw_wm2 * site.gh_floor_m2 / 1000


def vent_ua_kw_per_k(vent_frac: float, site: SiteConfig) -> float:
    return vent_frac * (C.VENT_MAX_ACH * C.GH_AVG_HEIGHT_M / 3600) * site.gh_floor_m2 * C.AIR_RHO_CP_J_M3K / 1000


def boiler_heat_at_kw(gh_temp_c: float, setpoint_c: float, site: SiteConfig) -> float:
    return site.boiler_capacity_kw * _clamp((setpoint_c - gh_temp_c) / C.BOILER_P_BAND_K, 0.0, 1.0)


def default_boiler_setpoint_c(heating_setpoint_c: float, dc_heat_leads: bool) -> float:
    return heating_setpoint_c - C.BOILER_OFFSET_K if dc_heat_leads else heating_setpoint_c


# --- M2: heat store (tank) -----------------------------------------------------------------------------
def tank_charge_cap_kw(soc_kwh: float, site: SiteConfig) -> float:
    return _clamp((site.tank_capacity_kwh - soc_kwh) / STEP_H, 0.0, site.tank_max_kw)


def tank_discharge_cap_kw(soc_kwh: float, site: SiteConfig) -> float:
    return _clamp(soc_kwh / STEP_H, 0.0, site.tank_max_kw)


def allocate_heat_tank(
    it_kw: float,
    gh_max_kw: float,
    tank_in_max_kw: float,
    dry_max_kw: float,
    gh_cap_kw: float,
    tank_in_cap_kw: float,
    dry_cap_kw: float,
) -> tuple[float, float, float, float]:
    """Split IT heat (gh, tank_in, dry, tower). Fixed priority: greenhouse, tank, dry cooler, tower (remainder)."""
    gh = _clamp(min(gh_max_kw, gh_cap_kw), 0.0, it_kw)
    rem = it_kw - gh
    tank_in = _clamp(min(tank_in_max_kw, tank_in_cap_kw), 0.0, rem)
    rem -= tank_in
    dry = _clamp(min(dry_max_kw, dry_cap_kw), 0.0, rem)
    tower = rem - dry
    return gh, tank_in, dry, tower


def tank_out_kw(cmd_discharge_kw: float, soc_kwh: float, site: SiteConfig, gh_cap_kw: float, q_gh_kw: float) -> float:
    """Tank -> greenhouse loop. Shares the loop with direct DC heat (gh_cap - q_gh); 0 on pump failure (gh_cap 0)."""
    return max(0.0, min(cmd_discharge_kw, tank_discharge_cap_kw(soc_kwh, site), gh_cap_kw - q_gh_kw))


def tank_loss_kw(soc_kwh: float) -> float:
    return C.TANK_LOSS_FRAC_PER_H * soc_kwh


def tank_next_soc(soc_kwh: float, q_in_kw: float, q_out_kw: float, site: SiteConfig) -> float:
    return _clamp(
        soc_kwh + (q_in_kw - q_out_kw - tank_loss_kw(soc_kwh)) * STEP_H, 0.0, site.tank_capacity_kwh
    )


# --- M2: workload scale, inference mean, override bounds -------------------------------------------------
def workload_scale(site: SiteConfig) -> float:
    """The single definition of ``scale`` (sim workload, training caps, MPC)."""
    return site.it_capacity_kw / C.IT_CAPACITY_KW


def inference_mean_kw(t_start: datetime, lon: float, site: SiteConfig) -> float:
    """Noise-free diurnal inference power at ``t_start`` (UTC) for a site at longitude ``lon``."""
    hour_local = (t_start.hour + t_start.minute / 60 + round(lon / 15)) % 24
    base = C.INFERENCE_BASE_KW + C.INFERENCE_AMP_KW * math.cos(
        2 * math.pi * (hour_local - C.INFERENCE_PEAK_HOUR_LOCAL) / 24
    )
    return base * workload_scale(site)


def override_bounds(param: OverrideParam, site: SiteConfig) -> tuple[float, float]:
    if param == "heating_setpoint_c":
        return float(C.OVERRIDE_SETPOINT_MIN_C), float(C.OVERRIDE_SETPOINT_MAX_C)
    if param == "gh_max_kw":
        return 0.0, site.gh_loop_capacity_kw
    if param == "dry_max_kw":
        return 0.0, site.dry_max_kw
    raise ValueError(f"unknown override param: {param!r}")


def is_stale(sim_now: datetime, last_valid_gh_temp_time: datetime) -> bool:
    return (sim_now - last_valid_gh_temp_time) > timedelta(minutes=C.STALE_AFTER_MIN)


def water_l(tower_kwh: float) -> float:
    """Only the evaporative tower consumes water; greenhouse and dry-cooler heat contribute zero."""
    return tower_kwh * C.WATER_FACTOR_L_PER_KWH


def water_saved_l(it_kwh: float, tower_water_l: float) -> float:
    return it_kwh * C.WATER_FACTOR_L_PER_KWH - tower_water_l


# ctx keys used by the templates (all optional; missing -> "n/a"):
#   gh_temp_c, heating_setpoint_c, vent_setpoint_c, gh_max_kw, t_out_c, dry_limit_c, dry_max_kw, vent_frac,
#   minutes_since_valid, stale_after_min, boiler_setpoint_c
REASON_TEXT: dict[str, str] = {
    "STARTUP": "Startup: no readings yet, all actuators at safe defaults (no heat to greenhouse, vent closed, jobs run)",
    "SAFE_NO_GH": "Greenhouse sensor stale ({minutes_since_valid:.0f} min > {stale_after_min:.0f} min) → no heat sent to greenhouse",
    "SAFE_VENT_HOLD": "vent held at previous {vent_frac:.0%}",
    "SAFE_RUN_JOBS": "training runs now (safe mode)",
    "SAFE_MODE": "safe mode active",
    "BASELINE_TOWER": "baseline: all heat to cooling tower",
    "BASELINE_RUN_JOBS": "training runs now (baseline never defers)",
    "VENT_OPEN": "greenhouse {gh_temp_c:.1f} °C > {vent_setpoint_c:.1f} °C vent setpoint, outdoor {t_out_c:.1f} °C → vent {vent_frac:.0%} open",
    "VENT_CLOSED": "vent closed",
    "PUMP_FAULT": "greenhouse loop pump fault → no heat to greenhouse",
    "GH_NEEDS_HEAT": "Greenhouse {gh_temp_c:.1f} °C < {heating_setpoint_c:.1f} °C heating setpoint → up to {gh_max_kw:.0f} kW to greenhouse",
    "GH_UNKNOWN_HOLD": "Greenhouse temperature unavailable for {minutes_since_valid:.0f} min → holding previous greenhouse heat {gh_max_kw:.0f} kW",
    "GH_NO_HEAT_NEED": "Greenhouse {gh_temp_c:.1f} °C ≥ {heating_setpoint_c:.1f} °C heating setpoint → no heat needed",
    "DRY_AVAILABLE": "outdoor {t_out_c:.1f} °C ≤ {dry_limit_c:.1f} °C → dry cooler up to {dry_max_kw:.0f} kW",
    "DRY_UNAVAILABLE": "outdoor {t_out_c:.1f} °C > {dry_limit_c:.1f} °C → dry cooler unavailable",
    "RUN_PUMP_FAULT": "training runs now (greenhouse pump fault, heat cannot be reused)",
    "RUN_HEAT_NEEDED": "training runs now (greenhouse needs heat)",
    "DEFER_NO_HEAT_NEED": "training deferred (no greenhouse heat need)",
    "DEFER_HELD": "training deferral held (greenhouse temperature unknown)",
    "RUN_HELD": "training runs now (held while greenhouse temperature unknown)",
    "BOILER_LEADS": "gas boiler backs up below {boiler_setpoint_c:.1f} °C",
    "BOILER_FULL": "gas boiler holds {boiler_setpoint_c:.1f} °C",
    "TANK_CHARGE": "heat store charging up to {tank_charge_kw:.0f} kW",
    "TANK_DISCHARGE": "heat store discharging up to {tank_discharge_kw:.0f} kW to greenhouse",
    "TANK_IDLE": "heat store idle",
    "MPC_PLAN": "MPC 24 h plan",
    "MPC_FALLBACK": "MPC plan unavailable → rule controller used this step",
    "MPC_GH": "plan: up to {gh_max_kw:.0f} kW to greenhouse",
    "MPC_TANK_CHARGE": "plan: heat store charging up to {tank_charge_kw:.0f} kW",
    "MPC_TANK_DISCHARGE": "plan: heat store discharging up to {tank_discharge_kw:.0f} kW to greenhouse",
    "MPC_TANK_IDLE": "plan: heat store idle",
    "MPC_DEFER": "plan: training deferred to a cheaper time",
    "MPC_RUN": "plan: training runs now",
    "OVERRIDE_SETPOINT": "operator override: heating setpoint {override_heating_setpoint_c:.1f} °C",
    "OVERRIDE_GH_MAX": "operator override: heat to greenhouse limited to {override_gh_max_kw:.0f} kW",
    "OVERRIDE_DRY_MAX": "operator override: dry cooler limited to {override_dry_max_kw:.0f} kW",
}

_FALLBACK = "n/a"


class _SafeFormatter(string.Formatter):
    """Missing keys render as 'n/a'; a spec that does not fit the value falls back to str(value)."""

    def get_value(self, key: Any, args: Sequence[Any], kwargs: Mapping[str, Any]) -> Any:
        if isinstance(key, str) and key not in kwargs:
            return _FALLBACK
        return super().get_value(key, args, kwargs)

    def format_field(self, value: Any, format_spec: str) -> str:
        try:
            return super().format_field(value, format_spec)
        except (ValueError, TypeError):
            return str(value)


_FMT = _SafeFormatter()


def build_reason(codes: Sequence[str], ctx: Mapping[str, float | str]) -> str:
    """Join the formatted templates for ``codes`` with '; '. Never returns an empty string."""
    parts: list[str] = []
    for code in codes:
        template = REASON_TEXT.get(code, code)
        text = _FMT.vformat(template, (), ctx).strip()
        if text:
            parts.append(text)
    return "; ".join(parts) if parts else "No change"
