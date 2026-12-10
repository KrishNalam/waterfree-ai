"""Live runner (ARCH: dcapp): launches ``requested`` runs and supervises ``dcsim.live`` + ``dcctl.live``.

``Runner.start(run_id)``: load run/site (incl. the six M2 sizing columns)/scenario from the DB, resolve the weather
(fixture, or fetch + cache for custom locations: on failure the run becomes ``failed`` with ``error`` and NOTHING is
spawned), look up the site's device key (``DC_DEVICE_KEY_<SLUG_UPPER>`` from the environment or ``scripts/dev.env``;
never logged or passed in argv), claim the run (``requested`` -> ``running``, ``started_at``, ``sim_start`` = weather
start, ``horizon_min``, ``constants``, ``site_config``) and then, as the simulated "weather service", write the observed
weather (``weather_hourly``, idempotent), the run's forecasts (``weather_forecasts``) and the shadow ``none`` baseline
(``run_baselines``; its failure is logged and does not fail the run) before spawning the two processes. ``Runner.poll(handle)`` finishes the run when the simulator exits:
0 -> ``finished`` (unless already ``stopped``), otherwise ``failed``. ``finished_at`` is always set.

Only ``dcapp`` may import both ``dcsim`` and ``dcctl``; here we only start them as separate processes and talk to
them through the database.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import time
import uuid
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path

import httpx
import psycopg
from psycopg.types.json import Jsonb

from dcapp.batch import BatchRun, run_batch_detailed
from dccore import constants as C
from dccore.contracts import Scenario, SiteConfig
from dcsim.forecast import forecasts_for_run
from dcsim.weather import WeatherError, WeatherSeries, load_weather

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_ENV_FILE = REPO_ROOT / "scripts" / "dev.env"
DEFAULT_DATABASE_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres"
DEFAULT_INGEST_URL = "http://127.0.0.1:54321/functions/v1/ingest"
STATUS_CHECK_S = 2.0  # how often a running run's status is re-read (dashboard Stop button)
STOP_GRACE_S = 8.0  # after the run left 'running': let the processes exit by themselves, then terminate
CTL_EXIT_GRACE_S = 10.0  # after the simulator exited: the controller notices status != running within ~100 ms
BASELINE_STEP_MIN = 5  # run_baselines sampling step (sim-minutes)


class RunnerError(RuntimeError):
    pass


def parse_env_file(path: Path) -> dict[str, str]:
    """Minimal ``KEY=VALUE`` parser (comments and blank lines skipped, optional quotes stripped)."""
    out: dict[str, str] = {}
    if not path.is_file():
        return out
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, _, v = line.partition("=")
        v = v.strip()
        if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
            v = v[1:-1]
        out[k.strip()] = v
    return out


def device_key_name(slug: str) -> str:
    return "DC_DEVICE_KEY_" + "".join(c if c.isalnum() else "_" for c in slug).upper()


def find_device_key(slug: str, environ: Mapping[str, str], env_file: Path) -> str | None:
    name = device_key_name(slug)
    return environ.get(name) or parse_env_file(env_file).get(name) or None


def child_envs(environ: Mapping[str, str], database_url: str, key: str) -> tuple[dict[str, str], dict[str, str]]:
    """(simulator env, controller env). Every ``DC_DEVICE_KEY*`` is stripped; only the simulator gets back the one
    ``DC_DEVICE_KEY`` it needs (its own site's), the controller gets none."""
    ctl = {k: v for k, v in environ.items() if not k.startswith("DC_DEVICE_KEY")}
    ctl["DATABASE_URL"] = database_url
    return {**ctl, "DC_DEVICE_KEY": key}, ctl


def build_spec(
    run_id: str,
    scenario: Scenario,
    seed: int,
    site: SiteConfig,
    speed: float,
    ingest_url: str,
    controller: str,
    max_minutes: int | None = None,
) -> dict:
    """run_spec.json for ``dcsim.live`` (ARCH) plus ``controller`` and the optional ``max_minutes`` truncation."""
    return {
        "run_id": run_id,
        "scenario": scenario.to_dict(),
        "seed": seed,
        "site": site.to_dict(),
        "speed": speed,
        "ingest_url": ingest_url,
        "controller": controller,
        "max_minutes": max_minutes,
    }


def baseline_series(run: BatchRun, step_min: int = BASELINE_STEP_MIN) -> dict:
    """Cumulative ``none``-controller meters every ``step_min`` sim-minutes for ``run_baselines`` (pure).

    Element ``i`` is the value after ``i * step_min`` minutes, so element 0 is 0 and the length is
    ``minutes // step_min + 1``; with a whole number of steps the last element equals the batch summary's totals
    (a trailing partial step is dropped). ``aux`` = gh pump + dry-cooler fans + tower fans.
    """
    if step_min < 1:
        raise ValueError("step_min must be >= 1")
    rs = run.readings
    idx = range(step_min - 1, len(rs), step_min)  # readings[m-1] holds the meters after m minutes
    return {
        "step_min": step_min,
        "it_kwh_cum": [0.0] + [rs[i].it_kwh_cum for i in idx],
        "gas_kwh_cum": [0.0] + [rs[i].gas_kwh_cum for i in idx],
        "aux_kwh_cum": [0.0] + [rs[i].gh_pump_kwh_cum + rs[i].dry_fan_kwh_cum + rs[i].tower_fan_kwh_cum for i in idx],
        "water_l_cum": [0.0] + [rs[i].water_l_cum for i in idx],
    }


def _tail(path: Path, n: int = 400) -> str:
    try:
        text = path.read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return ""
    return text[-n:]


@dataclass
class RunHandle:
    run_id: str
    controller: str
    sim: subprocess.Popen
    ctl: subprocess.Popen
    workdir: Path
    finalized: bool = False
    last_status_check: float = 0.0
    left_running_since: float | None = None
    reap_deadline: float | None = None
    logs: dict[str, Path] = field(default_factory=dict)


class Runner:
    def __init__(
        self,
        conn: psycopg.Connection,
        *,
        environ: Mapping[str, str] | None = None,
        env_file: Path | None = None,
        http_client: httpx.Client | None = None,
        weather_cache_dir: Path | None = None,
        spawn: Callable[..., subprocess.Popen] = subprocess.Popen,
        python: str = sys.executable,
        clock: Callable[[], float] = time.monotonic,
        log: Callable[[str], None] | None = None,
    ) -> None:
        self.conn = conn
        self.environ = dict(os.environ if environ is None else environ)
        self.env_file = env_file if env_file is not None else DEFAULT_ENV_FILE
        self.http_client = http_client
        self.weather_cache_dir = weather_cache_dir
        self.spawn = spawn
        self.python = python
        self.clock = clock
        self.log = log or (lambda msg: print(f"runner: {msg}", file=sys.stderr, flush=True))
        base = self.environ.get("SUPABASE_URL") or self.env_file_value("SUPABASE_URL")
        self.ingest_url = f"{base.rstrip('/')}/functions/v1/ingest" if base else DEFAULT_INGEST_URL
        self.database_url = (
            self.environ.get("DATABASE_URL") or self.env_file_value("DATABASE_URL") or DEFAULT_DATABASE_URL
        )

    def env_file_value(self, name: str) -> str | None:
        return parse_env_file(self.env_file).get(name)

    # -- DB helpers --------------------------------------------------------------------------------------
    def _fail_requested(self, run_id: str, msg: str) -> None:
        self.conn.execute(
            "update public.runs set status = 'failed', error = %s, finished_at = now() "
            "where id = %s and status = 'requested'",
            (msg[:1000], run_id),
        )
        self.log(f"run {run_id} failed before launch: {msg}")

    def _finish(self, run_id: str, status: str, error: str | None = None) -> None:
        """Move a still-'running' run to ``status`` (a 'stopped' run stays stopped); always stamp finished_at."""
        self.conn.execute(
            "update public.runs set status = case when status = 'running' then %s else status end, "
            "error = case when status = 'running' then %s else error end, "
            "finished_at = coalesce(finished_at, now()) where id = %s",
            (status, error[:1000] if error else None, run_id),
        )

    def _resolve_weather(self, scenario: Scenario) -> WeatherSeries:
        """Fixture or cached weather; custom-location scenarios (no fixture) are fetched and cached here (Gate 2)."""
        try:
            return load_weather(scenario, self.weather_cache_dir, self.http_client)
        except WeatherError:
            raise
        except (httpx.HTTPError, OSError, ValueError) as e:  # defensive: anything else is still a failed weather load
            raise WeatherError(f"weather load failed: {type(e).__name__}: {e}") from e

    # -- the simulated "weather service": observed weather, forecasts, shadow baseline -------------------
    def _write_weather(self, scenario_key: str, run_id: str, site_id: str, weather: WeatherSeries, seed: int) -> None:
        """Upsert the observed hourly weather (idempotent) and insert the run's forecasts; both or neither forecast."""
        observed = [
            (scenario_key, t, float(temp), float(sw))
            for t, temp, sw in zip(weather.times, weather.temp_c, weather.sw_wm2, strict=True)
        ]
        forecasts = [
            (run_id, site_id, fc.issued_at, row["valid_time"], row["lead_h"], row["temp_c"], row["sw_wm2"])
            for fc in forecasts_for_run(weather, seed)
            for row in fc.to_rows()
        ]
        with self.conn.cursor() as cur:
            cur.executemany(
                "insert into public.weather_hourly (scenario_key, time, temp_c, sw_wm2) values (%s, %s, %s, %s) "
                "on conflict do nothing",
                observed,
            )
            cur.executemany(
                "insert into public.weather_forecasts (run_id, site_id, issued_at, valid_time, lead_h, temp_c, sw_wm2) "
                "values (%s, %s, %s, %s, %s, %s, %s)",
                forecasts,
            )

    def _write_baseline(
        self,
        run_id: str,
        site_id: str,
        scenario: Scenario,
        seed: int,
        site: SiteConfig,
        weather: WeatherSeries,
        max_minutes: int | None,
    ) -> None:
        """Shadow ``none`` run (same weather, seed, start settings) -> ``run_baselines``. Failure: log, no row."""
        try:
            series = baseline_series(
                run_batch_detailed(scenario, "none", seed, site, weather, max_minutes=max_minutes), BASELINE_STEP_MIN
            )
            self.conn.execute(
                "insert into public.run_baselines (run_id, site_id, step_min, it_kwh_cum, gas_kwh_cum, aux_kwh_cum, "
                "water_l_cum) values (%s, %s, %s, %s, %s, %s, %s) on conflict (run_id) do nothing",
                (
                    run_id, site_id, series["step_min"], series["it_kwh_cum"], series["gas_kwh_cum"],
                    series["aux_kwh_cum"], series["water_l_cum"],
                ),
            )  # fmt: skip
        except Exception as e:  # noqa: BLE001 - the run goes on without a baseline ("—" in the console)
            self.log(f"run {run_id}: baseline not stored: {type(e).__name__}: {e}")

    # -- launch ------------------------------------------------------------------------------------------
    def start(self, run_id: str, max_minutes: int | None = None) -> RunHandle | None:
        row = self.conn.execute(
            "select r.status, r.controller, r.seed, r.speed, r.scenario_key, sc.definition, r.site_id::text, "
            "s.slug, s.name, s.lat, s.lon, s.heating_setpoint_c, s.band_low_c, s.band_high_c, "
            "s.vent_setpoint_c, s.gh_floor_m2, s.it_capacity_kw, s.gh_loop_capacity_kw, s.dry_max_kw, "
            "s.boiler_capacity_kw, s.tank_capacity_kwh, s.tank_max_kw "
            "from public.runs r join public.sites s on s.id = r.site_id "
            "left join public.scenarios sc on sc.key = r.scenario_key where r.id = %s",
            (run_id,),
        ).fetchone()
        if row is None:
            self.log(f"run {run_id} not found")
            return None
        status, controller, seed, speed, scenario_key, definition, site_id, *site_cols = row
        if status != "requested":
            return None
        if definition is None:
            self._fail_requested(run_id, f"unknown scenario '{scenario_key}'")
            return None
        names = ["slug", "name", "lat", "lon", "heating_setpoint_c", "band_low_c", "band_high_c", "vent_setpoint_c",
                "gh_floor_m2", "it_capacity_kw", "gh_loop_capacity_kw", "dry_max_kw", "boiler_capacity_kw",
                "tank_capacity_kwh", "tank_max_kw"]  # fmt: skip
        site = SiteConfig.from_dict(dict(zip(names, site_cols, strict=True)))
        try:
            scenario = Scenario.from_dict(definition)
        except (KeyError, ValueError, TypeError) as e:
            self._fail_requested(run_id, f"bad scenario definition: {e}")
            return None
        try:
            weather = self._resolve_weather(scenario)
        except WeatherError as e:
            self._fail_requested(run_id, str(e))
            return None
        key = find_device_key(site.slug, self.environ, self.env_file)
        if key is None:
            self._fail_requested(run_id, f"no device key for site '{site.slug}' ({device_key_name(site.slug)})")
            return None

        horizon_min = weather.minutes() if max_minutes is None else min(weather.minutes(), max_minutes)
        constants = C.as_dict()
        if scenario.grid_co2_kg_per_kwh is not None:  # run_summary v2 reads the grid factor from runs.constants
            constants["GRID_CO2_KG_PER_KWH"] = scenario.grid_co2_kg_per_kwh
        claimed = self.conn.execute(
            "update public.runs set status = 'running', started_at = now(), sim_start = %s, horizon_min = %s, "
            "constants = %s, site_config = %s where id = %s and status = 'requested' returning id",
            (weather.times[0], horizon_min, Jsonb(constants), Jsonb(site.to_dict()), run_id),
        ).fetchone()
        if claimed is None:  # stopped or taken by another runner meanwhile
            return None

        try:
            self._write_weather(scenario_key, run_id, site_id, weather, int(seed))
        except Exception as e:  # noqa: BLE001 - any DB/forecast failure: the run fails, nothing is spawned
            self._finish(run_id, "failed", f"could not write weather/forecasts: {type(e).__name__}: {e}")
            self.log(f"run {run_id} failed before launch: weather/forecast write: {type(e).__name__}: {e}")
            return None
        self._write_baseline(run_id, site_id, scenario, int(seed), site, weather, max_minutes)

        spec = build_spec(run_id, scenario, int(seed), site, float(speed), self.ingest_url, controller, max_minutes)
        workdir = Path(tempfile.mkdtemp(prefix=f"dc-run-{run_id[:8]}-"))
        spec_path = workdir / "run_spec.json"
        spec_path.write_text(json.dumps(spec), encoding="utf-8")
        logs = {"sim": workdir / "sim.log", "ctl": workdir / "ctl.log"}
        sim_env, ctl_env = child_envs(self.environ, self.database_url, key)
        spawned: list[subprocess.Popen] = []
        try:
            with logs["sim"].open("w") as sim_log, logs["ctl"].open("w") as ctl_log:
                sim = self.spawn(
                    [self.python, "-m", "dcsim.live", "--spec", str(spec_path)],
                    env=sim_env,
                    stdout=sim_log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                )  # fmt: skip
                spawned.append(sim)
                ctl = self.spawn(
                    [self.python, "-m", "dcctl.live", "--run-id", run_id, "--controller", controller,
                     "--speed", str(float(speed))],
                    env=ctl_env,
                    stdout=ctl_log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                )  # fmt: skip
                spawned.append(ctl)
        except BaseException as e:  # OSError on the 2nd spawn, or Ctrl-C/SIGTERM mid-start: never leak the 1st child
            self._terminate(*spawned)
            if isinstance(e, OSError):
                self._finish(run_id, "failed", f"could not start processes: {e}")
                return None
            raise
        self.log(f"run {run_id} ({controller}) launched")
        return RunHandle(run_id, controller, sim, ctl, workdir, logs=logs, last_status_check=self.clock())

    # -- supervision -------------------------------------------------------------------------------------
    def _terminate(self, *procs: subprocess.Popen) -> None:
        for p in procs:
            if p.poll() is None:
                p.terminate()
        deadline = self.clock() + 5.0
        for p in procs:
            while p.poll() is None and self.clock() < deadline:
                time.sleep(0.05)
            if p.poll() is None:
                p.kill()
                p.wait()

    def _cleanup(self, h: RunHandle) -> None:
        for p in (h.sim, h.ctl):
            for f in (p.stdout, p.stdin):
                if f is not None:
                    f.close()
        for f in h.workdir.glob("*"):
            f.unlink(missing_ok=True)
        h.workdir.rmdir()

    def poll(self, h: RunHandle) -> bool:
        """Advance supervision of one run; True once the run is finalised and both processes are gone."""
        now = self.clock()
        sim_rc, ctl_rc = h.sim.poll(), h.ctl.poll()
        if not h.finalized:
            if sim_rc is not None:
                if sim_rc == 0:
                    self._finish(h.run_id, "finished")
                else:
                    self._finish(h.run_id, "failed", f"simulator exited with code {sim_rc}: {_tail(h.logs['sim'])}")
                h.finalized = True
                h.reap_deadline = now + CTL_EXIT_GRACE_S
            elif ctl_rc is not None and ctl_rc != 0:
                self._finish(h.run_id, "failed", f"controller exited with code {ctl_rc}: {_tail(h.logs['ctl'])}")
                self._terminate(h.sim)
                h.finalized = True
                h.reap_deadline = now
            elif now - h.last_status_check >= STATUS_CHECK_S:
                h.last_status_check = now
                row = self.conn.execute("select status from public.runs where id = %s", (h.run_id,)).fetchone()
                if row is None or row[0] != "running":
                    h.left_running_since = h.left_running_since or now
                    if now - h.left_running_since > STOP_GRACE_S:  # stopped from the dashboard: the sim should 409
                        self._terminate(h.sim, h.ctl)
                        self._finish(h.run_id, "stopped")
                        h.finalized = True
                        h.reap_deadline = now
        if h.finalized:
            if h.sim.poll() is None or (h.ctl.poll() is None and now < (h.reap_deadline or now)):
                return False
            self._terminate(h.sim, h.ctl)
            self._cleanup(h)
            self.log(f"run {h.run_id} ({h.controller}) done")
            return True
        return False

    def stop_all(self, handles: list[RunHandle]) -> None:
        """Ctrl-C path: kill the children FIRST, then mark the runs stopped (a DB error must not skip the kill)."""
        for h in handles:
            try:
                self._terminate(h.sim, h.ctl)
            finally:
                try:
                    self.conn.execute(
                        "update public.runs set status = 'stopped', finished_at = now() "
                        "where id = %s and status in ('requested', 'running')",
                        (h.run_id,),
                    )
                except Exception as e:  # noqa: BLE001 - best effort; the children are already dead
                    self.log(f"could not mark run {h.run_id} stopped: {type(e).__name__}: {e}")
                self._cleanup(h)

    # -- daemon ------------------------------------------------------------------------------------------
    def requested_run_ids(self) -> list[str]:
        rows = self.conn.execute(
            "select id::text from public.runs where status = 'requested' order by created_at"
        ).fetchall()
        return [r[0] for r in rows]

    def run_forever(self, poll_s: float = 1.0, should_stop: Callable[[], bool] = lambda: False) -> None:
        handles: dict[str, RunHandle] = {}
        try:
            while not should_stop():
                for rid in self.requested_run_ids():
                    if rid not in handles:
                        h = self.start(rid)
                        if h is not None:
                            handles[rid] = h
                t_end = self.clock() + poll_s
                while self.clock() < t_end and not should_stop():
                    for rid, h in list(handles.items()):
                        if self.poll(h):
                            del handles[rid]
                    time.sleep(0.1)
        finally:
            self.stop_all(list(handles.values()))


def new_compare_group() -> str:
    return str(uuid.uuid4())
