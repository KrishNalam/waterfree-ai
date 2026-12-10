"""Live controller: ``python -m dcctl.live --run-id <uuid> --controller none|rule|mpc --speed <f>``.

Polls Postgres (psycopg, env ``DATABASE_URL``) every 100 ms wall and runs the SAME ``dcctl.policy.decide`` as batch
mode (no live-only rules). For each control boundary (``run_start + 5k min``) reached by the latest reading it
decides once, using only the latest boundary if several were crossed, and writes one ``decisions`` row; a
``commands`` row only when the setpoints changed; ``sensor_stale`` alerts (source 'controller') on a flip of the
stale flag. Before the first reading it writes the startup decision at ``run_start``.

M2: every decision also reads the newest weather forecast issued at or before ``sim_now`` (forecast honesty) and the
operator overrides in force (newest row per param). When the set of in-force override rows changes it makes an EXTRA
decision at ``latest.sim_time`` (if not already decided; command effective ``latest.sim_time + 1 min``) and marks the
newly applied rows (``applied_sim_time`` / ``applied_decision_id``); otherwise overrides are picked up at the next
boundary. ``--controller mpc`` runs the LP with the live time limit (``C.MPC_LIVE_TIME_LIMIT_S``).

Wall-clock staleness: if no new reading arrives for ``max(15 / speed, 10)`` wall-seconds, decide with
``sim_now = last reading time + 15 min`` (+ 1 min: ``rules.is_stale`` is strict ``>``) so the step is stale and
safe mode applies. That future sim time is only the staleness input (and the decision's ``sim_time``): the safe-mode
command itself is effective at ``last reading time + 1 min``, so a resumed feed is not overridden by a
future-dated command.

Exit: when ``runs.status`` is no longer 'running' (after one last pass so the final boundary is decided), or when
the feed has been silent for ``ORPHAN_FACTOR`` (10) x the wall-clock staleness threshold (exit code 2). The latter
is the orphan guard: if the runner is SIGKILLed nobody updates the run row, so the controller must give up on its
own once the simulator (which dies or finishes without a runner to finalise the run) stops posting readings.

This module never imports ``dcsim`` (AC18): everything arrives through the database.
"""

from __future__ import annotations

import argparse
import os
import sys
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, fields, replace
from datetime import datetime, timedelta
from typing import Any, Protocol

import psycopg
from psycopg.types.json import Jsonb

from dccore import constants as C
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
    WeatherForecast,
)
from dcctl.policy import configure_mpc, decide

DEFAULT_DATABASE_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres"
POLL_INTERVAL_S = 0.1
ORPHAN_FACTOR = 10  # feed silent for this many x wall_stale_after_s => nobody is running the simulator any more
EXIT_FEED_STALLED = 2
_STEP = timedelta(minutes=C.CONTROL_STEP_MIN)
_READING_COLUMNS = [f.name for f in fields(Reading)]


def boundary_index(run_start: datetime, latest_sim_time: datetime) -> int:
    """Index k of the newest control boundary ``run_start + 5k min`` that ``latest_sim_time`` has reached."""
    return int((latest_sim_time - run_start) // _STEP)


def wall_stale_after_s(speed: float) -> float:
    return max(C.STALE_AFTER_MIN / speed, 10.0)


def wall_stale_sim_now(latest_sim_time: datetime) -> datetime:
    """Sim time to decide at when the feed went quiet: 15 min after the last reading, +1 min so that the strict
    ``is_stale`` (> 15 min) holds even when the last reading itself had a valid temperature."""
    return latest_sim_time + timedelta(minutes=C.STALE_AFTER_MIN + 1)


@dataclass(frozen=True)
class RunInfo:
    run_id: str
    site_id: str
    run_start: datetime
    site: SiteConfig
    controller: ControllerName


class Store(Protocol):
    """Everything the loop needs from the database (faked in unit tests)."""

    def run_status(self) -> str | None: ...
    def latest_reading(self) -> Reading | None: ...
    def last_valid_time(self) -> datetime | None: ...
    def write_command(self, cmd: Command) -> int: ...
    def write_decision(self, d: Decision, command_id: int | None) -> int | None: ...
    def apply_alert(self, ev: AlertEvent) -> None: ...
    def forecast(self, sim_now: datetime) -> WeatherForecast | None: ...
    def overrides(self) -> Overrides: ...
    def mark_overrides_applied(
        self, ids: Sequence[int], sim_time: datetime, decision_id: int | None
    ) -> None: ...


class LiveController:
    def __init__(
        self,
        info: RunInfo,
        store: Store,
        *,
        speed: float,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
        log: Callable[[str], None] | None = None,
    ) -> None:
        self.info = info
        self.store = store
        self.stale_after_s = wall_stale_after_s(speed)
        self.clock = clock
        self.sleep = sleep
        self.log = log or (lambda msg: print(msg, file=sys.stderr, flush=True))
        self.state = ControllerState()
        self.decided_at: set[datetime] = set()
        self.last_k = 0  # boundary 0 is the startup decision
        self.started = False
        self._seen_sim_time: datetime | None = None
        self._seen_wall = clock()
        self._wall_stale_for: datetime | None = None
        self._ov = Overrides()  # in force as of the latest poll
        self._decided_ids: tuple[int, ...] = ()  # override rows in force at the last decision
        self._marked_ids: set[int] = set()  # override rows already marked applied
        self.decisions = 0
        self.commands = 0
        self.exit_code = 0

    # -- one decision ------------------------------------------------------------------------------------
    def _decide(
        self,
        sim_now: datetime,
        latest: Reading | None,
        last_valid: datetime | None,
        command_effective: datetime | None = None,
    ) -> Decision | None:
        if sim_now in self.decided_at:
            return None
        forecast = self.store.forecast(sim_now)
        if forecast is not None and forecast.issued_at > sim_now:  # forecast honesty: never from the future
            forecast = None
        ov = self._ov
        inp = ControllerInput(
            sim_now=sim_now,
            latest=latest,
            last_valid_gh_temp_time=last_valid if last_valid is not None else self.info.run_start,
            run_start=self.info.run_start,
            forecast=forecast,
            overrides=ov,
        )
        d = decide(self.info.controller, inp, self.info.site, self.state)
        command_id = d.command.id
        if d.command_changed:  # a new command: store it, then carry its DB id forward
            cmd = d.command
            if command_effective is not None:
                cmd = replace(cmd, effective_sim_time=command_effective)
            command_id = self.store.write_command(cmd)
            stored = replace(cmd, id=command_id)
            self.state.prev_command = stored
            d = replace(d, command=stored)
            self.commands += 1
        decision_id = self.store.write_decision(d, command_id)
        for ev in d.alerts:
            self.store.apply_alert(ev)
        new_ids = [i for i in ov.ids if i not in self._marked_ids]
        if new_ids:  # rows this decision took into account (their values are in d.inputs["overrides"])
            self.store.mark_overrides_applied(new_ids, sim_now, decision_id)
            self._marked_ids.update(new_ids)
        self._decided_ids = tuple(ov.ids)
        self.decided_at.add(sim_now)
        self.decisions += 1
        return d

    # -- one poll ----------------------------------------------------------------------------------------
    def _boundary_pass(self, latest: Reading) -> bool:
        """Decide the newest control boundary ``latest`` has reached, once (only the latest if several crossed)."""
        k = boundary_index(self.info.run_start, latest.sim_time)
        if k <= self.last_k:
            return False
        self.last_k = k
        self._decide(self.info.run_start + k * _STEP, latest, self.store.last_valid_time())
        return True

    def _override_pass(self, latest: Reading) -> None:
        """A changed set of in-force override rows => one extra decision at the latest reading's time."""
        if self._ov.ids == self._decided_ids or latest.sim_time in self.decided_at:
            return
        self._decide(
            latest.sim_time, latest, self.store.last_valid_time(),
            command_effective=latest.sim_time + timedelta(minutes=1),
        )  # fmt: skip

    def tick(self) -> bool:
        """One 100 ms iteration. Returns False when the loop should exit (see ``exit_code``)."""
        if self.store.run_status() != "running":
            if self.started:  # one last pass: the readings that arrived since the previous tick may cross a boundary
                latest = self.store.latest_reading()
                if latest is not None:
                    self._boundary_pass(latest)
            return False
        self._ov = self.store.overrides()
        if not self.started:  # before the first reading: startup decision at run_start
            self.started = True
            self._decide(self.info.run_start, None, None)
        latest = self.store.latest_reading()
        now = self.clock()
        if latest is not None and latest.sim_time != self._seen_sim_time:
            self._seen_sim_time = latest.sim_time
            self._seen_wall = now
        if now - self._seen_wall > ORPHAN_FACTOR * self.stale_after_s:
            self.log(f"no new reading for {now - self._seen_wall:.0f} s: simulator gone, controller exiting")
            self.exit_code = EXIT_FEED_STALLED
            return False
        if latest is None:
            return True
        if self._boundary_pass(latest):
            return True
        if now - self._seen_wall > self.stale_after_s:
            if self._wall_stale_for != latest.sim_time:
                self._wall_stale_for = latest.sim_time
                self.log(f"no new reading for {now - self._seen_wall:.0f} s: deciding in safe mode")
                self._decide(
                    wall_stale_sim_now(latest.sim_time),
                    latest,
                    self.store.last_valid_time(),
                    command_effective=latest.sim_time + timedelta(minutes=1),
                )
        else:  # a dead feed stays in safe mode; overrides wait for the feed to resume
            self._override_pass(latest)
        return True

    def run(self) -> int:
        while self.tick():
            self.sleep(POLL_INTERVAL_S)
        return self.exit_code


# ---------------------------------------------------------------- Postgres store


class PgStore:
    def __init__(self, conn: psycopg.Connection, info: RunInfo) -> None:
        self.conn = conn
        self.info = info
        self._select_reading = (
            f"select {', '.join(_READING_COLUMNS)} from public.readings where run_id = %s "
            "order by sim_time desc limit 1"
        )

    def run_status(self) -> str | None:
        row = self.conn.execute("select status from public.runs where id = %s", (self.info.run_id,)).fetchone()
        return row[0] if row else None

    def latest_reading(self) -> Reading | None:
        cur = self.conn.execute(self._select_reading, (self.info.run_id,))
        row = cur.fetchone()
        if row is None:
            return None
        d: dict[str, Any] = dict(zip(_READING_COLUMNS, row, strict=True))
        d["faults_active"] = list(d["faults_active"] or [])
        return Reading.from_json(d)

    def last_valid_time(self) -> datetime | None:
        row = self.conn.execute(
            "select max(sim_time) from public.readings where run_id = %s and gh_temp_c is not null",
            (self.info.run_id,),
        ).fetchone()
        return row[0] if row else None

    def write_command(self, cmd: Command) -> int:
        row = self.conn.execute(
            "insert into public.commands (run_id, site_id, effective_sim_time, controller, gh_max_kw, dry_max_kw, "
            "vent_frac, defer_training, safe_mode, reason, reason_codes, boiler_setpoint_c, tank_charge_kw, "
            "tank_discharge_kw) values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) returning id",
            (
                self.info.run_id, self.info.site_id, cmd.effective_sim_time, self.info.controller,
                cmd.gh_max_kw, cmd.dry_max_kw, cmd.vent_frac, cmd.defer_training, cmd.safe_mode,
                cmd.reason, list(cmd.reason_codes), cmd.boiler_setpoint_c, cmd.tank_charge_kw, cmd.tank_discharge_kw,
            ),
        ).fetchone()  # fmt: skip
        assert row is not None
        return int(row[0])

    def write_decision(self, d: Decision, command_id: int | None) -> int | None:
        row = self.conn.execute(
            "insert into public.decisions (run_id, site_id, sim_time, controller, command_id, command_changed, "
            "stale, inputs, reason, reason_codes, override_applied, plan) "
            "values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) "
            "on conflict (run_id, sim_time) do nothing returning id",
            (
                self.info.run_id, self.info.site_id, d.sim_time, d.controller, command_id, d.command_changed,
                d.stale, Jsonb(d.inputs), d.reason, list(d.reason_codes), d.override_applied,
                Jsonb(d.plan) if d.plan is not None else None,
            ),
        ).fetchone()  # fmt: skip
        return int(row[0]) if row else None

    def forecast(self, sim_now: datetime) -> WeatherForecast | None:
        cur = self.conn.execute("select * from public.forecast_at(%s, %s)", (self.info.run_id, sim_now))
        names = [c.name for c in cur.description or ()]
        rows = [dict(zip(names, r, strict=True)) for r in cur.fetchall()]
        if not rows:
            return None
        issued_at = rows[0]["issued_at"]
        if issued_at > sim_now:  # forecast_at already guarantees this; belt and braces for honesty
            return None
        return WeatherForecast.from_rows(issued_at, rows)

    def overrides(self) -> Overrides:
        rows = self.conn.execute(
            "select distinct on (param) id, param, value from public.operator_overrides "
            "where run_id = %s order by param, id desc",
            (self.info.run_id,),
        ).fetchall()
        values = {param: float(value) for _id, param, value in rows}
        return Overrides(
            heating_setpoint_c=values.get("heating_setpoint_c"),
            gh_max_kw=values.get("gh_max_kw"),
            dry_max_kw=values.get("dry_max_kw"),
            ids=tuple(sorted(int(i) for i, _p, _v in rows)),
        )

    def mark_overrides_applied(self, ids: Sequence[int], sim_time: datetime, decision_id: int | None) -> None:
        self.conn.execute(
            "update public.operator_overrides set applied_sim_time = %s, applied_decision_id = %s "
            "where id = any(%s) and applied_sim_time is null",
            (sim_time, decision_id, list(ids)),
        )

    def apply_alert(self, ev: AlertEvent) -> None:
        if ev.action == "open":
            self.conn.execute(
                "insert into public.alerts (run_id, site_id, kind, severity, message, source, opened_sim_time) "
                "values (%s, %s, %s, %s, %s, 'controller', %s) on conflict do nothing",
                (self.info.run_id, self.info.site_id, ev.kind, ev.severity, ev.message, ev.sim_time),
            )
        else:
            self.conn.execute(
                "update public.alerts set resolved_sim_time = %s "
                "where run_id = %s and kind = %s and resolved_sim_time is null",
                (ev.sim_time, self.info.run_id, ev.kind),
            )


def load_run_info(conn: psycopg.Connection, run_id: str, controller: str) -> RunInfo:
    row = conn.execute(
        "select r.site_id::text, r.sim_start, r.site_config, s.slug, s.name, s.lat, s.lon, s.heating_setpoint_c, "
        "s.band_low_c, s.band_high_c, s.vent_setpoint_c, s.gh_floor_m2, s.it_capacity_kw, s.gh_loop_capacity_kw, "
        "s.dry_max_kw, s.boiler_capacity_kw, s.tank_capacity_kwh, s.tank_max_kw "
        "from public.runs r join public.sites s on s.id = r.site_id where r.id = %s",
        (run_id,),
    ).fetchone()
    if row is None:
        raise SystemExit(f"dcctl.live: run {run_id} not found")
    site_id, sim_start, site_config, *site_cols = row
    if sim_start is None:
        raise SystemExit(f"dcctl.live: run {run_id} has no sim_start (the runner sets it before launch)")
    names = ["slug", "name", "lat", "lon", "heating_setpoint_c", "band_low_c", "band_high_c", "vent_setpoint_c",
            "gh_floor_m2", "it_capacity_kw", "gh_loop_capacity_kw", "dry_max_kw", "boiler_capacity_kw",
            "tank_capacity_kwh", "tank_max_kw"]  # fmt: skip
    from_row = SiteConfig.from_dict(dict(zip(names, site_cols, strict=True)))
    site = SiteConfig.from_dict(site_config) if site_config and "slug" in site_config else from_row
    return RunInfo(run_id, site_id, sim_start, site, controller)  # type: ignore[arg-type]


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m dcctl.live", description="live controller (DB poll)")
    ap.add_argument("--run-id", required=True)
    ap.add_argument("--controller", required=True, choices=["none", "rule", "mpc"])
    ap.add_argument("--speed", type=float, required=True)
    args = ap.parse_args(argv)
    if args.controller == "mpc":
        configure_mpc(time_limit_s=C.MPC_LIVE_TIME_LIMIT_S)  # live only; batch stays unlimited
    url = os.environ.get("DATABASE_URL", DEFAULT_DATABASE_URL)
    with psycopg.connect(url, autocommit=True) as conn:
        info = load_run_info(conn, args.run_id, args.controller)
        return LiveController(info, PgStore(conn, info), speed=args.speed).run()


if __name__ == "__main__":
    sys.exit(main())
