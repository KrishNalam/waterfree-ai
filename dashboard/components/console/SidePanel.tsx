"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  PANEL_BUCKET_MIN,
  PANEL_REFETCH_MS,
  PANEL_SERIES,
  PANEL_SPAN_H,
  PANEL_TITLES,
  assumptionsText,
  canOpenPanel,
  chartData,
  layoutRefLabels,
  panelStats,
  type PanelKey,
  type SeriesRow,
} from "@/lib/console-panels";
import { formatSimTime, refLinesFromConfig } from "@/lib/live";
import { waterFactorFromConstants } from "@/lib/metrics";
import { createClient } from "@/lib/supabase/client";
import { fmt } from "./format";
import s from "./SidePanel.module.css";

type RpcResult = { data: unknown; error: { message?: string; code?: string } | null };
export type RpcFn = (fn: "readings_series", args: Record<string, unknown>) => PromiseLike<RpcResult>;

export type SidePanelProps = {
  /** Panel to show; null = closed. */
  panel: PanelKey | null;
  runId: string;
  /** Latest reading's sim_time (epoch ms); null until the first reading. */
  simNowMs: number | null;
  /** Run is requested/running: refetch every 30 s. */
  active: boolean;
  constants: unknown;
  siteConfig: unknown;
  onClose: () => void;
  /** Test seam; defaults to the browser Supabase client's `rpc`. */
  rpc?: RpcFn;
};

type State =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; rows: SeriesRow[] };

const CHART_H = 240;
const MARGIN_TOP = 8;
const X_AXIS_H = 24;
const PLOT_H = CHART_H - MARGIN_TOP - X_AXIS_H;
const LABEL_W = 132;
const LABEL_GAP_PX = 16;

const axisProps = { stroke: "#7f909b", tick: { fill: "#7f909b", fontSize: 11 } } as const;
const tickTime = (t: number) => formatSimTime(t).slice(5, 16);

function defaultRpc(): RpcFn {
  const client = createClient();
  return (fn, args) => (client.rpc as unknown as (f: string, a: Record<string, unknown>) => PromiseLike<RpcResult>)(fn, args);
}

export function SidePanel(props: SidePanelProps) {
  const { panel, simNowMs } = props;
  if (panel === null || simNowMs === null || !canOpenPanel(panel, props.siteConfig)) return null;
  return <OpenPanel {...props} panel={panel} simNowMs={simNowMs} />;
}

function OpenPanel({
  panel,
  runId,
  simNowMs,
  active,
  constants,
  siteConfig,
  onClose,
  rpc,
}: SidePanelProps & { panel: PanelKey; simNowMs: number }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const simNowRef = useRef(simNowMs);
  simNowRef.current = simNowMs;
  const rpcRef = useRef<RpcFn | null>(rpc ?? null);
  rpcRef.current = rpc ?? rpcRef.current;

  const load = useCallback(
    async (alive: { v: boolean }) => {
      try {
        rpcRef.current ??= defaultRpc();
        const to = simNowRef.current;
        const { data, error } = await rpcRef.current("readings_series", {
          p_run: runId,
          p_from: new Date(to - PANEL_SPAN_H * 3_600_000).toISOString(),
          p_to: new Date(to).toISOString(),
          p_bucket_min: PANEL_BUCKET_MIN,
        });
        if (!alive.v) return;
        if (error) setState({ kind: "error", message: error.message ?? "Could not load the series." });
        else setState({ kind: "ready", rows: Array.isArray(data) ? (data as SeriesRow[]) : [] });
      } catch (e) {
        if (alive.v) setState({ kind: "error", message: e instanceof Error ? e.message : "Could not load the series." });
      }
    },
    [runId],
  );

  useEffect(() => {
    const alive = { v: true };
    setState({ kind: "loading" });
    void load(alive);
    const timer = active ? setInterval(() => void load(alive), PANEL_REFETCH_MS) : null;
    return () => {
      alive.v = false;
      if (timer) clearInterval(timer);
    };
  }, [load, active, panel]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const wf = waterFactorFromConstants(constants);
  const refs = useMemo(() => refLinesFromConfig(siteConfig, constants), [siteConfig, constants]);
  const rows = state.kind === "ready" ? state.rows : [];
  const data = useMemo(() => chartData(rows, wf), [rows, wf]);
  const stats = useMemo(
    () => panelStats(panel, rows, { waterFactor: wf, bandLowC: refs.band_low, bandHighC: refs.band_high }),
    [panel, rows, wf, refs],
  );
  const notes = assumptionsText(panel, constants, siteConfig);
  const title = PANEL_TITLES[panel];
  const series = PANEL_SERIES[panel];

  type RefDef = { label: string; color: string; value: number };
  const refDefs: RefDef[] = [];
  if (panel === "gh") {
    const defs: [number | null, string, string][] = [
      [refs.band_high, "band high", "#D55E00"],
      [refs.vent, "vent setpoint", "#56B4E9"],
      [refs.heating, "heating setpoint", "#E69F00"],
      [refs.band_low, "band low", "#CC79A7"],
    ];
    for (const [value, label, color] of defs) if (value !== null) refDefs.push({ label, color, value });
  }

  let domain: [number, number] | undefined;
  let labelTops: number[] = [];
  if (panel === "gh") {
    const all = [...refDefs.map((r) => r.value)];
    for (const p of data) for (const k of ["gh_temp_min_c", "gh_temp_max_c"]) if (typeof p[k] === "number") all.push(p[k] as number);
    if (all.length > 0) {
      domain = [Math.floor(Math.min(...all)) - 1, Math.ceil(Math.max(...all)) + 1];
      labelTops = layoutRefLabels(refDefs.map((r) => r.value), PLOT_H, LABEL_GAP_PX, domain);
    }
  }

  return (
    <div className={s["con-panel-root"]}>
      <div className={s["con-panel-scrim"]} data-testid="con-panel-scrim" onClick={onClose} />
      <aside className={s["con-panel"]} role="dialog" aria-modal="true" aria-label={`${title} details`} data-panel-open={panel}>
        <header className={s["con-panel-head"]}>
          <h2>{title}</h2>
          <button type="button" className={s["con-panel-close"]} onClick={onClose} aria-label="Close panel">
            ×
          </button>
        </header>

        <p className={s["con-panel-sub"]}>Last {PANEL_SPAN_H} h of simulated time, {PANEL_BUCKET_MIN}-minute buckets</p>

        {state.kind === "loading" ? <p className={s["con-panel-state"]}>Loading…</p> : null}
        {state.kind === "error" ? (
          <p className={`${s["con-panel-state"]} ${s["con-panel-error"]}`} role="alert">
            Could not load the chart: {state.message}
          </p>
        ) : null}
        {state.kind === "ready" && data.length === 0 ? <p className={s["con-panel-state"]}>No readings in this window yet.</p> : null}

        {data.length > 0 ? (
          <>
            <div className={s["con-panel-chart"]} style={{ height: CHART_H }}>
              <ResponsiveContainer>
                <LineChart data={data} margin={{ top: MARGIN_TOP, right: panel === "gh" ? LABEL_W : 12, bottom: 0, left: 0 }}>
                  <CartesianGrid stroke="#23303a" strokeDasharray="3 3" />
                  <XAxis
                    dataKey="t"
                    type="number"
                    scale="time"
                    domain={["dataMin", "dataMax"]}
                    tickFormatter={tickTime}
                    minTickGap={48}
                    height={X_AXIS_H}
                    {...axisProps}
                  />
                  <YAxis {...axisProps} width={52} domain={domain ?? ["auto", "auto"]} allowDataOverflow={false} />
                  <Tooltip
                    isAnimationActive={false}
                    contentStyle={{ background: "#141c21", border: "1px solid #2e3e4a", color: "#d9e2e7" }}
                    labelFormatter={(t: unknown) => formatSimTime(Number(t))}
                    formatter={(v: unknown) => (typeof v === "number" ? fmt(v, 1) : String(v))}
                  />
                  {refDefs.map((r) => (
                    <ReferenceLine key={r.label} y={r.value} stroke={r.color} strokeDasharray="6 3" />
                  ))}
                  {series.map((d) => (
                    <Line
                      key={d.key}
                      type="monotone"
                      dataKey={d.key}
                      name={`${d.label} (${d.unit})`}
                      stroke={d.color}
                      dot={false}
                      strokeWidth={2}
                      connectNulls={false}
                      isAnimationActive={false}
                    />
                  ))}
                </LineChart>
              </ResponsiveContainer>
              {refDefs.length > 0 && labelTops.length === refDefs.length ? (
                <ul className={s["con-panel-reflabels"]} style={{ width: LABEL_W - 8 }} aria-label="Reference lines">
                  {refDefs.map((r, i) => (
                    <li key={r.label} style={{ top: MARGIN_TOP + labelTops[i], color: r.color }}>
                      {r.label} {fmt(r.value, 1)}°C
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>

            <ul className={s["con-panel-legend"]}>
              {series.map((d) => (
                <li key={d.key}>
                  <span className={s["con-panel-swatch"]} style={{ background: d.color }} aria-hidden="true" />
                  {d.label} ({d.unit})
                </li>
              ))}
            </ul>

            <h3 className={s["con-panel-h3"]}>Key stats</h3>
            <table className={s["con-panel-stats"]}>
              <thead>
                <tr>
                  <th scope="col">Series</th>
                  <th scope="col">Min</th>
                  <th scope="col">Mean</th>
                  <th scope="col">Max</th>
                </tr>
              </thead>
              <tbody>
                {stats.series.map((r) => (
                  <tr key={r.key}>
                    <th scope="row">{r.label}</th>
                    <td>{fmt(r.min, 1)}</td>
                    <td>{fmt(r.mean, 1)}</td>
                    <td>{fmt(r.max, 1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {stats.totals.length > 0 ? (
              <dl className={s["con-panel-totals"]}>
                {stats.totals.map((t) => (
                  <div key={t.label}>
                    <dt>{t.label}</dt>
                    <dd>
                      {fmt(t.value, 0)} {t.value === null ? "" : t.unit}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </>
        ) : null}

        <h3 className={s["con-panel-h3"]}>Assumptions</h3>
        <ul className={s["con-panel-notes"]}>
          {notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      </aside>
    </div>
  );
}
