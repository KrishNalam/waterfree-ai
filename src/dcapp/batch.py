"""Deterministic batch runner: dcsim + dcctl in-process, producing the EXACT batch summary JSON (ARCH).

Batch loop: for m in 0..N-1: at every 5th minute (and at a scheduled operator-override minute) ``decide`` with
``latest`` = the previous reading (None at m=0), ``sim_now = run_start + m min``, ``forecast`` = the forecast issued at
``floor_hour(sim_now)`` and the overrides in force; then ``sim.step(cmd, sim.faults_at(m))`` and feed the AlertTracker.
Commands get ids 1, 2, ... in creation order. Every derived summary value is computed from the FINAL
per-step readings (never from intermediate quantities).
"""

from __future__ import annotations

import dataclasses
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any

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
    OverrideEvent,
    Overrides,
    Reading,
    Scenario,
    SiteConfig,
)
from dcctl.policy import decide
from dcsim.forecast import forecasts_for_run
from dcsim.simulator import Simulator
from dcsim.weather import WeatherSeries, load_weather

SCHEMA_VERSION = 2
COMPARE_ORDER = ("none", "rule", "mpc")
_H = rules.STEP_H


@dataclass
class BatchRun:
    """Full per-step record of one batch run (for tests / plots); ``summary`` is the public result."""

    summary: dict
    readings: list[Reading] = field(default_factory=list)
    decisions: list[Decision] = field(default_factory=list)
    alerts: list[AlertEvent] = field(default_factory=list)
    true_temps_c: list[float] = field(default_factory=list)  # sim-truth temperature after each minute
    run_start: datetime | None = None
    overrides_in_force: list[Overrides] = field(
        default_factory=list
    )  # per decision (parallel to ``decisions``)


def default_site(scenario: Scenario) -> SiteConfig:
    return SiteConfig(
        slug=scenario.key, name=scenario.name, lat=scenario.location.lat, lon=scenario.location.lon
    )


def _iso(t: datetime) -> str:
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


def _round(x: Any) -> Any:
    if isinstance(x, bool):
        return x
    if isinstance(x, float):
        r = round(x, 6)
        return 0.0 if r == 0 else r  # no "-0.0"
    if isinstance(x, dict):
        return {k: _round(v) for k, v in x.items()}
    if isinstance(x, list | tuple):
        return [_round(v) for v in x]
    return x


def _overrides_in_force(events: Sequence[OverrideEvent], in_force: dict[str, int]) -> Overrides:
    vals = {param: events[i].value for param, i in in_force.items()}
    return Overrides(
        heating_setpoint_c=vals.get("heating_setpoint_c"),
        gh_max_kw=vals.get("gh_max_kw"),
        dry_max_kw=vals.get("dry_max_kw"),
        ids=tuple(sorted(in_force.values())),
    )


def _alert_rows(events: list[AlertEvent]) -> list[dict]:
    rows: list[dict] = []
    open_by_kind: dict[str, dict] = {}
    for e in events:
        if e.action == "open":
            row = {"kind": e.kind, "opened": _iso(e.sim_time), "resolved": None, "message": e.message}
            rows.append(row)
            open_by_kind[e.kind] = row
        else:
            row = open_by_kind.pop(e.kind, None)
            if row is not None:
                row["resolved"] = _iso(e.sim_time)
    return rows


def run_batch_detailed(
    scenario: Scenario,
    controller: ControllerName,
    seed: int,
    site: SiteConfig | None = None,
    weather: WeatherSeries | None = None,
    *,
    overrides: Sequence[OverrideEvent] = (),
    max_minutes: int | None = None,
) -> BatchRun:
    site = site if site is not None else default_site(scenario)
    weather = weather if weather is not None else load_weather(scenario)
    sim = Simulator(scenario, seed, site, weather)
    run_start = sim.run_start
    n = sim.horizon_min
    if max_minutes is not None:
        if max_minutes < 1:
            raise ValueError("max_minutes must be >= 1")
        n = min(n, max_minutes)
    forecasts = forecasts_for_run(
        weather, seed
    )  # once per run; the controller only ever sees one WeatherForecast
    events_at: dict[int, list[int]] = {}  # minute -> schedule indices (ascending)
    for i, ev in enumerate(overrides):
        if ev.minute < 0:
            raise ValueError(f"override minute must be >= 0, got {ev.minute}")
        if ev.minute < n:
            events_at.setdefault(ev.minute, []).append(i)
    in_force: dict[str, int] = {}  # param -> schedule index of the newest event

    state = ControllerState()
    tracker = AlertTracker(site)
    run = BatchRun(summary={}, run_start=run_start)
    cmd: Command | None = None
    next_id = 1
    last_valid = run_start
    latest: Reading | None = None
    below = above = 0
    min_temp = float("inf")
    max_temp = float("-inf")
    solar_kwh = vent_kwh = 0.0
    gh_heat_no_need = 0
    safe_minutes = 0
    commands = 0
    max_balance_err = 0.0
    overrides_applied = 0
    soc_start = soc = C.TANK_INITIAL_SOC_FRAC * site.tank_capacity_kwh
    soc_max = soc
    tank_flow_kwh = 0.0  # cumulative (in - out) so far
    tank_cum_loss = 0.0
    tank_err = 0.0
    cur_ov = Overrides()

    for m in range(n):
        for i in events_at.get(m, ()):  # newest per param wins (later schedule index on a tie)
            in_force[overrides[i].param] = i
        if m % C.CONTROL_STEP_MIN == 0 or m in events_at:
            now = run_start + timedelta(minutes=m)
            if m in events_at:
                cur_ov = _overrides_in_force(overrides, in_force)
            hour = min(int((now - weather.times[0]) // timedelta(hours=1)), len(forecasts) - 1)
            fc = forecasts[hour]
            inp = ControllerInput(
                sim_now=now,
                latest=latest,
                last_valid_gh_temp_time=last_valid,
                run_start=run_start,
                forecast=fc,
                overrides=cur_ov,
            )
            d = decide(controller, inp, site, state)
            if d.command_changed:  # a new command: store it with the next batch id
                stored = dataclasses.replace(d.command, id=next_id)
                next_id += 1
                commands += 1
                state.prev_command = stored  # carried-forward decisions keep this id
                d = dataclasses.replace(d, command=stored)
            cmd = d.command
            run.decisions.append(d)
            run.overrides_in_force.append(cur_ov)
            run.alerts.extend(d.alerts)
            overrides_applied += d.override_applied
        assert cmd is not None

        start_temp = sim.true_gh_temp_c
        r = sim.step(cmd, sim.faults_at(m))
        run.readings.append(r)
        run.alerts.extend(tracker.on_reading(r))
        latest = r
        if r.gh_temp_c is not None:
            last_valid = r.sim_time

        temp = sim.true_gh_temp_c
        run.true_temps_c.append(temp)
        below += temp < site.band_low_c
        above += temp > site.band_high_c
        min_temp = min(min_temp, temp)
        max_temp = max(max_temp, temp)
        solar_kwh += r.q_sun_kw * _H
        vent_kwh += r.q_vent_kw * _H
        safe_minutes += cmd.safe_mode
        if r.q_gh_kw > 0 and start_temp >= site.heating_setpoint_c:
            gh_heat_no_need += 1
        err = (
            abs(r.it_kw - (r.q_gh_kw + r.q_tank_in_kw + r.q_dry_kw + r.q_tower_kw))
            / max(r.it_kw, 1e-9)
            * 100.0
        )
        max_balance_err = max(max_balance_err, err)
        # tank balance from the readings: loss on the SoC at the start of the minute (rules.tank_next_soc)
        tank_cum_loss += rules.tank_loss_kw(soc) * _H
        tank_flow_kwh += (r.q_tank_in_kw - r.q_tank_out_kw) * _H
        soc = r.tank_soc_kwh
        soc_max = max(soc_max, soc)
        tank_err = max(tank_err, abs(soc - soc_start - (tank_flow_kwh - tank_cum_loss)))

    last = run.readings[-1]
    wf = C.WATER_FACTOR_L_PER_KWH
    baseline = rules.water_l(last.it_kwh_cum)  # IT heat if all of it went to the tower
    saved_total = round(rules.water_saved_l(last.it_kwh_cum, last.water_l_cum), 6)
    saved_gh = round(last.gh_kwh_cum * wf, 6)
    saved_tank = round(last.tank_in_kwh_cum * wf, 6)
    # DC balance closes (it = gh + tank_in + dry + tower), so saved_total = (gh + tank_in + dry) x WF; take the dry
    # part as the rounded residual so the three parts sum to saved_total within 1e-6 after rounding.
    saved_dry = round(saved_total - saved_gh - saved_tank, 6)
    mpc_stats = state.mpc_cache if isinstance(state.mpc_cache, dict) else {}
    grid_co2 = scenario.grid_co2_kg_per_kwh
    constants = C.as_dict()
    constants["GRID_CO2_KG_PER_KWH"] = grid_co2 if grid_co2 is not None else C.GRID_CO2_KG_PER_KWH
    aux_total = last.gh_pump_kwh_cum + last.dry_fan_kwh_cum + last.tower_fan_kwh_cum

    summary = {
        "schema_version": SCHEMA_VERSION,
        "scenario": {
            "key": scenario.key,
            "location": scenario.location.to_dict(),
            "start": _iso(weather.times[0]),
            "end": _iso(weather.times[-1]),
            "faults": [f.to_dict() for f in scenario.faults],
            "grid_co2_kg_per_kwh": constants["GRID_CO2_KG_PER_KWH"],
        },
        "controller": controller,
        "seed": seed,
        "minutes": n,
        "site": site.to_dict(),
        "constants": constants,
        "energy_kwh": {
            "it": last.it_kwh_cum,
            "greenhouse": last.gh_kwh_cum,
            "dry_cooler": last.dry_kwh_cum,
            "tower": last.tower_kwh_cum,
            "backup_heat": last.backup_heat_kwh_cum,
            "solar": solar_kwh,
            "vent": vent_kwh,
            "tank_in": last.tank_in_kwh_cum,
            "tank_out": last.tank_out_kwh_cum,
            "tank_loss": tank_cum_loss,
        },
        "gas_kwh": last.gas_kwh_cum,
        "co2_gas_kg_estimate": last.gas_kwh_cum * C.GAS_CO2_KG_PER_KWH,
        "water_l": {
            "tower": last.water_l_cum,
            "baseline_equivalent": baseline,
            "saved_total": saved_total,
            "saved_greenhouse": saved_gh,
            "saved_tank": saved_tank,
            "saved_dry_cooler": saved_dry,
        },
        "tank": {
            "capacity_kwh": site.tank_capacity_kwh,
            "soc_start_kwh": soc_start,
            "soc_end_kwh": last.tank_soc_kwh,
            "soc_max_kwh": soc_max,
        },
        "aux_electricity_kwh": {
            "gh_pump": last.gh_pump_kwh_cum,
            "dry_fan": last.dry_fan_kwh_cum,
            "tower_fan": last.tower_fan_kwh_cum,
            "total": aux_total,
        },
        "comfort": {
            "pct_in_band": 100.0 * last.comfort_min_cum / last.minutes_cum,
            "minutes_in_band": last.comfort_min_cum,
            "minutes_below": below,
            "minutes_above": above,
            "min_temp_c": min_temp,
            "max_temp_c": max_temp,
        },
        "energy_balance_max_error_pct": max_balance_err,
        "tank_balance_max_error_kwh": tank_err,
        "training": {**sim.jobs_report(), "deferred_job_hours": last.jobs_deferred_min_cum / 60.0},
        "control": {
            "decisions": len(run.decisions),
            "commands": commands,
            "safe_mode_minutes": safe_minutes,
            "gh_heat_minutes_while_no_need": gh_heat_no_need,
            "overrides_applied": overrides_applied,
            "mpc": {
                "solves": int(mpc_stats.get("solves", 0)),
                "fallbacks": int(mpc_stats.get("fallbacks", 0)),
            },
        },
        "alerts": _alert_rows(run.alerts),
    }
    run.summary = _round(summary)
    return run


def run_batch(
    scenario: Scenario,
    controller: ControllerName,
    seed: int,
    site: SiteConfig | None = None,
    weather: WeatherSeries | None = None,
    *,
    overrides: Sequence[OverrideEvent] = (),
    max_minutes: int | None = None,
) -> dict:
    """Run one deterministic batch simulation and return the batch summary (schema_version 2)."""
    return run_batch_detailed(
        scenario, controller, seed, site, weather, overrides=overrides, max_minutes=max_minutes
    ).summary


def _delta(none: dict, other: dict) -> dict:
    """Savings of ``other`` vs the ``none`` baseline (ARCH: Batch summary v2)."""
    gas_avoided = none["gas_kwh"] - other["gas_kwh"]
    aux_extra = other["aux_electricity_kwh"]["total"] - none["aux_electricity_kwh"]["total"]
    grid_co2 = other["constants"]["GRID_CO2_KG_PER_KWH"]
    return {
        "water_saved_l": none["water_l"]["tower"] - other["water_l"]["tower"],
        "gas_avoided_kwh": gas_avoided,
        "co2_avoided_kg_estimate": gas_avoided * C.GAS_CO2_KG_PER_KWH,
        "aux_electricity_extra_kwh": aux_extra,
        "co2_net_avoided_kg_estimate": gas_avoided * C.GAS_CO2_KG_PER_KWH - aux_extra * grid_co2,
    }


def compare(summaries: Mapping[str, dict]) -> dict:
    """``{"none": S, ["rule": S,] ["mpc": S,] "delta": {"rule": D, "mpc": D}}`` for the controllers given."""
    if "none" not in summaries:
        raise ValueError("compare needs the 'none' summary")
    out: dict = {"none": summaries["none"]}
    delta: dict = {}
    for c in COMPARE_ORDER:
        if c in summaries:
            if c != "none":
                delta[c] = _round(_delta(summaries["none"], summaries[c]))
            out[c] = summaries[c]
    unknown = set(summaries) - set(COMPARE_ORDER)
    if unknown:
        raise ValueError(f"unknown controllers: {sorted(unknown)}")
    out["delta"] = delta
    return out


def run_compare(
    scenario: Scenario,
    seed: int,
    site: SiteConfig | None = None,
    weather: WeatherSeries | None = None,
    controllers: Sequence[str] = COMPARE_ORDER,
) -> dict:
    unknown = set(controllers) - set(COMPARE_ORDER)
    if unknown:
        raise ValueError(f"unknown controllers: {sorted(unknown)}")
    weather = weather if weather is not None else load_weather(scenario)
    wanted = {"none", *controllers}  # none is always run and included
    summaries = {
        c: run_batch(scenario, c, seed, site, weather)  # type: ignore[arg-type]
        for c in COMPARE_ORDER
        if c in wanted
    }
    return compare(summaries)
