"""`dc batch` / `dc compare`: deterministic batch runs printing the summary JSON (controllers none/rule/mpc)."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from dcapp.batch import run_batch, run_compare
from dccore.contracts import Scenario


def _emit(result: dict, out: str | None) -> None:
    text = json.dumps(result, indent=2)
    if out:
        Path(out).write_text(text + "\n", encoding="utf-8")
    print(text)


def _controllers(text: str) -> tuple[str, ...]:
    names = [x.strip() for x in text.split(",") if x.strip()]
    bad = [x for x in names if x not in ("none", "rule", "mpc")]
    if bad or not names:
        raise argparse.ArgumentTypeError(f"--controllers must be a comma list from none,rule,mpc (got '{text}')")
    return tuple(dict.fromkeys(names))


def _batch(args: argparse.Namespace) -> int:
    scenario = Scenario.load(args.scenario)
    _emit(run_batch(scenario, args.controller, args.seed), args.out)
    return 0


def _compare(args: argparse.Namespace) -> int:
    scenario = Scenario.load(args.scenario)
    _emit(run_compare(scenario, args.seed, controllers=args.controllers), args.out)
    return 0


def register(subparsers: argparse._SubParsersAction) -> None:
    p = subparsers.add_parser("batch", help="run one deterministic batch simulation, print summary JSON")
    p.add_argument("--scenario", required=True, help="scenario key or path to a scenario JSON")
    p.add_argument("--controller", required=True, choices=["none", "rule", "mpc"])
    p.add_argument("--seed", type=int, required=True)
    p.add_argument("--out", help="also write the summary JSON to this file")
    p.set_defaults(func=_batch)

    p = subparsers.add_parser("compare", help="run none/rule/mpc on the same scenario and seed")
    p.add_argument(
        "--controllers",
        type=_controllers,
        default=("none", "rule", "mpc"),
        help="comma list from none,rule,mpc (default all three; none is always included)",
    )
    p.add_argument("--scenario", required=True, help="scenario key or path to a scenario JSON")
    p.add_argument("--seed", type=int, required=True)
    p.add_argument("--out", help="also write the JSON to this file")
    p.set_defaults(func=_compare)
