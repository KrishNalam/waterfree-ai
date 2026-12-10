"use client";

import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import {
  baselineAt,
  commandInForce,
  computeTotals,
  connectorWidths,
  dryCoolerView,
  forecastNext12h,
  ghView,
  GRID_CO2_KEY,
  progress,
  tankView,
  type CommandRow,
  type ConsoleData,
} from "@/lib/console";
import { ledgerModel, feedModel, headerClock, runBanner, statusStripModel, type StatusChip } from "@/lib/console-view";
import { formatSimTime, isRunActive, orderAlerts } from "@/lib/live";
import { ConsoleBoard } from "./Board";
import { Connectors } from "./Connectors";
import { ControlsDrawer } from "./ControlsDrawer";
import { DataCentreBox } from "./DataCentreBox";
import { DryCoolerBox } from "./DryCoolerBox";
import { GreenhouseBox } from "./GreenhouseBox";
import { HeatStoreBox } from "./HeatStoreBox";
import { SidePanel } from "./SidePanel";
import { SiteBox } from "./SiteBox";
import { WaterBox } from "./WaterBox";
import type { PanelKey } from "./Box";
import s from "./ConsolePage.module.css";
import { useConsoleData } from "./useConsoleData";

export type ConsoleSite = {
  id: string;
  slug: string;
  name: string;
  it_capacity_kw: number;
  gh_loop_capacity_kw: number;
  dry_max_kw: number;
  heating_setpoint_c: number;
};

export type ConsoleScenario = { name: string; location_name: string; lat: number | null; lon: number | null };

export type ConsoleInitial = {
  data: ConsoleData;
  commands: CommandRow[];
  site: ConsoleSite;
  scenario: ConsoleScenario;
  isOperator: boolean;
};

const CHIP_CLASS: Record<string, string> = { on: s["con-chip-on"], warn: s["con-chip-warn"], bad: s["con-chip-bad"] };
const chipClass = (tone?: string) => [s["con-chip"], tone ? CHIP_CLASS[tone] : ""].filter(Boolean).join(" ");

function Chip({ chip }: { chip: StatusChip }) {
  return <span className={chipClass(chip.tone)}>{chip.text}</span>;
}

export function Console({ initial }: { initial: ConsoleInitial }) {
  const { site, scenario, isOperator } = initial;
  const { data, commands, loadSeries, nowMs, realtime, error } = useConsoleData(initial.data, initial.commands);
  const { run, latest, baseline } = data;
  const [details, setDetails] = useState(false);
  const [panel, setPanel] = useState<PanelKey | null>(null);
  const [controlsOpen, setControlsOpen] = useState(false);
  const boardRef = useRef<HTMLElement | null>(null);

  const command = useMemo(() => commandInForce(commands, latest?.applied_command_id), [commands, latest?.applied_command_id]);
  const baselineValues = useMemo(() => (latest ? baselineAt(baseline, latest.minutes_cum) : null), [baseline, latest]);
  const totals = useMemo(
    () => (latest ? computeTotals(latest, baselineValues, run.constants, run.site_config) : null),
    [latest, baselineValues, run.constants, run.site_config],
  );
  const strip = statusStripModel({
    controller: run.controller,
    horizonMin: run.horizon_min,
    latest,
    command,
    faults: data.faults,
    nowMs,
  });
  const ledger = ledgerModel(totals, baselineValues !== null, details);
  const feed = useMemo(() => feedModel(data.decisions, details), [data.decisions, details]);
  const alerts = useMemo(() => orderAlerts(data.alerts), [data.alerts]);
  const openAlerts = alerts.filter((a) => a.resolved_sim_time === null);
  const shownAlerts = details ? alerts : openAlerts;
  const banner = runBanner(run.status, run.error);
  const active = isRunActive(run.status);
  const tank = latest ? tankView(latest, run.site_config) : null;
  const forecast = useMemo(() => forecastNext12h(data.forecast, latest?.t), [data.forecast, latest?.t]);
  const gridFactor = (run.constants as Record<string, unknown> | null)?.[GRID_CO2_KEY];
  const prog = latest ? progress(latest.minutes_cum, run.horizon_min) : null;

  return (
    <div className={`console-root ${s["con-page"]}`}>
      <header className={s["con-header"]}>
        <h1 className={s["con-brand"]}>
          Heat Reuse Console <span>· {site.name}</span>
        </h1>
        <Link href={`/sites/${site.slug}/runs`} className={s["con-back"]}>
          ← runs · Start a run / all runs →
        </Link>
        <div className={s["con-hdr-right"]}>
          {realtime === "reconnecting" ? (
            <span className={`${s["con-pill"]} ${s["con-pill-warn"]}`} role="status">
              reconnecting
            </span>
          ) : null}
          <span className={`${s["con-num"]}`} data-testid="sim-clock" title="Simulated time, UTC">
            {headerClock(latest?.sim_time)}
          </span>
          <button type="button" className={s["con-btn"]} aria-pressed={details} onClick={() => setDetails((d) => !d)}>
            Show details
          </button>
          <button type="button" className={`${s["con-btn"]} ${s["con-btn-primary"]}`} onClick={() => setControlsOpen(true)}>
            Controls
          </button>
        </div>
      </header>

      {banner ? (
        <p className={`${s["con-banner"]} ${banner.tone === "bad" ? s["con-banner-bad"] : ""}`} role="status" data-testid="run-banner">
          {banner.text}
        </p>
      ) : null}
      {error ? (
        <p className={s["con-error"]} role="alert">
          {error}
        </p>
      ) : null}

      <section className={s["con-status"]} aria-label="Plant status">
        {details && strip.commandChips.length > 0 ? (
          <>
            <span className={s["con-lbl"]}>Command in force</span>
            {strip.commandChips.map((c) => (
              <Chip key={c.key} chip={c} />
            ))}
            <span className={s["con-sep"]} />
          </>
        ) : null}
        <span
          className={chipClass(strip.mode === "safe" ? "bad" : strip.mode === "normal" ? "on" : undefined)}
          data-testid="status-mode"
        >
          {strip.modeLabel}
        </span>
        {strip.faults.length > 0 ? strip.faults.map((c) => <Chip key={c.key} chip={c} />) : <span className={chipClass()}>no faults</span>}
        <span className={s["con-sep"]} />
        {details ? (
          <span className={`${s["con-lbl"]} ${s["con-num"]}`} data-testid="status-age">
            {strip.ageLabel}
          </span>
        ) : null}
        <span className={`${s["con-lbl"]} ${s["con-num"]}`} data-testid="status-day">
          {strip.dayLabel}
        </span>
        <div className={s["con-prog"]} role="progressbar" aria-label="Run progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(strip.fraction * 100)}>
          <i style={{ width: `${strip.fraction * 100}%` }} />
        </div>
      </section>

      <section className={s["con-ledger"]} aria-label="Run totals">
        {ledger.map((item) => (
          <div key={item.key} data-testid={`ledger-${item.key}`}>
            <div className={s["con-lbl"]}>{item.label}</div>
            <div className={`${s["con-ledger-v"]} ${s["con-num"]} ${item.tone ? s[`con-tone-${item.tone}`] : ""}`}>{item.value}</div>
            <div className={s["con-ledger-g"]}>{item.sub}</div>
          </div>
        ))}
      </section>

      {shownAlerts.length > 0 || details ? (
        <section className={s["con-alerts"]} aria-label="Alerts">
          <h2 className={s["con-lbl"]}>
            Alerts {openAlerts.length > 0 ? <span className={s["con-alert-critical"]}>· {openAlerts.length} open</span> : null}
          </h2>
          {shownAlerts.length === 0 ? <p className={s["con-empty"]}>No alerts.</p> : null}
          {shownAlerts.length > 0 ? (
            <ul>
              {shownAlerts.map((a) => (
                <li
                  key={a.id}
                  className={a.resolved_sim_time !== null ? s["con-alert-resolved"] : a.severity === "critical" ? s["con-alert-critical"] : s["con-alert-warning"]}
                >
                  <span className={s["con-num"]}>{a.resolved_sim_time === null ? a.severity : "resolved"}</span>
                  <span>
                    {a.kind}: {a.message}
                  </span>
                  <time className={s["con-num"]}>{formatSimTime(a.opened_sim_time)}</time>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {latest && totals ? (
        <ConsoleBoard boardRef={boardRef} hasTank={tank !== null}>
          <Connectors
            boardRef={boardRef}
            widths={connectorWidths(latest)}
            flows={{ gh: latest.q_gh_kw, tankIn: latest.q_tank_in_kw, tankOut: latest.q_tank_out_kw, dry: latest.q_dry_kw, tower: latest.q_tower_kw }}
          />
          <WaterBox totals={totals} latest={latest} details={details} onOpenPanel={setPanel} />
          <DataCentreBox latest={latest} series={loadSeries} itCapacityKw={site.it_capacity_kw} details={details} onOpenPanel={setPanel} />
          <SiteBox
            locationName={scenario.location_name}
            lat={scenario.lat}
            lon={scenario.lon}
            tOutC={latest.t_out_c}
            forecast={forecast}
            scenarioName={scenario.name}
            seed={run.seed}
            controller={run.controller}
            gridFactor={typeof gridFactor === "number" ? gridFactor : null}
            details={details}
            onOpenPanel={setPanel}
          />
          <DryCoolerBox view={dryCoolerView(latest, command, run.constants, run.site_config)} onOpenPanel={setPanel} />
          <HeatStoreBox view={tank} details={details} onOpenPanel={setPanel} />
          <GreenhouseBox view={ghView(latest, run.site_config, run.constants)} growthDay={prog?.day ?? null} details={details} onOpenPanel={setPanel} />
        </ConsoleBoard>
      ) : (
        <p className={s["con-banner"]} data-testid="no-readings">
          {active ? "Waiting for the first reading…" : "This run produced no readings."}
        </p>
      )}

      <section className={s["con-feed"]} aria-label="Decision feed">
        <div className={s["con-feed-head"]}>
          <h2 className={s["con-lbl"]}>Controller decisions · newest first{details ? " (all)" : ""}</h2>
          <span className={`${s["con-lbl"]} ${s["con-num"]}`}>{data.decisions.length} changes</span>
        </div>
        {feed.length === 0 ? <p className={s["con-empty"]}>No decisions yet.</p> : null}
        {feed.length > 0 ? (
          <ol>
            {feed.map((f) => (
              <li key={f.id} className={f.override ? s["con-feed-override"] : undefined} data-override={f.override ? "true" : undefined}>
                <time>{f.timeLabel}</time>
                <span className={s["con-feed-why"]}>
                  {f.override ? <span className={s["con-feed-tag"]}>OVERRIDE</span> : null}
                  {f.reason}
                  {f.overrideCodes.length > 0 ? <span className={s["con-feed-codes"]}>{f.overrideCodes.join(" ")}</span> : null}
                </span>
              </li>
            ))}
          </ol>
        ) : null}
      </section>
      <p className={s["con-foot"]}>
        Click any box for its chart; use Controls to change the controller, limits and faults. Racks and plants are illustrative.
      </p>

      <SidePanel
        panel={panel}
        runId={run.id}
        simNowMs={latest?.t ?? null}
        active={active}
        constants={run.constants}
        siteConfig={run.site_config}
        onClose={() => setPanel(null)}
      />
      {controlsOpen ? (
        <ControlsDrawer
          run={run}
          site={{
            id: site.id,
            slug: site.slug,
            gh_loop_capacity_kw: site.gh_loop_capacity_kw,
            dry_max_kw: site.dry_max_kw,
            heating_setpoint_c: site.heating_setpoint_c,
          }}
          overrides={data.overrides}
          faults={data.faults}
          isOperator={isOperator}
          onClose={() => setControlsOpen(false)}
        />
      ) : null}
    </div>
  );
}
