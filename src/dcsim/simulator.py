"""Simulator: weather + workload + plant + meters + faults -> one :class:`Reading` per sim-minute.

``Simulator.step(cmd, faults)`` advances exactly one minute. The caller (batch runner or live device loop) owns
the controller; this module never imports ``dcctl`` (AC18). Cumulative meters are updated from the final
per-minute values, and the reading's ``sim_time`` is the END of the minute it describes.
"""

from __future__ import annotations

from datetime import datetime, timedelta

from dccore import constants as C
from dccore import rules
from dccore.contracts import Command, FaultKind, Reading, Scenario, SiteConfig
from dcsim import plant
from dcsim.weather import WeatherSeries
from dcsim.workload import InferenceLoad, JobScheduler, generate_jobs

_HOURS_PER_STEP = C.PHYSICS_STEP_S / 3600.0


class Simulator:
    def __init__(
        self,
        scenario: Scenario,
        seed: int,
        site: SiteConfig,
        weather: WeatherSeries,
        run_start: datetime | None = None,
    ) -> None:
        self.scenario = scenario
        self.seed = seed
        self.site = site
        self.weather = weather
        self.run_start = run_start if run_start is not None else weather.times[0]
        self.horizon_min = weather.minutes()
        self._plant = plant.PlantState(
            gh_temp_c=C.INITIAL_GH_TEMP_C, tank_soc_kwh=C.TANK_INITIAL_SOC_FRAC * site.tank_capacity_kwh
        )
        scale = rules.workload_scale(site)
        self._inference = InferenceLoad(seed, scenario.location.lon, scale)
        self._sched = JobScheduler(
            generate_jobs(seed, self.horizon_min, scale), capacity_kw=C.TRAINING_CAPACITY_KW * scale
        )
        self._m = 0  # next minute to simulate
        # cumulative meters (kWh, L, minutes)
        self._it_kwh = 0.0
        self._gh_kwh = 0.0
        self._dry_kwh = 0.0
        self._tower_kwh = 0.0
        self._tank_in_kwh = 0.0
        self._tank_out_kwh = 0.0
        self._backup_kwh = 0.0
        self._gas_kwh = 0.0
        self._pump_kwh = 0.0
        self._dry_fan_kwh = 0.0
        self._tower_fan_kwh = 0.0
        self._comfort_min = 0

    @property
    def minute(self) -> int:
        """Index of the next minute to be simulated (== readings produced so far)."""
        return self._m

    @property
    def true_gh_temp_c(self) -> float:
        """Simulation-truth greenhouse temperature (readings hide it during sensor_dropout)."""
        return self._plant.gh_temp_c

    def faults_at(self, m: int) -> frozenset[FaultKind]:
        """Faults scheduled by the scenario for minute ``m`` (window ``[start_min, end_min)``)."""
        return frozenset(
            f.kind
            for f in self.scenario.faults
            if f.start_min <= m and (f.end_min is None or m < f.end_min)
        )

    def jobs_report(self) -> dict:
        return self._sched.report()

    def step(self, cmd: Command, faults: frozenset[FaultKind]) -> Reading:
        """Advance one minute under ``cmd`` and ``faults``; returns the reading for that minute."""
        m = self._m
        if m >= self.horizon_min:
            raise RuntimeError(f"simulation horizon reached ({self.horizon_min} min)")
        t_start = self.run_start + timedelta(minutes=m)
        t_out, sw = self.weather.at_minute(m)

        inference_kw = self._inference.kw(m, t_start)
        training_kw = self._sched.step(m, cmd.defer_training)
        it_kw = inference_kw + training_kw

        pump_ok = "pump_failure" not in faults
        q = plant.step(
            self._plant,
            it_kw=it_kw,
            cmd=cmd,
            t_out_c=t_out,
            sw_wm2=sw,
            pump_ok=pump_ok,
            site=self.site,
        )

        h = _HOURS_PER_STEP
        self._it_kwh += it_kw * h
        self._gh_kwh += q["q_gh_kw"] * h
        self._dry_kwh += q["q_dry_kw"] * h
        self._tower_kwh += q["q_tower_kw"] * h
        self._tank_in_kwh += q["q_tank_in_kw"] * h
        self._tank_out_kwh += q["q_tank_out_kw"] * h
        self._backup_kwh += q["q_backup_kw"] * h
        self._gas_kwh += q["q_backup_kw"] * h / C.BOILER_EFFICIENCY
        # one pumping factor for greenhouse loop + tank charge/discharge (ARCH "Tank model")
        loop_kw = q["q_gh_kw"] + q["q_tank_in_kw"] + q["q_tank_out_kw"]
        self._pump_kwh += loop_kw * h * C.GH_PUMP_KWE_PER_KWTH
        self._dry_fan_kwh += q["q_dry_kw"] * h * C.DRY_FAN_KWE_PER_KWTH
        self._tower_fan_kwh += q["q_tower_kw"] * h * C.TOWER_FAN_KWE_PER_KWTH
        true_temp = self._plant.gh_temp_c
        self._comfort_min += rules.in_band(true_temp, self.site)  # sim truth, even during dropout
        self._m = m + 1

        return Reading(
            sim_time=t_start + timedelta(minutes=1),
            it_kw=it_kw,
            inference_kw=inference_kw,
            training_kw=training_kw,
            q_gh_kw=q["q_gh_kw"],
            q_dry_kw=q["q_dry_kw"],
            q_tower_kw=q["q_tower_kw"],
            q_backup_kw=q["q_backup_kw"],
            q_sun_kw=q["q_sun_kw"],
            q_vent_kw=q["q_vent_kw"],
            gh_temp_c=None if "sensor_dropout" in faults else true_temp,
            t_out_c=t_out,
            sw_wm2=sw,
            vent_frac=q["vent_frac"],
            gh_pump_ok=pump_ok,
            jobs_running=self._sched.running,
            jobs_waiting=self._sched.waiting,
            applied_command_id=cmd.id,
            faults_active=tuple(sorted(faults)),
            it_kwh_cum=self._it_kwh,
            gh_kwh_cum=self._gh_kwh,
            dry_kwh_cum=self._dry_kwh,
            tower_kwh_cum=self._tower_kwh,
            backup_heat_kwh_cum=self._backup_kwh,
            gas_kwh_cum=self._gas_kwh,
            water_l_cum=rules.water_l(self._tower_kwh),
            gh_pump_kwh_cum=self._pump_kwh,
            dry_fan_kwh_cum=self._dry_fan_kwh,
            tower_fan_kwh_cum=self._tower_fan_kwh,
            comfort_min_cum=self._comfort_min,
            minutes_cum=self._m,
            q_tank_in_kw=q["q_tank_in_kw"],
            q_tank_out_kw=q["q_tank_out_kw"],
            tank_soc_kwh=q["tank_soc_kwh"],
            tank_in_kwh_cum=self._tank_in_kwh,
            tank_out_kwh_cum=self._tank_out_kwh,
            boiler_setpoint_c=q["boiler_setpoint_c"],
            training_backlog_kwh=self._sched.backlog_kwh,
            training_min_slack_min=int(self._sched.min_slack_min),
            jobs_deferred_min_cum=int(self._sched.deferred_min_cum),
            jobs_missed_cum=int(self._sched.missed_cum),
        )
