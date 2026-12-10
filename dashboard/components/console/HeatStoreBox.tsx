"use client";

import type { TankView } from "@/lib/console";
import { ConsoleBox, type PanelKey } from "./Box";
import s from "./console.module.css";
import { fmt } from "./format";

export type HeatStoreBoxProps = {
  /** tankView(...): null when the site has no tank (capacity 0) -> the box is not rendered. */
  view: TankView | null;
  details?: boolean;
  onOpenPanel?: (key: PanelKey) => void;
  className?: string;
};

export function HeatStoreBox({ view, details = false, onOpenPanel, className }: HeatStoreBoxProps) {
  if (view === null) return null;
  return (
    <ConsoleBox panel="tank" label="Heat store" className={className} onOpenPanel={onOpenPanel}>
      <h2 className={s["con-h2"]}>
        Heat store <em>{view.state}</em>
      </h2>
      <div className={s["con-row"]}>
        <div className={`${s["con-kpi"]} ${s["con-num"]}`} data-testid="tank-soc">
          {fmt(view.socPct)}
          <small>% full</small>
        </div>
        <div className={`${s["con-num"]} ${s["con-tank-flows"]}`}>
          <div className={s["con-flow-tank"]}>charge {fmt(view.chargeKw)} kW</div>
          <div className={s["con-flow-greenhouse"]}>discharge {fmt(view.dischargeKw)} kW</div>
        </div>
      </div>
      <div
        className={s["con-soc"]}
        role="meter"
        aria-label="Heat store state of charge"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(view.socPct)}
      >
        <i style={{ width: `${view.socPct}%` }} />
      </div>
      {details && (
        <div className={`${s["con-more"]} ${s["con-lbl"]}`}>
          {fmt(view.socKwh)} of {fmt(view.capacityKwh)} kWh
        </div>
      )}
    </ConsoleBox>
  );
}
