"use client";

import { useCallback, useEffect, useState } from "react";
import {
  anyActive,
  comparisonState,
  computeDeltas,
  formatKg,
  formatPct,
  formatSimMinute,
  kwh,
  litres,
  loadGroupSummaries,
  signed,
  type CompareDeltas,
  type Controller,
  type GroupPick,
  type RunSummary,
} from "@/lib/compare";
import { formatKwh, formatL } from "@/lib/metrics";
import { createClient } from "@/lib/supabase/client";

export interface CompareViewProps {
  runs: GroupPick;
  initial: Record<Controller, RunSummary | null>;
  initialMinute: number | null;
  scenarioName: string;
  seed: number | null;
}

const POLL_MS = 5000;
const CONTROLLER_ORDER: Controller[] = ["none", "rule", "mpc"];
const pp = (x: number) => `${x.toFixed(1)} pp`;
const num = (v: number | null | undefined, unit: string) =>
  typeof v === "number" && Number.isFinite(v) ? `${Math.round(v * 10) / 10} ${unit}` : "—";

export function CompareView({ runs, initial, initialMinute, scenarioName, seed }: CompareViewProps) {
  const [summaries, setSummaries] = useState(initial);
  const [atMinute, setAtMinute] = useState<number | null>(initialMinute);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const supabase = createClient();
    try {
      const res = await loadGroupSummaries(
        runs,
        async (id) => {
          const { data } = await supabase
            .from("readings")
            .select("minutes_cum")
            .eq("run_id", id)
            .order("sim_time", { ascending: false })
            .limit(1);
          return data && data.length > 0 ? data[0].minutes_cum : null;
        },
        async (id, until) => {
          const { data, error: e } = await supabase.rpc("run_summary", {
            p_run: id,
            ...(until === null ? {} : { p_until_minute: until }),
          });
          return { data, error: e };
        },
      );
      if (res.error) {
        setError(res.error);
        return;
      }
      setError(null);
      setAtMinute(res.atMinute);
      // Keep the last good value if a poll returns something unparseable.
      setSummaries((prev) => ({
        none: res.summaries.none ?? prev.none,
        rule: res.summaries.rule ?? prev.rule,
        mpc: res.summaries.mpc ?? prev.mpc,
      }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [runs]);

  const present = CONTROLLER_ORDER.filter((c) => runs[c]);
  const statuses = present.map((c) => summaries[c]?.status ?? runs[c]?.status);
  const active = anyActive(statuses);

  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(id);
  }, [active, refresh]);

  const none = summaries.none;
  const others = (["rule", "mpc"] as const).filter((c) => runs[c]);
  const ready = none && others.length > 0 && others.every((c) => summaries[c]);
  if (!runs.none || others.length === 0 || !ready) {
    return (
      <div className="card">
        <p className="muted">
          {!runs.none || others.length === 0
            ? "This compare group needs a `none` run and at least one of `rule` / `mpc`; some are missing or not visible."
            : "Waiting for the run summaries…"}
        </p>
        {error ? <p className="error">Could not load summary: {error}</p> : null}
      </div>
    );
  }

  const deltas = {} as Record<"rule" | "mpc", CompareDeltas>;
  for (const c of others) deltas[c] = computeDeltas(none, summaries[c] as RunSummary);
  const state = comparisonState(...statuses);
  const badRuns = present
    .map((c) => [c, summaries[c]?.status ?? runs[c]?.status] as const)
    .filter(([, st]) => st !== "finished" && !anyActive([st]));
  const final = state === "final";
  const cols = others.length;
  const headlineFor = (c: "rule" | "mpc") => (
    <div key={c} style={{ flex: "1 1 14rem" }}>
      <div className="muted">
        {final ? `Water saved (${c} vs none)` : `Water saved so far (${c} vs none) — not final`}
      </div>
      <div style={{ fontSize: "2.4rem", fontWeight: 700, color: "var(--accent)" }}>{formatL(deltas[c].waterSavedL ?? NaN)}</div>
      <div className="muted">
        none tower water {litres(deltas[c].waterNoneL)} − {c} tower water {litres(deltas[c].waterOtherL)}.
      </div>
    </div>
  );
  const factor = deltas[others[0]].waterFactor;

  /** One metric row: value per run + delta vs none per other run. */
  function row(
    label: string,
    value: (s: RunSummary) => string,
    delta: (d: CompareDeltas) => string,
    opts: { muted?: boolean; noDelta?: boolean } = {},
  ) {
    return (
      <tr>
        <td className={opts.muted ? "muted" : undefined}>{label}</td>
        {present.map((c) => (
          <td key={c}>{summaries[c] ? value(summaries[c] as RunSummary) : "—"}</td>
        ))}
        {others.map((c) => (
          <td key={`d-${c}`}>{opts.noDelta ? "" : delta(deltas[c])}</td>
        ))}
      </tr>
    );
  }

  return (
    <>
      <p className="muted">
        {scenarioName} · seed {seed ?? "?"} · {present.map((c) => `${c}: ${summaries[c]?.status ?? runs[c]?.status}`).join(", ")}
        {active ? " · updating every 5 s" : ""}
      </p>
      <p data-testid="compared-at">
        Compared at <strong>{formatSimMinute(atMinute)}</strong> of simulated time (all runs evaluated at the same minute).
      </p>
      {error ? <p className="error">Could not refresh: {error}</p> : null}

      {state === "invalid" ? (
        <div className="card error" role="alert" data-testid="compare-banner-invalid">
          <strong>Not a valid comparison.</strong> {badRuns.map(([name, st]) => `${name} run ${st}`).join(", ")} — the numbers
          below are not a result.
        </div>
      ) : state === "partial" ? (
        <div className="card muted" role="status" data-testid="compare-banner-partial">
          <strong>In progress — partial values.</strong> At least one run is still going; the numbers below will change until
          all runs finish.
        </div>
      ) : null}

      <div className="card" data-testid="water-saved-headline" style={final ? undefined : { opacity: 0.6 }}>
        <div style={{ display: "flex", gap: "1.5rem", flexWrap: "wrap" }}>{others.map(headlineFor)}</div>
        <div className="muted" style={{ marginTop: "0.5rem" }}>
          Water factor used: <strong>{typeof factor === "number" ? factor.toFixed(2) : "—"} L/kWh</strong> (from the run&apos;s
          stored constants).
        </div>
      </div>

      <div className="card">
        <h2 style={{ marginTop: 0 }}>Saved by sink</h2>
        <table>
          <thead>
            <tr>
              <th>Sink</th>
              {others.map((c) => (
                <th key={c}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Greenhouse (heat reused)</td>
              {others.map((c) => (
                <td key={c}>{litres(deltas[c].savedGreenhouseL)}</td>
              ))}
            </tr>
            <tr>
              <td>Heat store (tank)</td>
              {others.map((c) => (
                <td key={c}>{litres(deltas[c].savedTankL)}</td>
              ))}
            </tr>
            <tr>
              <td>Dry cooler (free cooling)</td>
              {others.map((c) => (
                <td key={c}>{litres(deltas[c].savedDryCoolerL)}</td>
              ))}
            </tr>
            {others.some((c) => Math.abs(deltas[c].unattributedL ?? 0) >= 0.5) ? (
              <tr>
                <td>Unattributed (the runs differ in IT load)</td>
                {others.map((c) => (
                  <td key={c}>{signed(deltas[c].unattributedL, formatL)}</td>
                ))}
              </tr>
            ) : null}
          </tbody>
        </table>
        <p className="muted" style={{ marginBottom: 0 }}>
          Honesty caveat: the saving is split by where the heat went. Heat sent to the greenhouse, the heat store (tank) or the
          dry cooler no longer evaporates water in the cooling tower; each run&apos;s own tower use is what remains. The
          dry-cooler share depends on cold weather and is not credited to the greenhouse or the tank.
        </p>
      </div>

      <div className="card">
        <h2 style={{ marginTop: 0 }}>{present.join(" vs ")}</h2>
        <table>
          <thead>
            <tr>
              <th>Metric</th>
              {present.map((c) => (
                <th key={c}>{c}</th>
              ))}
              {others.map((c) => (
                <th key={`d-${c}`}>Delta ({c} − none)</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {row("Water used (tower)", (s) => litres(s.water_l.tower), (d) => signed(d.waterOtherL !== null && d.waterNoneL !== null ? d.waterOtherL - d.waterNoneL : null, formatL))}
            {row("Gas used", (s) => kwh(s.gas_kwh), (d) => signed(d.gasAvoidedKwh === null ? null : -d.gasAvoidedKwh, formatKwh))}
            {row("CO₂ from gas (estimate)", (s) => formatKg(s.co2_gas_kg_estimate), (d) => signed(d.co2AvoidedKgEstimate === null ? null : -d.co2AvoidedKgEstimate, formatKg))}
            {row("Comfort (time in band)", (s) => formatPct(s.comfort.pct_in_band), (d) => signed(d.comfortDeltaPct, pp))}
            {row("Pump + fan electricity", (s) => kwh(s.aux_electricity_kwh.total), (d) => signed(d.auxExtraKwh, formatKwh))}
            {row("  greenhouse pump", (s) => kwh(s.aux_electricity_kwh.gh_pump), () => "", { muted: true, noDelta: true })}
            {row("  dry-cooler fan", (s) => kwh(s.aux_electricity_kwh.dry_fan), () => "", { muted: true, noDelta: true })}
            {row("  tower fan", (s) => kwh(s.aux_electricity_kwh.tower_fan), () => "", { muted: true, noDelta: true })}
            {row("Heat store: charged", (s) => kwh(s.tank_in_kwh), () => "", { noDelta: true })}
            {row("Heat store: discharged", (s) => kwh(s.tank_out_kwh), () => "", { noDelta: true })}
            {row(
              "Heat store: charge level",
              (s) =>
                s.tank && s.tank.soc_kwh !== null
                  ? `${kwh(s.tank.soc_kwh)}${s.tank.capacity_kwh ? ` of ${kwh(s.tank.capacity_kwh)}` : ""}`
                  : "—",
              () => "",
              { noDelta: true },
            )}
            {row("Training jobs missed", (s) => num(s.training?.jobs_missed, ""), (d) => signed(d.jobsMissedDelta, (x) => String(Math.round(x))))}
            {row("Training deferred (job-hours)", (s) => num(s.training?.deferred_job_hours, "h"), () => "", { noDelta: true })}
          </tbody>
        </table>
        <div style={{ marginBottom: 0 }} data-testid="compare-totals">
          {others.map((c) => (
            <p key={c} style={{ marginBottom: "0.4rem" }}>
              <strong>{c}</strong>: gas avoided <strong>{kwh(deltas[c].gasAvoidedKwh)}</strong> · CO₂ avoided (estimate){" "}
              <strong>{formatKg(deltas[c].co2AvoidedKgEstimate)}</strong> · extra pump/fan electricity{" "}
              <strong>{signed(deltas[c].auxExtraKwh, formatKwh)}</strong> · net CO₂ avoided (estimate){" "}
              <strong>{formatKg(deltas[c].co2NetAvoidedKgEstimate)}</strong>
            </p>
          ))}
          <p className="muted" style={{ marginBottom: 0 }}>
            CO₂ figures are estimates from the run&apos;s stored gas / grid factors; &quot;—&quot; means the value is not
            available. {cols} comparison{cols > 1 ? "s" : ""} vs none.
          </p>
        </div>
      </div>
    </>
  );
}
