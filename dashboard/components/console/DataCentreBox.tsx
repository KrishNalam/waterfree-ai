"use client";

import type { ConsoleReading } from "@/lib/console";
import { heatSplit, racksIllustrative, type HeatSplitKey } from "@/lib/console";
import { lastHours, sparkAreaPath, sparkPath, type SparkPoint } from "@/lib/console-draw";
import { formatKwh } from "@/lib/metrics";
import { ConsoleBox, type PanelKey } from "./Box";
import s from "./console.module.css";
import { fmt } from "./format";

/** A `readings_series` row (5-min buckets); `t` = bucket time as epoch ms. Structurally a `ReadingPoint` subset. */
export type LoadPoint = { t: number; it_kw: number };

export type DataCentreBoxProps = {
  latest: Pick<
    ConsoleReading,
    "it_kw" | "jobs_running" | "jobs_waiting" | "q_gh_kw" | "q_tank_in_kw" | "q_dry_kw" | "q_tower_kw" | "it_kwh_cum"
  >;
  /** Rows from readings_series (5 min), any length; the last 24 h are drawn. */
  series: readonly LoadPoint[];
  /** sites.it_capacity_kw (for the illustrative racks row and the heading). */
  itCapacityKw?: number | null;
  details?: boolean;
  onOpenPanel?: (key: PanelKey) => void;
  className?: string;
};

const SPARK_W = 600;
const SPARK_H = 120;

const SPLIT_LABEL: Record<HeatSplitKey, string> = { greenhouse: "greenhouse", tank: "heat store", dry: "dry cooler", tower: "tower" };

export function DataCentreBox({ latest, series, itCapacityKw, details = false, onOpenPanel, className }: DataCentreBoxProps) {
  const split = heatSplit(latest);
  const pts: SparkPoint[] = lastHours(
    series.map((p) => ({ t: p.t, v: p.it_kw })),
    24,
  );
  const line = sparkPath(pts, SPARK_W, SPARK_H, { min: 0 });
  const area = sparkAreaPath(pts, SPARK_W, SPARK_H, { min: 0 });
  const racks = racksIllustrative(latest.it_kw, itCapacityKw);
  return (
    <ConsoleBox panel="dc" label="Data centre" className={className} onOpenPanel={onOpenPanel}>
      <h2 className={s["con-h2"]}>
        Data centre
        {typeof itCapacityKw === "number" && itCapacityKw > 0 && <em>{fmt(itCapacityKw)} kW IT capacity</em>}
      </h2>
      <div className={s["con-dc-head"]}>
        <div>
          <div className={s["con-lbl"]}>IT load</div>
          <div className={`${s["con-kpi"]} ${s["con-num"]}`} data-testid="dc-it-kw">
            {fmt(latest.it_kw)}
            <small>kW</small>
          </div>
        </div>
        <div>
          <div className={s["con-lbl"]}>Training jobs</div>
          <div className={`${s["con-kpi-sm"]} ${s["con-num"]}`} data-testid="dc-jobs">
            {fmt(latest.jobs_running)} <span className={s["con-lbl"]}>running</span>{" "}
            <span className={s["con-warn"]}>{fmt(latest.jobs_waiting)}</span> <span className={s["con-lbl"]}>waiting</span>
          </div>
        </div>
        {details && (
          <>
            <div className={s["con-more"]}>
              <div className={s["con-lbl"]}>Heat out</div>
              <div className={`${s["con-kpi-sm"]} ${s["con-num"]}`}>{fmt(split.totalKw)} kW</div>
            </div>
            <div className={s["con-more"]}>
              <div className={s["con-lbl"]}>Energy this run</div>
              <div className={`${s["con-kpi-sm"]} ${s["con-num"]}`}>{formatKwh(latest.it_kwh_cum)}</div>
            </div>
          </>
        )}
      </div>
      {details && (
        <div className={s["con-more"]}>
          <div
            className={s["con-racks"]}
            role="img"
            aria-label={`${racks.lit} of ${racks.total} racks lit (illustrative)`}
            data-testid="dc-racks"
          >
            {Array.from({ length: racks.total }, (_, i) => (
              <b key={i} className={i < racks.lit ? s["con-rack-hot"] : undefined} />
            ))}
          </div>
          <div className={s["con-legend"]}>racks are illustrative: no per-rack data, lit share follows IT load</div>
        </div>
      )}
      <div className={s["con-spark-wrap"]}>
        <div className={s["con-lbl"]}>Load · last 24 h</div>
        <svg
          className={s["con-spark"]}
          viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label="IT load, last 24 hours"
          data-testid="dc-spark"
        >
          {area && <path d={area} className={s["con-spark-area"]} />}
          {line && <path d={line} className={s["con-spark-line"]} vectorEffect="non-scaling-stroke" />}
        </svg>
        {!line && <div className={s["con-legend"]}>not enough history yet</div>}
      </div>
      <div className={s["con-split"]}>
        <div className={s["con-lbl"]}>Where the heat goes now</div>
        <div className={s["con-split-bar"]} role="img" aria-label="Heat split" data-testid="dc-split">
          {split.parts.map((p) => (
            <span key={p.key} className={s[`con-split-${p.key}`]} style={{ flexGrow: p.fraction }} data-key={p.key} />
          ))}
        </div>
        <div className={`${s["con-flows"]} ${s["con-num"]}`}>
          {split.parts.map((p) => (
            <span key={p.key} className={s[`con-flow-${p.key}`]}>
              {SPLIT_LABEL[p.key]} <b>{fmt(p.kw)}</b> kW
            </span>
          ))}
        </div>
      </div>
    </ConsoleBox>
  );
}
