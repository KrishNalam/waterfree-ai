"""Seeded, lead-time-degraded weather forecasts derived from an observed ``WeatherSeries``.

Pure functions, no I/O, stdlib ``random`` only (bit-stable). Error at lead h >= 1::

    temp = temp_true(h) + sd_T(h) * z_h
    sw   = max(0, sw_true(h) * (1 + sd_sw(h) * z'_h))

``sd(h)`` is linear from the 1 h constant to the 24 h constant; ``z`` and ``z'`` are unit-variance
AR(1) series over lead h with coefficient ``FORECAST_ERR_AR``, drawn from
``random.Random(seed * 1_000_003 + issue_index)`` (temperature series first, then shortwave).
Lead 0 is the observed value at issue time. ``*_true(h)`` is the observation at index
``issue_index + h``; past the end of the series it is persistence of the last observed hour.
"""

from __future__ import annotations

import math
import random
from datetime import UTC, datetime, timedelta

from dccore.constants import (
    FORECAST_ERR_AR,
    FORECAST_HORIZON_H,
    FORECAST_SW_REL_SD_1H,
    FORECAST_SW_REL_SD_24H,
    FORECAST_T_SD_K_1H,
    FORECAST_T_SD_K_24H,
)
from dccore.contracts import WeatherForecast
from dcsim.weather import WeatherSeries

__all__ = ["forecasts_for_run", "make_forecast"]

_H_LO = 1
_H_HI = 24


def _sd(h: int, sd_1h: float, sd_24h: float) -> float:
    """Linear in lead h from ``sd_1h`` at 1 h to ``sd_24h`` at 24 h."""
    return sd_1h + (sd_24h - sd_1h) * (h - _H_LO) / (_H_HI - _H_LO)


def _ar1(rng: random.Random, n: int) -> list[float]:
    """n unit-variance AR(1) draws: z_1 ~ N(0,1), z_k = rho z_{k-1} + sqrt(1-rho^2) N(0,1)."""
    rho = FORECAST_ERR_AR
    innov = math.sqrt(1.0 - rho * rho)
    out: list[float] = []
    z = 0.0
    for k in range(n):
        z = rng.gauss(0.0, 1.0) if k == 0 else rho * z + innov * rng.gauss(0.0, 1.0)
        out.append(z)
    return out


def _forecast_at_index(weather: WeatherSeries, idx: int, seed: int) -> WeatherForecast:
    last = len(weather.times) - 1
    issued_at = weather.times[idx]
    rng = random.Random(seed * 1_000_003 + idx)
    z_t = _ar1(rng, FORECAST_HORIZON_H)  # leads 1..H
    z_s = _ar1(rng, FORECAST_HORIZON_H)

    times = [issued_at]
    temp = [weather.temp_c[idx]]
    sw = [weather.sw_wm2[idx]]
    for h in range(1, FORECAST_HORIZON_H + 1):
        j = min(idx + h, last)  # persistence of the last observed hour past the end
        times.append(issued_at + timedelta(hours=h))
        temp.append(weather.temp_c[j] + _sd(h, FORECAST_T_SD_K_1H, FORECAST_T_SD_K_24H) * z_t[h - 1])
        rel = _sd(h, FORECAST_SW_REL_SD_1H, FORECAST_SW_REL_SD_24H) * z_s[h - 1]
        sw.append(max(0.0, weather.sw_wm2[j] * (1.0 + rel)))
    return WeatherForecast(issued_at=issued_at, times=tuple(times), temp_c=tuple(temp), sw_wm2=tuple(sw))


def make_forecast(weather: WeatherSeries, issued_at: datetime, seed: int) -> WeatherForecast:
    """Forecast issued at ``issued_at`` (a whole UTC hour present in ``weather.times``)."""
    if (
        issued_at.tzinfo is None
        or issued_at.utcoffset() != timedelta(0)
        or issued_at.minute
        or issued_at.second
        or issued_at.microsecond
    ):
        raise ValueError(f"issued_at must be a whole UTC hour, got {issued_at!r}")
    issued_utc = issued_at.astimezone(UTC)
    try:
        idx = weather.times.index(issued_utc)
    except ValueError:
        raise ValueError(f"issued_at {issued_utc.isoformat()} is not in weather.times") from None
    return _forecast_at_index(weather, idx, seed)


def forecasts_for_run(weather: WeatherSeries, seed: int) -> list[WeatherForecast]:
    """One forecast per whole hour of the series (issue i has ``issued_at = weather.times[i]``)."""
    return [_forecast_at_index(weather, i, seed) for i in range(len(weather.times))]
