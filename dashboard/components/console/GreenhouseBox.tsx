"use client";

import type { GhView } from "@/lib/console";
import { bandEdgesPct, bandMarkerPct } from "@/lib/console-draw";
import { ConsoleBox, type PanelKey } from "./Box";
import s from "./console.module.css";
import { fmt } from "./format";

export type GreenhouseBoxProps = {
  view: GhView;
  /** "growth day" shown (illustrative): days since the run started; omitted -> not shown. */
  growthDay?: number | null;
  details?: boolean;
  onOpenPanel?: (key: PanelKey) => void;
  className?: string;
};

export function GreenhouseBox({ view, growthDay, details = false, onOpenPanel, className }: GreenhouseBoxProps) {
  const marker = bandMarkerPct(view.tempC, view.bandLowC, view.bandHighC);
  const edges = bandEdgesPct(view.bandLowC, view.bandHighC);
  const offline = view.statusLabel !== null;
  return (
    <ConsoleBox panel="gh" label="Greenhouse" className={className} onOpenPanel={onOpenPanel}>
      <h2 className={s["con-h2"]}>
        Greenhouse <em>plants illustrative</em>
      </h2>
      <div className={s["con-row"]}>
        <div className={`${s["con-num"]} ${s["con-gh-temp"]}`}>
          {offline ? (
            <span className={s["con-warn"]} data-testid="gh-status">
              {view.statusLabel}
            </span>
          ) : (
            <>
              <span data-testid="gh-temp">{fmt(view.tempC, 1)}</span>
              <span className={s["con-lbl"]}> °C inside</span>
            </>
          )}
        </div>
        <div className={s["con-gh-right"]}>
          <div className={`${s["con-num"]} ${s["con-flow-greenhouse"]}`} data-testid="gh-reused">
            {fmt(view.reusedKw)} kW reused
          </div>
          <div className={`${s["con-num"]} ${s["con-lbl"]}`} data-testid="gh-boiler">
            boiler {fmt(view.boilerKw)} kW
          </div>
        </div>
      </div>
      <div className={s["con-temp-gauge"]} role="img" aria-label="Greenhouse temperature against band">
        {edges && <div className={s["con-band"]} style={{ left: `${edges.left}%`, right: `${edges.right}%` }} />}
        {marker !== null && (
          <div
            className={`${s["con-mark"]} ${view.inBand === false ? s["con-mark-out"] : ""}`}
            style={{ left: `${marker}%` }}
            data-testid="gh-marker"
          />
        )}
      </div>
      {details && (
        <div className={`${s["con-mini"]} ${s["con-num"]} ${s["con-more"]}`}>
          <span className={s["con-warn"]}>
            ☀ sun <b>{fmt(view.sunKw)}</b> kW
          </span>
          <span className={s["con-flow-dry"]}>
            vent out <b>{fmt(view.ventKw)}</b> kW
          </span>
          <span>
            in band <b>{fmt(view.inBandPct, 1)}%</b>
          </span>
        </div>
      )}
      <div className={s["con-plants"]} aria-label={`Plants (${view.illustrativeLabel})`} role="img">
        <Plants />
      </div>
      <div className={s["con-row"]}>
        <span className={s["con-lbl"]} title={view.illustrativeLabel}>
          {typeof growthDay === "number" && Number.isFinite(growthDay) ? `Growth day ${fmt(growthDay, 1)}* · ` : ""}
          {view.illustrativeLabel}
        </span>
        <span className={s["con-lbl"]}>
          {view.bandLowC !== null && view.bandHighC !== null ? `band ${fmt(view.bandLowC)}–${fmt(view.bandHighC)} °C` : "band —"}
        </span>
      </div>
    </ConsoleBox>
  );
}

/** Decorative static plant row (no crop model until M3). */
function Plants() {
  return (
    <svg viewBox="0 0 240 60" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
      <rect x="0" y="52" width="240" height="8" fill="#2a1f17" />
      {Array.from({ length: 10 }, (_, i) => {
        const x = 12 + i * 24;
        const h = 24 + ((i * 7) % 5) * 3;
        return (
          <g key={i}>
            <path d={`M${x},52 Q${x + 2},${52 - h / 2} ${x + 3},${52 - h}`} stroke="#4f8f4a" strokeWidth="2" fill="none" />
            <ellipse cx={x + 8} cy={52 - h * 0.6} rx="6" ry="2.5" fill="var(--con-leaf)" transform={`rotate(-20 ${x + 8} ${52 - h * 0.6})`} />
            <ellipse cx={x - 4} cy={52 - h * 0.35} rx="6" ry="2.5" fill="var(--con-leaf)" transform={`rotate(20 ${x - 4} ${52 - h * 0.35})`} />
          </g>
        );
      })}
    </svg>
  );
}
