"""Live device loop: ``python -m dcsim.live --spec <run_spec.json>`` with env ``DC_DEVICE_KEY``.

Plays the data centre + greenhouse the way a real device would: one reading per sim-minute, POSTed to the
Supabase ingest function with the site's device key. The ingest response carries the newest command and the
injected faults back; they apply from the NEXT simulated minute. The loop never blocks waiting for a command
(startup command = all zeros, as in controller precedence step 1) and exchanges data ONLY through ingest (AC18:
this module never imports ``dcctl``; it does not touch the DB).

run_spec.json::

    {"run_id": uuid, "scenario": Scenario.to_dict(), "seed": int, "site": SiteConfig.to_dict(), "speed": float,
     "ingest_url": "http://127.0.0.1:54321/functions/v1/ingest",
     "controller": "none"|"rule"|"mpc",    # runs.controller; logs only (the plant is controller-agnostic)
     "max_minutes": int | null}            # optional horizon truncation (dc live --max-minutes)

Pacing: minute ``m`` is simulated at ``wall_start + m / speed``. When the loop is behind schedule it keeps
simulating without sleeping and buffers up to 120 readings (the ingest limit) per request. Exit codes: 0 at the
horizon or on HTTP 409 (run stopped/finished), 1 on a fatal error (bad key/run/payload, ingest unreachable).
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx

from dccore import rules
from dccore.contracts import Command, FaultKind, Reading, Scenario, SiteConfig
from dcsim.simulator import Simulator
from dcsim.weather import load_weather

MAX_BATCH = 120  # ingest accepts 1..120 readings per request
MAX_CONSECUTIVE_FAILURES = 30  # transient ingest failures in a row before giving up
HTTP_TIMEOUT_S = 15.0
DEFAULT_SPEED = 24.0
_FAULT_KINDS = frozenset({"pump_failure", "sensor_dropout"})


@dataclass(frozen=True)
class IngestResponse:
    status: int
    body: dict[str, Any]


class TransientIngestError(RuntimeError):
    """Network failure or 5xx: the buffer is kept and the send is retried."""


Poster = Callable[[list[dict]], IngestResponse]


def due_wall_time(wall_start: float, minute: int, speed: float) -> float:
    """Wall-clock time at which sim-minute ``minute`` is due (pacing at ``speed`` sim-minutes per second)."""
    return wall_start + minute / speed


def should_flush(buffered: int, behind: bool, last: bool) -> bool:
    """Post when caught up, when the buffer is full, or at the end of the horizon."""
    return buffered > 0 and (last or not behind or buffered >= MAX_BATCH)


def startup_command(run_start: datetime) -> Command:
    """The device-local default before any controller command arrives: all actuators at safe defaults."""
    return Command(
        id=None,
        effective_sim_time=run_start,
        gh_max_kw=0.0,
        dry_max_kw=0.0,
        vent_frac=0.0,
        defer_training=False,
        safe_mode=False,
        reason=rules.build_reason(["STARTUP"], {}),
        reason_codes=("STARTUP",),
    )


def parse_faults(raw: Any) -> frozenset[FaultKind]:
    return frozenset(k for k in (raw or []) if k in _FAULT_KINDS)  # type: ignore[misc]


class DeviceLoop:
    """The minute loop. ``clock``/``sleep`` are injectable so pacing, buffering and ordering are unit-testable."""

    def __init__(
        self,
        sim: Simulator,
        post: Poster,
        *,
        speed: float,
        horizon_min: int | None = None,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
        log: Callable[[str], None] | None = None,
    ) -> None:
        if speed <= 0:
            raise ValueError("speed must be > 0")
        self.sim = sim
        self.post = post
        self.speed = speed
        self.horizon = sim.horizon_min if horizon_min is None else min(sim.horizon_min, horizon_min)
        self.clock = clock
        self.sleep = sleep
        self.log = log or (lambda msg: print(msg, file=sys.stderr, flush=True))
        self.cmd: Command = startup_command(sim.run_start)
        self.injected: frozenset[FaultKind] = frozenset()
        self.buffer: list[Reading] = []
        self.sent = 0
        self.posts = 0
        self.max_buffer_seen = 0
        self._failures = 0

    # -- response handling -------------------------------------------------------------------------------
    def apply_response(self, body: dict[str, Any]) -> None:
        """Adopt the command and injected faults from an ingest 200; both apply from the next minute."""
        raw = body.get("command")
        if raw:
            new = Command.from_json(raw)
            if new.id != self.cmd.id:
                self.cmd = new
        self.injected = parse_faults(body.get("faults_active"))

    # -- sending -----------------------------------------------------------------------------------------
    def _send(self) -> int | None:
        """Post the buffer once. Returns an exit code if the loop must stop (0 on 409, 1 fatal), else None."""
        if not self.buffer:
            return None
        batch = self.buffer[:MAX_BATCH]
        try:
            resp = self.post([r.to_json() for r in batch])
        except TransientIngestError as e:
            self._failures += 1
            self.log(f"ingest unavailable ({e}); keeping {len(self.buffer)} buffered readings")
            if self._failures >= MAX_CONSECUTIVE_FAILURES:
                self.log("giving up: ingest unreachable")
                return 1
            return None
        if resp.status >= 500 or resp.status == 429:
            self._failures += 1
            self.log(f"ingest returned {resp.status}; keeping {len(self.buffer)} buffered readings")
            return 1 if self._failures >= MAX_CONSECUTIVE_FAILURES else None
        self._failures = 0
        if resp.status == 200:
            del self.buffer[: len(batch)]
            self.sent += len(batch)
            self.posts += 1
            self.apply_response(resp.body)
            return None
        if resp.status == 409:
            self.log(f"run is {resp.body.get('run_status', 'not running')}; stopping")
            return 0
        self.log(f"ingest rejected the request: HTTP {resp.status} {json.dumps(resp.body)[:500]}")
        return 1

    def _flush(self, *, block: bool) -> int | None:
        """Send everything buffered. ``block``: keep retrying (with a pause) until the buffer is empty."""
        while self.buffer:
            code = self._send()
            if code is not None:
                return code
            if self._failures:  # the last attempt failed transiently; the buffer is kept
                if not block:
                    return None
                self.sleep(min(0.25 * 2 ** (self._failures - 1), 5.0))
        return None

    # -- main loop ---------------------------------------------------------------------------------------
    def run(self) -> int:
        wall_start = self.clock()
        for m in range(self.horizon):
            delay = due_wall_time(wall_start, m, self.speed) - self.clock()
            if delay > 0:
                self.sleep(delay)
            faults = self.injected | self.sim.faults_at(m)
            self.buffer.append(self.sim.step(self.cmd, faults))
            self.max_buffer_seen = max(self.max_buffer_seen, len(self.buffer))
            last = m == self.horizon - 1
            behind = self.clock() > due_wall_time(wall_start, m + 1, self.speed)
            if should_flush(len(self.buffer), behind, last):
                code = self._flush(block=last or len(self.buffer) >= MAX_BATCH)
                if code is not None:
                    return code
        return 0


# ---------------------------------------------------------------- process entry point


def make_http_poster(ingest_url: str, run_id: str, device_key: str, client: httpx.Client | None = None) -> Poster:
    """POST ``{"run_id", "readings"}`` with the device key header; never logs the key."""
    c = client if client is not None else httpx.Client(timeout=HTTP_TIMEOUT_S)

    def post(readings: list[dict]) -> IngestResponse:
        try:
            resp = c.post(
                ingest_url,
                headers={"x-device-key": device_key, "content-type": "application/json"},
                json={"run_id": run_id, "readings": readings},
            )
        except httpx.HTTPError as e:
            raise TransientIngestError(type(e).__name__) from e
        try:
            body = resp.json()
        except ValueError:
            body = {}
        return IngestResponse(resp.status_code, body if isinstance(body, dict) else {})

    return post


def load_spec(path: str | Path) -> dict:
    spec = json.loads(Path(path).read_text(encoding="utf-8"))
    for key in ("run_id", "scenario", "seed", "site", "speed", "ingest_url", "controller"):
        if key not in spec:
            raise ValueError(f"run spec is missing '{key}'")
    return spec


def build_loop(spec: dict, device_key: str, client: httpx.Client | None = None) -> DeviceLoop:
    scenario = Scenario.from_dict(spec["scenario"])
    weather = load_weather(scenario)
    sim = Simulator(
        scenario,
        int(spec["seed"]),
        SiteConfig.from_dict(spec["site"]),
        weather,
    )
    post = make_http_poster(spec["ingest_url"], str(spec["run_id"]), device_key, client)
    return DeviceLoop(
        sim, post, speed=float(spec.get("speed") or DEFAULT_SPEED), horizon_min=spec.get("max_minutes")
    )


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m dcsim.live", description="live simulated device (ingest only)")
    ap.add_argument("--spec", required=True, help="path to run_spec.json")
    args = ap.parse_args(argv)
    key = os.environ.get("DC_DEVICE_KEY", "")
    if not key:
        print("dcsim.live: env DC_DEVICE_KEY is not set", file=sys.stderr)
        return 1
    loop = build_loop(load_spec(args.spec), key)
    code = loop.run()
    print(f"dcsim.live: exit {code} after {loop.sent} readings in {loop.posts} posts", file=sys.stderr, flush=True)
    return code


if __name__ == "__main__":
    sys.exit(main())
