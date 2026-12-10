"use client";

import type { CSSProperties } from "react";
import type { DryCoolerView } from "@/lib/console";
import { fanPeriodSeconds } from "@/lib/console-draw";
import { ConsoleBox, type PanelKey } from "./Box";
import s from "./console.module.css";
import { fmt } from "./format";

export type DryCoolerBoxProps = {
  view: DryCoolerView;
  onOpenPanel?: (key: PanelKey) => void;
  className?: string;
};

export function DryCoolerBox({ view, onOpenPanel, className }: DryCoolerBoxProps) {
  const period = fanPeriodSeconds(view.spin);
  return (
    <ConsoleBox panel="dry" label="Dry cooler" className={className} onOpenPanel={onOpenPanel}>
      <h2 className={`${s["con-h2"]} ${s["con-span-all"]}`}>
        Dry cooler <em>{view.limitKw === null ? "limit —" : `max ${fmt(view.limitKw)} kW`}</em>
      </h2>
      <svg className={s["con-fan"]} viewBox="0 0 64 64" aria-hidden="true" data-testid="dry-fan-svg">
        <circle cx="32" cy="32" r="30" fill="none" stroke="var(--con-line-2)" />
        <g
          className={period === null ? undefined : s["con-fan-spin"]}
          style={period === null ? undefined : ({ animationDuration: `${period}s` } as CSSProperties)}
          data-spin-period={period ?? ""}
        >
          <path
            d="M32 32 C30 18 36 10 42 8 C42 18 38 26 32 32Z M32 32 C46 30 54 36 56 42 C46 42 38 38 32 32Z M32 32 C34 46 28 54 22 56 C22 46 26 38 32 32Z M32 32 C18 34 10 28 8 22 C18 22 26 26 32 32Z"
            fill="var(--con-cool)"
            opacity=".85"
          />
        </g>
        <circle cx="32" cy="32" r="3" fill="var(--con-panel)" />
      </svg>
      <div>
        <div className={`${s["con-num"]} ${s["con-dry-kw"]}`}>
          <span data-testid="dry-kw">{fmt(view.qDryKw)}</span> <span className={s["con-lbl"]}>kW</span>
        </div>
        <div className={s["con-lbl"]}>
          fan <span className={s["con-num"]}>{fmt(view.fanKw, 1)}</span> kW · {view.noWater ? "no water" : ""}
        </div>
      </div>
    </ConsoleBox>
  );
}
