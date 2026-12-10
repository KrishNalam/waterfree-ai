"""Dataclass contracts shared by dcsim, dcctl, dcapp and the DB/ingest layer (ARCH: dccore.contracts).

Times are aware UTC ``datetime``. JSON uses ISO ``YYYY-MM-DDTHH:MM:SSZ``.
"""

from __future__ import annotations

import itertools
import json
from collections.abc import Mapping, Sequence
from dataclasses import MISSING, dataclass, field, fields
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any, Literal

from . import constants as C

FaultKind = Literal["pump_failure", "sensor_dropout"]
ControllerName = Literal["none", "rule", "mpc"]
OverrideParam = Literal["heating_setpoint_c", "gh_max_kw", "dry_max_kw"]

# scenarios/ at the repo root: src/dccore/contracts.py -> parents[2]
SCENARIOS_DIR = Path(__file__).resolve().parents[2] / "scenarios"


def _iso(dt: datetime) -> str:
    return dt.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse_dt(s: str | datetime) -> datetime:
    dt = s if isinstance(s, datetime) else datetime.fromisoformat(s)
    return dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)


def _opt_float(v: Any) -> float | None:
    return None if v is None else float(v)


def _opt_int(v: Any) -> int | None:
    return None if v is None else int(v)


@dataclass(frozen=True, slots=True)
class SiteConfig:
    slug: str
    name: str
    lat: float
    lon: float
    heating_setpoint_c: float = float(C.DEFAULT_HEATING_SETPOINT_C)
    band_low_c: float = float(C.DEFAULT_BAND_LOW_C)
    band_high_c: float = float(C.DEFAULT_BAND_HIGH_C)
    vent_setpoint_c: float = float(C.DEFAULT_VENT_SETPOINT_C)
    gh_floor_m2: float = float(C.GH_FLOOR_M2)
    # M2 sizing (defaults = constants)
    it_capacity_kw: float = float(C.IT_CAPACITY_KW)
    gh_loop_capacity_kw: float = float(C.GH_LOOP_CAPACITY_KW)
    dry_max_kw: float = float(C.DRY_MAX_KW)
    boiler_capacity_kw: float = float(C.BOILER_CAPACITY_KW)
    tank_capacity_kwh: float = float(C.TANK_CAPACITY_KWH)
    tank_max_kw: float = float(C.TANK_MAX_KW)

    def to_dict(self) -> dict:
        return {f.name: getattr(self, f.name) for f in fields(self)}

    @staticmethod
    def from_dict(d: dict) -> SiteConfig:
        known = {f.name for f in fields(SiteConfig)}
        return SiteConfig(**{k: v for k, v in d.items() if k in known})


@dataclass(frozen=True, slots=True)
class FaultWindow:
    """Batch-scenario fault schedule, minutes from run start. end_min None = until end."""

    kind: FaultKind
    start_min: int
    end_min: int | None = None

    def to_dict(self) -> dict:
        return {"kind": self.kind, "start_min": self.start_min, "end_min": self.end_min}

    @staticmethod
    def from_dict(d: dict) -> FaultWindow:
        return FaultWindow(kind=d["kind"], start_min=int(d["start_min"]), end_min=_opt_int(d.get("end_min")))


@dataclass(frozen=True, slots=True)
class Location:
    name: str
    lat: float
    lon: float

    def to_dict(self) -> dict:
        return {"name": self.name, "lat": self.lat, "lon": self.lon}

    @staticmethod
    def from_dict(d: dict) -> Location:
        return Location(name=d["name"], lat=float(d["lat"]), lon=float(d["lon"]))


@dataclass(frozen=True, slots=True)
class Scenario:
    key: str
    name: str
    location: Location
    start_date: date  # inclusive UTC dates, hourly weather 00:00..23:00
    end_date: date
    weather_fixture: str | None  # file name under dcsim/data/weather, or None -> fetch + cache
    faults: tuple[FaultWindow, ...] = ()
    grid_co2_kg_per_kwh: float | None = None  # None -> constants.GRID_CO2_KG_PER_KWH

    def to_dict(self) -> dict:
        return {
            "key": self.key,
            "name": self.name,
            "location": self.location.to_dict(),
            "start_date": self.start_date.isoformat(),
            "end_date": self.end_date.isoformat(),
            "weather_fixture": self.weather_fixture,
            "faults": [f.to_dict() for f in self.faults],
            "grid_co2_kg_per_kwh": self.grid_co2_kg_per_kwh,
        }

    @staticmethod
    def from_dict(d: dict) -> Scenario:
        return Scenario(
            key=d["key"],
            name=d["name"],
            location=Location.from_dict(d["location"]),
            start_date=date.fromisoformat(d["start_date"]),
            end_date=date.fromisoformat(d["end_date"]),
            weather_fixture=d.get("weather_fixture"),
            faults=tuple(FaultWindow.from_dict(f) for f in d.get("faults", [])),
            grid_co2_kg_per_kwh=_opt_float(d.get("grid_co2_kg_per_kwh")),
        )

    @staticmethod
    def load(path_or_key: str) -> Scenario:
        """Load a scenario from a JSON path, or from ``scenarios/<key>.json`` for a bare key."""
        p = Path(path_or_key)
        looks_like_path = p.suffix == ".json" or p.parent != Path(".")
        if not looks_like_path:
            p = SCENARIOS_DIR / f"{path_or_key}.json"
        return Scenario.from_dict(json.loads(p.read_text(encoding="utf-8")))


@dataclass(frozen=True, slots=True)
class TrainingJob:
    id: int
    arrival_min: int
    duration_min: int
    deadline_min: int
    power_kw: float


@dataclass(frozen=True, slots=True)
class Reading:
    """One per sim-minute. Field names == readings table columns == ingest JSON keys."""

    sim_time: datetime  # end of the minute interval it describes, (sim_time-1min, sim_time]
    it_kw: float
    inference_kw: float
    training_kw: float
    q_gh_kw: float
    q_dry_kw: float
    q_tower_kw: float  # DC-side split; sums to it_kw
    q_backup_kw: float
    q_sun_kw: float
    q_vent_kw: float  # greenhouse side (q_vent may be < 0 if T_out > T_gh)
    gh_temp_c: float | None  # None while sensor_dropout active
    t_out_c: float
    sw_wm2: float
    vent_frac: float
    gh_pump_ok: bool  # False while pump_failure active
    jobs_running: int
    jobs_waiting: int
    applied_command_id: int | None  # live: DB id; batch: sequence no.
    faults_active: tuple[FaultKind, ...]
    # cumulative meters since run start (kWh, L, minutes)
    it_kwh_cum: float
    gh_kwh_cum: float
    dry_kwh_cum: float
    tower_kwh_cum: float
    backup_heat_kwh_cum: float
    gas_kwh_cum: float
    water_l_cum: float
    gh_pump_kwh_cum: float
    dry_fan_kwh_cum: float
    tower_fan_kwh_cum: float
    comfort_min_cum: int  # sim-truth comfort meter (counts even during dropout)
    minutes_cum: int
    # M2 (appended; all defaulted so M1 call sites and old JSON keep working)
    q_tank_in_kw: float = 0.0  # DC -> tank (a DC-side sink)
    q_tank_out_kw: float = 0.0  # tank -> greenhouse loop
    tank_soc_kwh: float = 0.0  # end of minute
    tank_in_kwh_cum: float = 0.0
    tank_out_kwh_cum: float = 0.0
    boiler_setpoint_c: float | None = None  # thermostat setpoint applied this minute
    training_backlog_kwh: float = 0.0  # remaining energy of released, unfinished jobs, end of minute
    training_min_slack_min: int = 1440  # min over WAITING jobs of (deadline - duration - now), clamped [0, 1440]
    jobs_deferred_min_cum: int = 0  # job-minutes a released job waited under defer before its latest start
    jobs_missed_cum: int = 0  # jobs finished after their deadline so far

    def to_json(self) -> dict:
        d: dict[str, Any] = {}
        for f in fields(self):
            v = getattr(self, f.name)
            if f.name == "sim_time":
                v = _iso(v)
            elif f.name == "faults_active":
                v = list(v)
            d[f.name] = v
        return d

    @staticmethod
    def from_json(d: dict) -> Reading:
        float_fields = {
            "it_kw", "inference_kw", "training_kw", "q_gh_kw", "q_dry_kw", "q_tower_kw", "q_backup_kw",
            "q_sun_kw", "q_vent_kw", "t_out_c", "sw_wm2", "vent_frac", "it_kwh_cum", "gh_kwh_cum",
            "dry_kwh_cum", "tower_kwh_cum", "backup_heat_kwh_cum", "gas_kwh_cum", "water_l_cum",
            "gh_pump_kwh_cum", "dry_fan_kwh_cum", "tower_fan_kwh_cum",
            "q_tank_in_kw", "q_tank_out_kw", "tank_soc_kwh", "tank_in_kwh_cum", "tank_out_kwh_cum",
            "training_backlog_kwh",
        }  # fmt: skip
        int_fields = {
            "jobs_running", "jobs_waiting", "comfort_min_cum", "minutes_cum",
            "training_min_slack_min", "jobs_deferred_min_cum", "jobs_missed_cum",
        }  # fmt: skip
        kw: dict[str, Any] = {}
        for f in fields(Reading):
            if f.name not in d and f.default is not MISSING:
                continue  # new M2 key absent (old rows / old devices) -> dataclass default
            v = d[f.name]
            if f.name == "sim_time":
                v = _parse_dt(v)
            elif f.name == "faults_active":
                v = tuple(v)
            elif f.name in ("gh_temp_c", "boiler_setpoint_c"):
                v = _opt_float(v)
            elif f.name == "applied_command_id":
                v = _opt_int(v)
            elif f.name == "gh_pump_ok":
                v = bool(v)
            elif f.name in float_fields:
                v = float(v)
            elif f.name in int_fields:
                v = int(v)
            kw[f.name] = v
        return Reading(**kw)


@dataclass(frozen=True, slots=True)
class Command:
    id: int | None  # None until stored; batch assigns 1, 2, 3...
    effective_sim_time: datetime
    gh_max_kw: float
    dry_max_kw: float
    vent_frac: float
    defer_training: bool
    safe_mode: bool
    reason: str  # non-empty (AC9)
    reason_codes: tuple[str, ...]  # from rules.REASON_TEXT keys, in field order gh, dry, vent, defer, safe
    boiler_setpoint_c: float | None = None  # None = device default = site.heating_setpoint_c
    tank_charge_kw: float = 0.0  # cap on DC -> tank
    tank_discharge_kw: float = 0.0  # cap on tank -> greenhouse; never both > 0

    def __post_init__(self) -> None:
        if self.tank_charge_kw > 0 and self.tank_discharge_kw > 0:
            raise ValueError("Command: tank_charge_kw and tank_discharge_kw must not both be > 0")

    def same_setpoints(self, other: Command | None) -> bool:
        """Compare the eight setpoint fields only (not id, time, reason)."""
        if other is None:
            return False
        return (
            self.gh_max_kw == other.gh_max_kw
            and self.dry_max_kw == other.dry_max_kw
            and self.vent_frac == other.vent_frac
            and self.defer_training == other.defer_training
            and self.safe_mode == other.safe_mode
            and self.boiler_setpoint_c == other.boiler_setpoint_c
            and self.tank_charge_kw == other.tank_charge_kw
            and self.tank_discharge_kw == other.tank_discharge_kw
        )

    def to_json(self) -> dict:
        return {
            "id": self.id,
            "effective_sim_time": _iso(self.effective_sim_time),
            "gh_max_kw": self.gh_max_kw,
            "dry_max_kw": self.dry_max_kw,
            "vent_frac": self.vent_frac,
            "defer_training": self.defer_training,
            "safe_mode": self.safe_mode,
            "reason": self.reason,
            "reason_codes": list(self.reason_codes),
            "boiler_setpoint_c": self.boiler_setpoint_c,
            "tank_charge_kw": self.tank_charge_kw,
            "tank_discharge_kw": self.tank_discharge_kw,
        }

    @staticmethod
    def from_json(d: dict) -> Command:
        return Command(
            id=_opt_int(d.get("id")),
            effective_sim_time=_parse_dt(d["effective_sim_time"]),
            gh_max_kw=float(d["gh_max_kw"]),
            dry_max_kw=float(d["dry_max_kw"]),
            vent_frac=float(d["vent_frac"]),
            defer_training=bool(d["defer_training"]),
            safe_mode=bool(d["safe_mode"]),
            reason=d["reason"],
            reason_codes=tuple(d["reason_codes"]),
            boiler_setpoint_c=_opt_float(d.get("boiler_setpoint_c")),
            tank_charge_kw=float(d.get("tank_charge_kw") or 0.0),
            tank_discharge_kw=float(d.get("tank_discharge_kw") or 0.0),
        )


@dataclass(frozen=True, slots=True)
class Overrides:
    """Live operator overrides in force (None = not overridden)."""

    heating_setpoint_c: float | None = None
    gh_max_kw: float | None = None
    dry_max_kw: float | None = None
    ids: tuple[int, ...] = ()  # DB ids (live) / schedule indices (batch) of the rows in force; NOT compared

    def same_values(self, other: Overrides | None) -> bool:
        o = other if other is not None else Overrides()
        return (
            self.heating_setpoint_c == o.heating_setpoint_c
            and self.gh_max_kw == o.gh_max_kw
            and self.dry_max_kw == o.dry_max_kw
        )

    def to_dict(self) -> dict:
        return {
            "heating_setpoint_c": self.heating_setpoint_c,
            "gh_max_kw": self.gh_max_kw,
            "dry_max_kw": self.dry_max_kw,
        }


@dataclass(frozen=True, slots=True)
class OverrideEvent:
    """Batch override schedule entry: at ``minute`` from run start, ``param`` becomes ``value``."""

    minute: int
    param: OverrideParam
    value: float


@dataclass(frozen=True, slots=True)
class WeatherForecast:
    issued_at: datetime  # whole UTC hour, <= the sim time it is used at
    times: tuple[datetime, ...]  # issued_at + h hours, h = 0..FORECAST_HORIZON_H
    temp_c: tuple[float, ...]  # point values at times; [0] = observed at issue time
    sw_wm2: tuple[float, ...]  # mean of the hour ENDING at times[i] (Open-Meteo convention); [0] = observed

    def temp_at(self, t: datetime) -> float:
        """Linear interpolation between points, clamped to the ends."""
        ts = self.times
        if t <= ts[0]:
            return self.temp_c[0]
        if t >= ts[-1]:
            return self.temp_c[-1]
        for i in range(1, len(ts)):
            if t <= ts[i]:
                span = (ts[i] - ts[i - 1]).total_seconds()
                w = (t - ts[i - 1]).total_seconds() / span
                return self.temp_c[i - 1] + w * (self.temp_c[i] - self.temp_c[i - 1])
        return self.temp_c[-1]  # pragma: no cover

    def _sw_value_at(self, t: datetime) -> float:
        """Piecewise-constant shortwave: the hour (times[i-1], times[i]] has mean sw_wm2[i]; clamped at the ends."""
        ts = self.times
        if t < ts[0]:
            return self.sw_wm2[0]
        for i in range(1, len(ts)):
            if t < ts[i]:
                return self.sw_wm2[i]
        return self.sw_wm2[-1]

    def sw_mean(self, t0: datetime, t1: datetime) -> float:
        """Time-weighted mean over [t0, t1) of the hour-ending means; clamped at the ends."""
        if t1 <= t0:
            return self._sw_value_at(t0)
        cuts = sorted({t0, t1, *(x for x in self.times if t0 < x < t1)})
        total = 0.0
        for a, b in itertools.pairwise(cuts):
            total += self._sw_value_at(a) * (b - a).total_seconds()
        return total / (t1 - t0).total_seconds()

    def to_rows(self) -> list[dict]:
        return [
            {"valid_time": _iso(t), "lead_h": h, "temp_c": self.temp_c[h], "sw_wm2": self.sw_wm2[h]}
            for h, t in enumerate(self.times)
        ]

    @staticmethod
    def from_rows(issued_at: datetime, rows: Sequence[Mapping]) -> WeatherForecast:
        ordered = sorted(rows, key=lambda r: _parse_dt(r["valid_time"]))
        return WeatherForecast(
            issued_at=issued_at,
            times=tuple(_parse_dt(r["valid_time"]) for r in ordered),
            temp_c=tuple(float(r["temp_c"]) for r in ordered),
            sw_wm2=tuple(float(r["sw_wm2"]) for r in ordered),
        )


@dataclass(frozen=True, slots=True)
class ControllerInput:
    sim_now: datetime
    latest: Reading | None  # None before the first reading (startup)
    last_valid_gh_temp_time: datetime  # initialised to run start
    run_start: datetime
    forecast: WeatherForecast | None = None
    overrides: Overrides = Overrides()


@dataclass(slots=True)
class ControllerState:
    prev_command: Command | None = None
    safe_mode: bool = False
    prev_overrides: Overrides = Overrides()
    mpc_cache: object | None = None  # control-private


@dataclass(frozen=True, slots=True)
class AlertEvent:
    kind: Literal["gh_out_of_band", "fault_active", "sensor_stale"]
    action: Literal["open", "resolve"]
    sim_time: datetime
    severity: Literal["warning", "critical"]
    message: str


@dataclass(frozen=True, slots=True)
class Decision:
    sim_time: datetime
    controller: ControllerName
    command: Command  # final command for this control step (may equal previous)
    command_changed: bool
    stale: bool
    inputs: dict  # snapshot: gh_temp_c, t_out_c, it_kw, gh_pump_ok, minutes_since_valid
    alerts: tuple[AlertEvent, ...] = field(default=())  # sensor_stale open/resolve events from this step
    reason: str = ""  # built from THIS step's inputs (the carried command keeps its own reason)
    reason_codes: tuple[str, ...] = ()
    override_applied: bool = False
    plan: dict | None = None
