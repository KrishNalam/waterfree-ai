"""Plant physics: one 60-s explicit-Euler step of the single-zone greenhouse, the data-centre heat split and the tank.

All rules and constants come from ``dccore`` (never re-implemented here). The plant does not know which controller is
running: every actuator (including the boiler thermostat setpoint and the tank charge/discharge caps) is in the
command. Commands are clipped by physics (pump failure -> greenhouse loop capacity 0, tank full/empty), so the DC
energy balance ``IT = gh + tank_in + dry + tower`` closes every step. The tank has its own balance
(``soc' = soc + (in - out - loss) * dt``) and the greenhouse zone equation is a separate balance (vented heat is not a
DC sink). ARCH M2 "Tank model".
"""

from __future__ import annotations

from dataclasses import dataclass

from dccore import constants as C
from dccore import rules
from dccore.contracts import Command, SiteConfig


@dataclass
class PlantState:
    gh_temp_c: float
    tank_soc_kwh: float = 0.0


def _clamp(x: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, x))


def step(
    state: PlantState,
    *,
    it_kw: float,
    cmd: Command,
    t_out_c: float,
    sw_wm2: float,
    pump_ok: bool,
    site: SiteConfig,
) -> dict:
    """Advance the plant one physics step (PHYSICS_STEP_S); returns q_* kW values, vent_frac, tank and boiler values.

    Updates ``state.gh_temp_c`` and ``state.tank_soc_kwh``. ``tank_soc_kwh`` in the result is the end-of-minute value.
    """
    temp = state.gh_temp_c
    soc = state.tank_soc_kwh

    # Data-centre side: physics clips the commanded caps, allocation closes exactly.
    gh_cap = rules.gh_loop_capacity_kw(pump_ok, site)  # pump failure: greenhouse loop down (the tank can still charge)
    q_gh, q_tank_in, q_dry, q_tower = rules.allocate_heat_tank(
        it_kw,
        cmd.gh_max_kw,
        cmd.tank_charge_kw,
        cmd.dry_max_kw,
        gh_cap,
        rules.tank_charge_cap_kw(soc, site),
        rules.dry_capacity_kw(t_out_c, site),
    )
    q_tank_out = rules.tank_out_kw(cmd.tank_discharge_kw, soc, site, gh_cap, q_gh)
    soc_next = rules.tank_next_soc(soc, q_tank_in, q_tank_out, site)

    # Greenhouse side.
    vent_frac = _clamp(cmd.vent_frac, 0.0, 1.0)
    boiler_sp = cmd.boiler_setpoint_c if cmd.boiler_setpoint_c is not None else site.heating_setpoint_c
    q_backup = rules.boiler_heat_at_kw(temp, boiler_sp, site)
    q_sun = rules.solar_gain_kw(sw_wm2, site)
    q_vent = rules.vent_ua_kw_per_k(vent_frac, site) * (temp - t_out_c)  # < 0 if t_out > temp
    q_loss = rules.gh_ua_kw_per_k(site) * (temp - t_out_c)

    heat_capacity_kj_per_k = C.GH_HEAT_CAPACITY_KJ_PER_M2K * site.gh_floor_m2
    dt = float(C.PHYSICS_STEP_S)
    state.gh_temp_c = temp + dt * (q_gh + q_tank_out + q_backup + q_sun - q_loss - q_vent) / heat_capacity_kj_per_k
    state.tank_soc_kwh = soc_next

    return {
        "q_gh_kw": q_gh,
        "q_tank_in_kw": q_tank_in,
        "q_tank_out_kw": q_tank_out,
        "q_dry_kw": q_dry,
        "q_tower_kw": q_tower,
        "q_backup_kw": q_backup,
        "q_sun_kw": q_sun,
        "q_vent_kw": q_vent,
        "vent_frac": vent_frac,
        "tank_soc_kwh": soc_next,
        "boiler_setpoint_c": boiler_sp,
    }
