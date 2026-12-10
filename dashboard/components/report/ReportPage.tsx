"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { useConsoleData } from "@/components/console/useConsoleData";
import { baselineAt, commandInForce, computeTotals, connectorWidths, dryCoolerView, forecastNext12h, ghView, GRID_CO2_KEY, progress, type CommandRow, type ConsoleData } from "@/lib/console";
import { ConsoleBoard } from "@/components/console/Board";
import { Connectors } from "@/components/console/Connectors";
import { DataCentreBox } from "@/components/console/DataCentreBox";
import { DryCoolerBox } from "@/components/console/DryCoolerBox";
import { GreenhouseBox } from "@/components/console/GreenhouseBox";
import { SiteBox } from "@/components/console/SiteBox";
import { WaterBox } from "@/components/console/WaterBox";
import cs from "@/components/console/ConsolePage.module.css";
import { isRunActive } from "@/lib/live";
import { createClient } from "@/lib/supabase/client";
import { ActionsRow } from "./ActionsRow";
import { ExhibitB, ExhibitC } from "./ExhibitBC";
import { Header } from "./Header";
import r from "./report.module.css";

const NONE_POLL_MS = 10_000;
const fmt = (n: number) => Math.round(n).toLocaleString("en-US");

const TOWER_L_PER_S = 0.2604; // typical 1 MW data centre's evaporation

/** Epoch ms of 17:30 today, America/Toronto wall time (DST-correct via Intl). */
function torontoStartMs(now: number): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: "America/Toronto", hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" })
      .formatToParts(now).map((x) => [x.type, Number(x.value)]),
  );
  const offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(now / 1000) * 1000;
  return Date.UTC(p.year, p.month - 1, p.day, 17, 30) - offset;
}

/** Litres evaporated since 5:30 PM Toronto; placeholder on the server, ticks every 200 ms on the client. */
function Ticker() {
  const [litres, setLitres] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => {
      const now = Date.now();
      setLitres(Math.max(0, (now - torontoStartMs(now)) / 1000) * TOWER_L_PER_S);
    };
    tick();
    const id = setInterval(tick, 200);
    return () => clearInterval(id);
  }, []);
  return <p className={r.ticker} data-testid="ticker">💧 {litres === null ? "—" : fmt(litres)} L</p>;
}

type NoneTotals = { waterL: number; gasKwh: number } | null;

/** Paired Fix-OFF run's running totals, polled (5 s timeout per fetch; keeps the last good value on failure). */
function useNoneTotals(noneRunId: string): NoneTotals {
  const supabase = useMemo(() => createClient(), []);
  const [totals, setTotals] = useState<NoneTotals>(null);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const { data } = await supabase
        .from("readings").select("water_l_cum, gas_kwh_cum").eq("run_id", noneRunId)
        .order("sim_time", { ascending: false }).limit(1).abortSignal(AbortSignal.timeout(5000));
      const row = data?.[0];
      if (!cancelled && row) setTotals({ waterL: row.water_l_cum, gasKwh: row.gas_kwh_cum });
    };
    void load().catch(() => {});
    const id = setInterval(() => void load().catch(() => {}), NONE_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [noneRunId, supabase]);
  return totals;
}

type WaterPt = { h: number; l: number };

/** Tower water burned over sim time for one run (latest 1000 readings, polled). */
function useWaterSeries(runId: string): WaterPt[] {
  const supabase = useMemo(() => createClient(), []);
  const [pts, setPts] = useState<WaterPt[]>([]);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      // ponytail: latest 1000 rows only (PostgREST cap); downsample server-side if the full week is wanted
      const { data } = await supabase
        .from("readings").select("minutes_cum, water_l_cum").eq("run_id", runId)
        .order("sim_time", { ascending: false }).limit(1000).abortSignal(AbortSignal.timeout(5000));
      if (!cancelled && data?.length) setPts(data.map((r) => ({ h: r.minutes_cum / 60, l: r.water_l_cum })).reverse());
    };
    void load().catch(() => {});
    const id = setInterval(() => void load().catch(() => {}), NONE_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [runId, supabase]);
  return pts;
}

const WC_W = 600;
const WC_H = 200;

/** Two lines: tower water burned without the fix (red) vs with it (blue); the gap is the water saved. */
function WaterChart({ ruleRunId, noneRunId }: { ruleRunId: string; noneRunId: string }) {
  const rule = useWaterSeries(ruleRunId);
  const none = useWaterSeries(noneRunId);
  const all = [...rule, ...none];
  if (all.length < 2) return <p className={r.chartNote}>WATER SAVED OVER TIME — waiting for readings…</p>;
  const h0 = Math.min(...all.map((p) => p.h));
  const h1 = Math.max(h0 + 1e-6, ...all.map((p) => p.h));
  const l1 = Math.max(1, ...all.map((p) => p.l));
  const line = (pts: WaterPt[]) =>
    pts.map((p) => `${(((p.h - h0) / (h1 - h0)) * WC_W).toFixed(1)},${(WC_H - (p.l / l1) * WC_H).toFixed(1)}`).join(" ");
  const saved = (none.at(-1)?.l ?? 0) - (rule.at(-1)?.l ?? 0);
  return (
    <figure className={r.chart} data-testid="water-chart">
      <figcaption className={r.chartTitle}>WATER SAVED OVER TIME <span>· gap between the lines = {fmt(Math.max(0, saved))} L saved</span></figcaption>
      <div className={r.chartBody}>
        <span className={r.chartY}>{fmt(l1)} L<br />tower water burned<br />0 L</span>
        <svg viewBox={`0 0 ${WC_W} ${WC_H}`} preserveAspectRatio="none" role="img" aria-label="Tower water burned over time, with and without the fix">
          <polyline points={line(none)} fill="none" stroke="#d0141e" strokeWidth={2} vectorEffect="non-scaling-stroke" />
          <polyline points={line(rule)} fill="none" stroke="#3b9cff" strokeWidth={2} vectorEffect="non-scaling-stroke" />
        </svg>
      </div>
      <p className={r.chartX}>
        <span>hour {h0.toFixed(1)}</span>
        <span><b style={{ color: "#d0141e" }}>━ without the fix</b> &nbsp; <b style={{ color: "#3b9cff" }}>━ with the fix</b> &nbsp; (simulated hours)</span>
        <span>hour {h1.toFixed(1)}</span>
      </p>
    </figure>
  );
}

export type ReportPageProps = { data: ConsoleData; commands: CommandRow[]; location: string; noneRunId: string; ruleRunId: string };

export function ReportPage({ data: initial, commands: initialCommands, location, noneRunId, ruleRunId }: ReportPageProps) {
  const { data, commands, loadSeries, realtime, error } = useConsoleData(initial, initialCommands);
  const boardRef = useRef<HTMLElement | null>(null);
  const { run, latest, baseline } = data;
  const router = useRouter();
  const active = isRunActive(run.status);
  // Run over: re-read the landing page, which picks up the next demo pair.
  useEffect(() => {
    if (active) return;
    const id = setInterval(() => router.refresh(), 2000);
    return () => clearInterval(id);
  }, [active, router]);

  const fixOn = run.controller !== "none";
  const totals = useMemo(() => {
    if (!latest) return null;
    return computeTotals(latest, baselineAt(baseline, latest.minutes_cum), run.constants, run.site_config);
  }, [latest, baseline, run.constants, run.site_config]);
  const none = useNoneTotals(noneRunId);

  const days = Math.max(1, Math.ceil((run.horizon_min ?? 10080) / 1440));
  const day = latest ? Math.min(days, Math.floor(latest.minutes_cum / 1440) + 1) : null;
  // ON: water saved vs all-tower cooling (as the console hero); OFF: water the tower actually evaporated.
  const waterL = latest ? (fixOn ? (totals?.waterSavedL ?? null) : latest.water_l_cum) : null;
  const reasons = data.decisions.map((d) => d.reason);
  const command = useMemo(() => commandInForce(commands, latest?.applied_command_id), [commands, latest?.applied_command_id]);
  const forecast = useMemo(() => forecastNext12h(data.forecast, latest?.t), [data.forecast, latest?.t]);
  const gridFactor = (run.constants as Record<string, unknown> | null)?.[GRID_CO2_KEY];
  const prog = latest ? progress(latest.minutes_cum, run.horizon_min) : null;
  const noPanel = () => {};

  return (
    <div className={`report-root ${r.page}`}>
      <Header live={active && realtime === "connected"} day={day} days={days} location={location} tOutC={latest?.t_out_c ?? null} />
      {error ? <p className={r.error} role="alert">{error}</p> : null}

      <section className={`${r.rule} ${r.hero}`}>
        <p className={r.pitch}>SINCE BUILDER DAY STARTED (5:30 PM), A TYPICAL 1 MW AI DATA CENTRE EVAPORATED</p>
        <Ticker />
        <p className={r.pitch}>THAT HEAT COULD HAVE GROWN MANGOES IN TORONTO. 🥭</p>
        <p className={r.pitch}>↓ HERE&apos;S THE FIX, SIMULATED LIVE</p>
        <div className={r.heroRow}>
          {waterL !== null ? (
            <p className={`${r.big} ${fixOn ? r.saved : r.wasted}`} data-testid="hero-water">
              {fixOn ? "WITH" : "WITHOUT"} THE FIX: 💧 {fmt(waterL)} L {fixOn ? "SAVED" : "WASTED"}
            </p>
          ) : (
            <p className={r.starting} role="status" data-testid="no-readings">starting…</p>
          )}
          <div className={r.fix} role="group" aria-label="Fix">
            <span>FIX:</span>
            <Link href="/live" aria-current={fixOn ? "true" : undefined}>ON</Link>
            <Link href="/live?c=none" aria-current={!fixOn ? "true" : undefined}>OFF</Link>
          </div>
        </div>
        <WaterChart ruleRunId={ruleRunId} noneRunId={noneRunId} />
      </section>

      {latest ? (
        <section className={r.rule}>
          <h2 className={r.bar}>EXHIBIT A — WHERE THE HEAT GOES</h2>
          <p className={r.legendLine}>
            SERVER HEAT (MIDDLE) FLOWS THROUGH THE PIPES: <b style={{ color: "var(--heat)" }}>ORANGE</b> = HEAT GOING TO THE GREENHOUSE,{" "}
            <b style={{ color: "#3b9cff" }}>BLUE</b> = FREE AIR COOLING, <b style={{ color: "var(--wasted)" }}>RED</b> = WATER BURNED IN THE COOLING TOWER (LEFT).
          </p>
          <div className={`${cs["con-page"]} ${r.plant}`}>
            <ConsoleBoard boardRef={boardRef} hasTank={false}>
              <Connectors
                boardRef={boardRef}
                widths={connectorWidths(latest)}
                flows={{ gh: latest.q_gh_kw, tankIn: latest.q_tank_in_kw, tankOut: latest.q_tank_out_kw, dry: latest.q_dry_kw, tower: latest.q_tower_kw }}
              />
              {totals ? <WaterBox totals={totals} latest={latest} towerKw={latest.q_tower_kw} details={false} onOpenPanel={noPanel} /> : null}
              {/* TODO: site capacity isn't passed to the report page; 1 MW demo site assumed. */}
              <DataCentreBox latest={latest} series={loadSeries} itCapacityKw={1000} details={false} onOpenPanel={noPanel} />
              <SiteBox
                locationName={location}
                lat={null /* TODO: scenario lat/lon not passed to the report page */}
                lon={null}
                tOutC={latest.t_out_c}
                forecast={forecast}
                scenarioName={location /* TODO: scenario name not passed */}
                seed={run.seed}
                controller={run.controller}
                gridFactor={typeof gridFactor === "number" ? gridFactor : null}
                details={false}
                onOpenPanel={noPanel}
              />
              <DryCoolerBox view={dryCoolerView(latest, command, run.constants, run.site_config)} onOpenPanel={noPanel} />
              <GreenhouseBox view={ghView(latest, run.site_config, run.constants)} growthDay={prog?.day ?? null} details={false} onOpenPanel={noPanel} />
            </ConsoleBoard>
          </div>
        </section>
      ) : null}

      <section className={`${r.rule} ${r.cols}`}>
        <div>
          <h2 className={r.bar}>EXHIBIT B — WHY</h2>
          <ExhibitB reasons={reasons} />
        </div>
        <div>
          <h2 className={r.bar}>EXHIBIT C — WITHOUT THE FIX</h2>
          <ExhibitC
            noneTowerWaterL={none?.waterL ?? null}
            noneGasKwh={none?.gasKwh ?? null}
          />
        </div>
      </section>

      <section className={r.rule}>
        <ActionsRow ruleRunId={ruleRunId} />
      </section>
    </div>
  );
}
