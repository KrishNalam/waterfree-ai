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

export function HeatStoreBox({ view, onOpenPanel, className }: HeatStoreBoxProps) {
  if (view === null) return null;
  return (
    <ConsoleBox panel="tank" label="Hot-water tank" className={className} onOpenPanel={onOpenPanel}>
      <div className={`${s["con-num"]} ${s["con-flow-greenhouse"]}`} data-testid="tank-soc">
        Hot-water tank: {fmt(view.socPct)}% full
      </div>
    </ConsoleBox>
  );
}
