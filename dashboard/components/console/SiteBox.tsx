"use client";

import type { ForecastBar } from "@/lib/console";
import { forecastHeights } from "@/lib/console-draw";
import { ConsoleBox, type PanelKey } from "./Box";
import s from "./console.module.css";
import { fmt } from "./format";

export type SiteBoxProps = {
  /** scenarios.location_name */
  locationName: string;
  lat: number | null;
  lon: number | null;
  tOutC: number;
  /** forecastNext12h(...) rows; may be empty (no forecast yet / M1 run). */
  forecast: readonly ForecastBar[];
  /** details chips */
  scenarioName?: string | null;
  seed?: number | null;
  controller?: string | null;
  /** GRID_CO2_KG_PER_KWH from runs.constants. */
  gridFactor?: number | null;
  details?: boolean;
  onOpenPanel?: (key: PanelKey) => void;
  className?: string;
};

/** `59.33°N 18.07°E`; "" when a coordinate is unknown. */
export function formatCoords(lat: number | null, lon: number | null): string {
  if (lat === null || lon === null || !Number.isFinite(lat) || !Number.isFinite(lon)) return "";
  return `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? "N" : "S"} ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? "E" : "W"}`;
}

export function SiteBox(p: SiteBoxProps) {
  const bars = p.forecast.slice(0, 12);
  const heights = forecastHeights(bars.map((b) => b.tempC));
  const coords = formatCoords(p.lat, p.lon);
  return (
    <ConsoleBox panel="setup" label="Site and weather" className={p.className} onOpenPanel={p.onOpenPanel}>
      <h2 className={s["con-h2"]}>
        Site &amp; weather {coords && <em>{coords}</em>}
      </h2>
      <div className={s["con-row"]}>
        <div className={s["con-loc"]} data-testid="site-name">
          {p.locationName}
        </div>
        <div className={`${s["con-num"]} ${s["con-tout"]}`}>
          <span data-testid="site-tout">{fmt(p.tOutC, 1)}</span>
          <span className={s["con-lbl"]}> °C out</span>
        </div>
      </div>
      <div>
        <div className={s["con-lbl"]}>Next 12 h</div>
        {bars.length === 0 ? (
          <div className={s["con-legend"]}>no forecast yet</div>
        ) : (
          <div className={s["con-fc"]} data-testid="site-forecast" role="img" aria-label="Forecast temperature, next 12 hours">
            {bars.map((b, i) => (
              <span
                key={b.t}
                className={i === 0 ? s["con-fc-now"] : undefined}
                style={{ height: `${heights[i]}%` }}
                title={`${b.tempC.toFixed(1)} °C`}
              />
            ))}
          </div>
        )}
      </div>
      {p.details && (
        <div className={`${s["con-chips"]} ${s["con-more"]}`}>
          {p.scenarioName && <span className={s["con-chip"]}>{p.scenarioName}</span>}
          {typeof p.seed === "number" && <span className={s["con-chip"]}>seed {p.seed}</span>}
          {p.controller && <span className={`${s["con-chip"]} ${s["con-chip-on"]}`}>controller: {p.controller}</span>}
          {typeof p.gridFactor === "number" && Number.isFinite(p.gridFactor) && (
            <span className={s["con-chip"]}>grid {p.gridFactor} kg CO₂/kWh</span>
          )}
        </div>
      )}
    </ConsoleBox>
  );
}
