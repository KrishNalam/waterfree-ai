"""Weather: bundled fixtures, Open-Meteo archive fetch, geocoding, local CSV cache.

CSV format (fixtures + cache): header ``time_utc,temperature_2m_c,shortwave_radiation_wm2``,
timestamps ISO ``YYYY-MM-DDTHH:MMZ``, hourly, UTC. Every failure raises :class:`WeatherError`
whose message is suitable for ``runs.error``.
"""

from __future__ import annotations

import contextlib
import csv
import itertools
import math
import os
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import httpx

from dccore.contracts import Location, Scenario

ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive"
GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search"
FIXTURE_DIR = Path(__file__).parent / "data" / "weather"
CSV_HEADER = ("time_utc", "temperature_2m_c", "shortwave_radiation_wm2")
_TIME_FMT = "%Y-%m-%dT%H:%MZ"
_HTTP_TIMEOUT_S = 30.0


class WeatherError(RuntimeError):
    """Weather could not be loaded (HTTP failure, empty/missing data, nulls, bad file)."""


@dataclass(frozen=True)
class WeatherSeries:
    times: tuple[datetime, ...]
    temp_c: tuple[float, ...]
    sw_wm2: tuple[float, ...]  # hourly, UTC

    def minutes(self) -> int:
        """Run horizon N = (len(times) - 1) x 60."""
        return (len(self.times) - 1) * 60

    def at_minute(self, m: int) -> tuple[float, float]:
        """(t_out_c, sw_wm2) for minute interval m in [0, N).

        Temperature: linear interpolation at the interval midpoint (m + 0.5 min). Shortwave:
        Open-Meteo reports the mean of the PRECEDING hour, so minute m uses hour index floor(m/60)+1.
        """
        if not 0 <= m < self.minutes():
            raise IndexError(f"minute {m} outside [0, {self.minutes()})")
        x = (m + 0.5) / 60.0
        i = math.floor(x)
        frac = x - i
        t = self.temp_c[i] + (self.temp_c[i + 1] - self.temp_c[i]) * frac
        return t, self.sw_wm2[m // 60 + 1]


# ---------------------------------------------------------------- CSV io


def _fmt_time(t: datetime) -> str:
    return t.strftime(_TIME_FMT)


def _parse_time(s: str) -> datetime:
    s = s.strip()
    if not s.endswith("Z"):
        s += "Z"
    return datetime.strptime(s, _TIME_FMT).replace(tzinfo=UTC)


def _build_series(
    times: list[datetime],
    temp: list[float | None],
    sw: list[float | None],
    what: str,
    expected_rows: int | None,
) -> WeatherSeries:
    if not times:
        raise WeatherError(f"{what}: no hourly weather data returned")
    if not (len(times) == len(temp) == len(sw)):
        raise WeatherError(f"{what}: inconsistent hourly array lengths")
    if expected_rows is not None and len(times) != expected_rows:
        raise WeatherError(f"{what}: expected {expected_rows} hourly rows, got {len(times)}")
    for i, (a, b) in enumerate(zip(temp, sw)):
        if a is None or b is None or not math.isfinite(a) or not math.isfinite(b):
            raise WeatherError(
                f"{what}: missing (null) weather value at {_fmt_time(times[i])} "
                "(data may not be available yet for recent dates)"
            )
    for prev, cur in itertools.pairwise(times):
        if cur - prev != timedelta(hours=1):
            raise WeatherError(f"{what}: hourly timestamps are not contiguous at {_fmt_time(cur)}")
    return WeatherSeries(tuple(times), tuple(float(a) for a in temp), tuple(float(b) for b in sw))


def _expected_rows(start: date, end: date) -> int:
    return ((end - start).days + 1) * 24


def read_csv(path: Path, expected_rows: int | None = None) -> WeatherSeries:
    what = f"weather file {path.name}"
    try:
        with open(path, newline="", encoding="utf-8") as f:
            reader = csv.reader(f)
            header = next(reader, None)
            if header is None or tuple(h.strip() for h in header) != CSV_HEADER:
                raise WeatherError(f"{what}: bad header {header!r}")
            times: list[datetime] = []
            temp: list[float | None] = []
            sw: list[float | None] = []
            for row in reader:
                if not row:
                    continue
                if len(row) != 3:
                    raise WeatherError(f"{what}: malformed row {row!r}")
                times.append(_parse_time(row[0]))
                temp.append(float(row[1]) if row[1].strip() != "" else None)
                sw.append(float(row[2]) if row[2].strip() != "" else None)
    except WeatherError:
        raise
    except (OSError, ValueError) as e:
        raise WeatherError(f"{what}: cannot read ({e})") from e
    return _build_series(times, temp, sw, what, expected_rows)


def write_csv(path: Path, series: WeatherSeries) -> None:
    """Atomic write (temp file + rename) so a crash never leaves a half-written cache entry."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + f".{os.getpid()}.tmp")
    with open(tmp, "w", newline="", encoding="utf-8") as f:
        f.write(",".join(CSV_HEADER) + "\n")
        f.writelines(
            f"{_fmt_time(t)},{a!r},{b!r}\n" for t, a, b in zip(series.times, series.temp_c, series.sw_wm2)
        )
    os.replace(tmp, path)


# ---------------------------------------------------------------- network


def _get_json(client: httpx.Client | None, url: str, params: dict, what: str) -> dict:
    own = client is None
    c = client if client is not None else httpx.Client(timeout=_HTTP_TIMEOUT_S)
    try:
        resp = c.get(url, params=params)
    except httpx.HTTPError as e:
        raise WeatherError(f"{what}: network error ({type(e).__name__}: {e})") from e
    finally:
        if own:
            c.close()
    if resp.status_code != 200:
        reason = ""
        with contextlib.suppress(Exception):  # body is only a hint for the message
            reason = str(resp.json().get("reason", ""))
        raise WeatherError(f"{what}: HTTP {resp.status_code}" + (f" ({reason})" if reason else ""))
    try:
        data = resp.json()
    except ValueError as e:
        raise WeatherError(f"{what}: response is not valid JSON") from e
    if not isinstance(data, dict):
        raise WeatherError(f"{what}: unexpected response shape")
    if data.get("error"):
        raise WeatherError(f"{what}: {data.get('reason', 'API error')}")
    return data


def geocode(name: str, client: httpx.Client | None = None) -> Location:
    name = name.strip()
    if not name:
        raise WeatherError("geocoding: empty location name")
    data = _get_json(
        client,
        GEOCODE_URL,
        {"name": name, "count": 1, "language": "en", "format": "json"},
        f"geocoding '{name}'",
    )
    results = data.get("results") or []
    if not results:
        raise WeatherError(f"geocoding: location '{name}' not found")
    r = results[0]
    try:
        return Location(name=str(r.get("name") or name), lat=float(r["latitude"]), lon=float(r["longitude"]))
    except (KeyError, TypeError, ValueError) as e:
        raise WeatherError(f"geocoding '{name}': malformed result") from e


def fetch_open_meteo(
    loc: Location, start: date, end: date, client: httpx.Client | None = None
) -> WeatherSeries:
    if end < start:
        raise WeatherError(f"weather: end date {end} is before start date {start}")
    what = f"weather fetch for {loc.name} ({loc.lat:.4f},{loc.lon:.4f}) {start}..{end}"
    data = _get_json(
        client,
        ARCHIVE_URL,
        {
            "latitude": loc.lat,
            "longitude": loc.lon,
            "start_date": start.isoformat(),
            "end_date": end.isoformat(),
            "hourly": "temperature_2m,shortwave_radiation",
            "timezone": "UTC",
        },
        what,
    )
    hourly = data.get("hourly")
    if not isinstance(hourly, dict) or not all(
        k in hourly for k in ("time", "temperature_2m", "shortwave_radiation")
    ):
        raise WeatherError(f"{what}: response has no hourly data")
    try:
        times = [_parse_time(t) for t in hourly["time"]]
    except (ValueError, TypeError) as e:
        raise WeatherError(f"{what}: bad timestamp in response") from e
    return _build_series(
        times,
        list(hourly["temperature_2m"]),
        list(hourly["shortwave_radiation"]),
        what,
        _expected_rows(start, end),
    )


# ---------------------------------------------------------------- loading


def default_cache_dir() -> Path:
    env = os.environ.get("DC_WEATHER_CACHE")
    return Path(env) if env else Path.home() / ".cache" / "datacentre" / "weather"


def cache_path(loc: Location, start: date, end: date, cache_dir: Path | None = None) -> Path:
    d = cache_dir if cache_dir is not None else default_cache_dir()
    return d / f"{loc.lat:.4f}_{loc.lon:.4f}_{start.isoformat()}_{end.isoformat()}.csv"


def load_weather(
    sc: Scenario, cache_dir: Path | None = None, client: httpx.Client | None = None
) -> WeatherSeries:
    """Fixture if ``sc.weather_fixture``; else the cache file, fetching (once) when absent (AC21)."""
    rows = _expected_rows(sc.start_date, sc.end_date)
    if sc.weather_fixture:
        return read_csv(FIXTURE_DIR / sc.weather_fixture, rows)
    path = cache_path(sc.location, sc.start_date, sc.end_date, cache_dir)
    if path.exists():
        try:
            return read_csv(path, rows)
        except WeatherError:
            pass  # corrupt/partial cache entry: refetch and overwrite
    series = fetch_open_meteo(sc.location, sc.start_date, sc.end_date, client)
    write_csv(path, series)
    return series
