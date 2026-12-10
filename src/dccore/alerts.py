"""Alert rules (ARCH: dccore.alerts). Same semantics as the SQL triggers (parity test in T009)."""

from __future__ import annotations

from datetime import datetime

from .contracts import AlertEvent, Reading, SiteConfig
from .rules import in_band


class AlertTracker:
    """Deterministic open/resolve tracking; at most one open alert per kind."""

    def __init__(self, site: SiteConfig) -> None:
        self._site = site
        self._open_band = False
        self._open_fault = False
        self._open_stale = False

    def on_reading(self, r: Reading) -> list[AlertEvent]:
        events: list[AlertEvent] = []
        t = r.gh_temp_c
        if t is not None:  # null temperature -> no change
            inside = in_band(t, self._site)
            if not inside and not self._open_band:
                self._open_band = True
                events.append(
                    AlertEvent(
                        "gh_out_of_band",
                        "open",
                        r.sim_time,
                        "warning",
                        f"Greenhouse {t:.1f} °C outside comfort band "
                        f"[{self._site.band_low_c:.1f}, {self._site.band_high_c:.1f}] °C",
                    )
                )
            elif inside and self._open_band:
                self._open_band = False
                events.append(
                    AlertEvent(
                        "gh_out_of_band", "resolve", r.sim_time, "warning", f"Greenhouse back in band at {t:.1f} °C"
                    )
                )
        if r.faults_active and not self._open_fault:
            self._open_fault = True
            events.append(
                AlertEvent("fault_active", "open", r.sim_time, "critical", "Fault active: " + ", ".join(r.faults_active))
            )
        elif not r.faults_active and self._open_fault:
            self._open_fault = False
            events.append(AlertEvent("fault_active", "resolve", r.sim_time, "critical", "All faults cleared"))
        return events

    def on_decision(self, sim_time: datetime, stale: bool) -> list[AlertEvent]:
        if stale and not self._open_stale:
            self._open_stale = True
            return [
                AlertEvent("sensor_stale", "open", sim_time, "critical", "Greenhouse temperature sensor stale; safe mode")
            ]
        if not stale and self._open_stale:
            self._open_stale = False
            return [AlertEvent("sensor_stale", "resolve", sim_time, "critical", "Greenhouse sensor readings resumed")]
        return []
