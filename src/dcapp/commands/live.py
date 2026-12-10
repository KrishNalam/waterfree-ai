"""`dc live` / `dc runner`: live mode on the local Supabase stack.

``dc live --site <slug> --scenario <key> --controller none|rule|mpc|both|all --seed <int> [--speed S] [--max-minutes N]``
requests the run(s) (``both`` = none+rule, ``all`` = none+rule+mpc; two or more share one compare_group) and launches
them in the foreground (default speed 12 sim-min/s for three runs, 24 otherwise), printing one
``run_id=<uuid> controller=<c>`` line per run. ``--max-minutes N`` truncates the simulated horizon to the first N
sim-minutes (used by the smoke/e2e tests; the run still ends ``finished``). ``dc runner`` is the daemon that
launches runs requested from the dashboard (polls ``runs where status='requested'`` every second).
"""

from __future__ import annotations

import argparse
import os
import signal
import sys
import time
import uuid

import psycopg

from dcapp.runner import DEFAULT_DATABASE_URL, RunHandle, Runner

CONTROLLER_SETS: dict[str, list[str]] = {
    "none": ["none"],
    "rule": ["rule"],
    "mpc": ["mpc"],
    "both": ["none", "rule"],
    "all": ["none", "rule", "mpc"],
}
VALID_CONTROLLERS = ("none", "rule", "mpc")


def default_speed(n_runs: int) -> float:
    """ARCH risk: three live runs at once are paced at 12 (MPC solves must fit the control step)."""
    return 12.0 if n_runs >= 3 else 24.0


def _connect() -> psycopg.Connection:
    return psycopg.connect(os.environ.get("DATABASE_URL", DEFAULT_DATABASE_URL), autocommit=True)


def request_runs(
    conn: psycopg.Connection,
    site_slug: str,
    scenario_key: str,
    controllers: list[str],
    seed: int,
    speed: float,
) -> list[tuple[str, str]]:
    """Insert one ``requested`` run per controller, with ``request_run`` semantics: 1-3 distinct controllers from
    {none, rule, mpc}; two or more share one new compare_group. Returns [(run_id, controller)]."""
    if not 1 <= len(controllers) <= 3:
        raise SystemExit("dc live: 1-3 controllers per request")
    if len(set(controllers)) != len(controllers) or any(c not in VALID_CONTROLLERS for c in controllers):
        raise SystemExit(f"dc live: controllers must be distinct values from {{none, rule, mpc}}, got {controllers}")
    site = conn.execute("select id from public.sites where slug = %s", (site_slug,)).fetchone()
    if site is None:
        raise SystemExit(f"dc live: unknown site '{site_slug}'")
    if conn.execute("select 1 from public.scenarios where key = %s", (scenario_key,)).fetchone() is None:
        raise SystemExit(f"dc live: unknown scenario '{scenario_key}' (not in the scenarios table)")
    group = str(uuid.uuid4()) if len(controllers) > 1 else None
    out: list[tuple[str, str]] = []
    for c in controllers:
        row = conn.execute(
            "insert into public.runs (site_id, scenario_key, controller, seed, speed, compare_group) "
            "values (%s, %s, %s, %s, %s, %s) returning id::text",
            (site[0], scenario_key, c, seed, speed, group),
        ).fetchone()
        assert row is not None
        out.append((row[0], c))
    return out


def _raise_interrupt(signum: int, frame: object) -> None:
    raise KeyboardInterrupt


def _live(args: argparse.Namespace) -> int:
    signal.signal(signal.SIGTERM, _raise_interrupt)  # same clean-up path as Ctrl-C: stop the runs, kill children
    controllers = CONTROLLER_SETS[args.controller]
    speed = args.speed if args.speed is not None else default_speed(len(controllers))
    if speed <= 0:
        raise SystemExit("dc live: --speed must be > 0")
    if args.max_minutes is not None and args.max_minutes < 1:
        raise SystemExit("dc live: --max-minutes must be >= 1")
    with _connect() as conn:
        runs = request_runs(conn, args.site, args.scenario, controllers, args.seed, speed)
        for run_id, c in runs:
            print(f"run_id={run_id} controller={c}", flush=True)
        runner = Runner(conn)
        handles: list[RunHandle] = []
        try:  # installed BEFORE start(): a SIGTERM/Ctrl-C while spawning must not leak children
            for run_id, _ in runs:
                h = runner.start(run_id, args.max_minutes)
                if h is not None:
                    handles.append(h)
            pending = list(handles)
            while pending:
                pending = [h for h in pending if not runner.poll(h)]
                time.sleep(0.1)
        except KeyboardInterrupt:
            runner.stop_all(handles)
            conn.execute(  # runs interrupted before they were even claimed stay 'requested' otherwise
                "update public.runs set status = 'stopped', finished_at = now() "
                "where id = any(%s) and status = 'requested'",
                ([r[0] for r in runs],),
            )
            return 130
        rows = conn.execute(
            "select id::text, controller, status, coalesce(error, '') from public.runs where id = any(%s)",
            ([r[0] for r in runs],),
        ).fetchall()
    ok = True
    for run_id, c, status, err in rows:
        print(f"run_id={run_id} controller={c} status={status}" + (f" error={err}" if err else ""), flush=True)
        ok &= status == "finished"
    return 0 if ok else 1


def _runner(args: argparse.Namespace) -> int:
    stop = False

    def _on_signal(signum: int, frame: object) -> None:
        nonlocal stop
        stop = True

    signal.signal(signal.SIGTERM, _on_signal)
    signal.signal(signal.SIGINT, _on_signal)
    with _connect() as conn:
        print("runner: polling for requested runs (Ctrl-C to stop)", file=sys.stderr, flush=True)
        Runner(conn).run_forever(poll_s=1.0, should_stop=lambda: stop)
    return 0


def register(subparsers: argparse._SubParsersAction) -> None:
    p = subparsers.add_parser("live", help="request live run(s) on the local stack and run them in the foreground")
    p.add_argument("--site", required=True, help="site slug, e.g. demo-a")
    p.add_argument("--scenario", required=True, help="scenario key from the scenarios table")
    p.add_argument("--controller", required=True, choices=list(CONTROLLER_SETS),
                   help="both = none+rule; all = none+rule+mpc (one compare group)")
    p.add_argument("--seed", type=int, required=True)
    p.add_argument(
        "--speed", type=float, default=None,
        help="sim-minutes per wall-second (default 24; 12 when three runs are launched)",
    )  # fmt: skip
    p.add_argument(
        "--max-minutes", type=int, default=None, metavar="N",
        help="truncate the simulated horizon to the first N sim-minutes (smoke/e2e tests)",
    )  # fmt: skip
    p.set_defaults(func=_live)

    p = subparsers.add_parser("runner", help="daemon: launch runs requested (e.g. from the dashboard)")
    p.set_defaults(func=_runner)
