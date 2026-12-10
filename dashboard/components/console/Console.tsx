"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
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
import { feedModel, headerClock } from "@/lib/console-view";
import { isRunActive } from "@/lib/live";
import { ConsoleBoard } from "./Board";
import { Connectors } from "./Connectors";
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

export function Console({ initial }: { initial: ConsoleInitial }) {
  const { site, scenario } = initial;
  const { data, commands, loadSeries, realtime, error } = useConsoleData(initial.data, initial.commands);
  const { run, latest, baseline } = data;
  const details = false;
  const [panel, setPanel] = useState<PanelKey | null>(null);
  const boardRef = useRef<HTMLElement | null>(null);
  const router = useRouter();
  const active = isRunActive(run.status);
  // Run over: re-read the landing page, which picks up the next demo pair.
  useEffect(() => {
    if (active) return;
    const id = setInterval(() => router.refresh(), 2000);
    return () => clearInterval(id);
  }, [active, router]);

  const command = useMemo(() => commandInForce(commands, latest?.applied_command_id), [commands, latest?.applied_command_id]);
  const baselineValues = useMemo(() => (latest ? baselineAt(baseline, latest.minutes_cum) : null), [baseline, latest]);
  const totals = useMemo(
    () => (latest ? computeTotals(latest, baselineValues, run.constants, run.site_config) : null),
    [latest, baselineValues, run.constants, run.site_config],
  );
  const feed = useMemo(() => feedModel(data.decisions, details), [data.decisions, details]);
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
        {active && realtime === "connected" ? <span className={s["con-live"]}>LIVE</span> : null}
        {realtime === "reconnecting" ? (
          <span className={`${s["con-pill"]} ${s["con-pill-warn"]}`} role="status">
            reconnecting
          </span>
        ) : null}
        <div className={s["con-hdr-right"]}>
          <div className={s["con-seg"]} role="group" aria-label="Controller">
            {(["rule", "none"] as const).map((c) => (
              <Link key={c} href={c === "rule" ? "/" : "/?c=none"} aria-current={run.controller === c ? "true" : undefined}>
                {c}
              </Link>
            ))}
          </div>
          <span className={`${s["con-num"]}`} data-testid="sim-clock" title="Simulated time, UTC">
            {headerClock(latest?.sim_time)}
          </span>
        </div>
      </header>

      {error ? (
        <p className={s["con-error"]} role="alert">
          {error}
        </p>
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
        <p className={s["con-banner"]} role="status" data-testid="no-readings">
          starting…
        </p>
      )}

      <section className={s["con-feed"]} aria-label="Decision feed">
        <div className={s["con-feed-head"]}>
          <h2 className={s["con-lbl"]}>Controller decisions · newest first</h2>
          <span className={`${s["con-lbl"]} ${s["con-num"]}`}>{data.decisions.length} changes</span>
        </div>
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

      <SidePanel
        panel={panel}
        runId={run.id}
        simNowMs={latest?.t ?? null}
        active={active}
        constants={run.constants}
        siteConfig={run.site_config}
        onClose={() => setPanel(null)}
      />
    </div>
  );
}
