"use client";

import type { CSSProperties } from "react";
import type { ConsoleReading, Totals } from "@/lib/console";
import { formatWf } from "@/lib/console";
import { gaugePct, gaugeScale } from "@/lib/console-draw";
import { formatL } from "@/lib/metrics";
import { ConsoleBox, type PanelKey } from "./Box";
import s from "./console.module.css";

export type WaterBoxProps = {
  totals: Pick<Totals, "waterFactor" | "waterSavedL" | "waterWithoutReuseL">;
  latest: Pick<ConsoleReading, "water_l_cum" | "it_kwh_cum">;
  /** tower heat now (kW); > 0 turns the column and value red. */
  towerKw?: number | null;
  details?: boolean;
  onOpenPanel?: (key: PanelKey) => void;
  className?: string;
};

/** Tower-water gauge: fill = water_l_cum, dashed line = it_kwh_cum·WF (all-tower use), big number = water saved. */
export function WaterBox({ totals, latest, towerKw, details = false, onOpenPanel, className }: WaterBoxProps) {
  const without = totals.waterWithoutReuseL;
  const used = latest.water_l_cum;
  const scale = gaugeScale(Math.max(used, without ?? 0));
  const fill = gaugePct(used, scale);
  const base = without === null ? null : gaugePct(without, scale);
  const hot = (towerKw ?? 0) > 0;
  return (
    <ConsoleBox panel="water" label="Tower water" className={`${className ?? ""} ${hot ? s["con-tower-hot"] : ""}`} onOpenPanel={onOpenPanel}>
      <h2 className={s["con-h2"]}>Tower water</h2>
      <div className={s["con-cap"]}>Water a normal cooling tower would evaporate</div>
      <div
        className={s["con-tank"]}
        role="img"
        aria-label={`Tower water used ${formatL(used)}${without === null ? "" : ` of ${formatL(without)} without reuse`}`}
      >
        {base !== null && <div className={s["con-tank-base"]} data-testid="water-base" style={{ "--con-pct": `${base}%` } as CSSProperties} />}
        <div className={s["con-tank-used"]} data-testid="water-fill" style={{ "--con-pct": `${fill}%` } as CSSProperties} />
      </div>
      <div className={`${s["con-water-big"]} ${s["con-num"]}`} data-testid="water-saved">
        {totals.waterSavedL === null ? "—" : formatL(totals.waterSavedL)}
      </div>
      <div className={s["con-water-sub"]}>saved vs no reuse</div>
      <button
        type="button"
        className={s["con-info"]}
        aria-label="How water use is estimated"
        title="How water use is estimated"
        onClick={(e) => {
          e.stopPropagation();
          onOpenPanel?.("water");
        }}
      >
        i
      </button>
      {details && (
        <div className={`${s["con-more"]} ${s["con-water-sub"]}`}>
          used {formatL(used)} · WF {formatWf(totals.waterFactor)} L/kWh
        </div>
      )}
    </ConsoleBox>
  );
}
