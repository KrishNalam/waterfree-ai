"""`dc weather` — fetch (or reuse) the cached Open-Meteo weather for a location and date range."""

from __future__ import annotations

import argparse
import sys
from datetime import date

from dccore.contracts import Location
from dcsim import weather as wx


def _run(args: argparse.Namespace) -> int:
    try:
        if args.location:
            loc = wx.geocode(args.location)
        elif args.lat is not None and args.lon is not None:
            loc = Location(name=f"{args.lat:.4f},{args.lon:.4f}", lat=args.lat, lon=args.lon)
        else:
            print("dc weather: give --location or both --lat and --lon", file=sys.stderr)
            return 2
        start, end = date.fromisoformat(args.start), date.fromisoformat(args.end)
        path = wx.cache_path(loc, start, end)
        if not path.exists():
            wx.write_csv(path, wx.fetch_open_meteo(loc, start, end))
        else:
            wx.read_csv(path)  # validate the cached file
    except (wx.WeatherError, ValueError) as e:
        print(f"dc weather: {e}", file=sys.stderr)
        return 1
    print(path)
    return 0


def register(subparsers: argparse._SubParsersAction) -> None:
    p = subparsers.add_parser("weather", help="fetch and cache weather, print the cache path")
    p.add_argument("--location", help="place name (Open-Meteo geocoding)")
    p.add_argument("--lat", type=float)
    p.add_argument("--lon", type=float)
    p.add_argument("--start", required=True, help="YYYY-MM-DD")
    p.add_argument("--end", required=True, help="YYYY-MM-DD")
    p.set_defaults(func=_run)
