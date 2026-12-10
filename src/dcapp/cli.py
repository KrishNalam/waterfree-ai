"""`dc` console script. Subcommands are registered by dcapp.commands.{weather,batch,live}."""

from __future__ import annotations

import argparse
import sys
from collections.abc import Sequence

from dcapp.commands import batch, live, weather


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="dc", description="datacentre waste-heat simulator")
    sub = parser.add_subparsers(dest="command", required=True)
    for module in (weather, batch, live):
        module.register(sub)
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    return args.func(args) or 0


if __name__ == "__main__":
    sys.exit(main())
