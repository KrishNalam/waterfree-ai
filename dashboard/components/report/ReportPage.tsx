"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { useConsoleData } from "@/components/console/useConsoleData";
import { baselineAt, computeTotals, type CommandRow, type ConsoleData } from "@/lib/console";
import { isRunActive } from "@/lib/live";
import { createClient } from "@/lib/supabase/client";
import { ActionsRow } from "./ActionsRow";
import { ExhibitA } from "./ExhibitA";
import { ExhibitB, ExhibitC } from "./ExhibitBC";
import { Header } from "./Header";
import r from "./report.module.css";

const BATHTUB_L = 150;
const NONE_POLL_MS = 10_000;
const fmt = (n: number) => Math.round(n).toLocaleString("en-US");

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

export type ReportPageProps = { data: ConsoleData; commands: CommandRow[]; location: string; noneRunId: string; ruleRunId: string };

export function ReportPage({ data: initial, commands: initialCommands, location, noneRunId, ruleRunId }: ReportPageProps) {
  const { data, realtime, error } = useConsoleData(initial, initialCommands);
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

  return (
    <div className={`report-root ${r.page}`}>
      <Header live={active && realtime === "connected"} day={day} days={days} location={location} tOutC={latest?.t_out_c ?? null} />
      {error ? <p className={r.error} role="alert">{error}</p> : null}

      <section className={`${r.rule} ${r.hero}`}>
        <p className={r.pitch}>
          A DATA CENTRE EVAPORATES ~157,000 L OF WATER A WEEK TO DUMP ITS HEAT.
          <br />
          WE PIPE THE HEAT INTO A GREENHOUSE INSTEAD.
        </p>
        <div className={r.heroRow}>
          {waterL !== null ? (
            <p className={`${r.big} ${fixOn ? r.saved : r.wasted}`} data-testid="hero-water">
              💧 {fmt(waterL)} L {fixOn ? "SAVED" : "WASTED"}
              {fixOn ? <span className={r.tubs}>🛁 {fmt(waterL / BATHTUB_L)} BATHTUBS</span> : null}
            </p>
          ) : (
            <p className={r.starting} role="status" data-testid="no-readings">starting…</p>
          )}
          <div className={r.fix} role="group" aria-label="Fix">
            <span>FIX:</span>
            <Link href="/" aria-current={fixOn ? "true" : undefined}>ON</Link>
            <Link href="/?c=none" aria-current={!fixOn ? "true" : undefined}>OFF</Link>
          </div>
        </div>
      </section>

      {latest ? (
        <section className={r.rule}>
          <h2 className={r.bar}>EXHIBIT A — WHERE THE HEAT GOES</h2>
          <ExhibitA
            itKw={latest.it_kw}
            ghKw={latest.q_gh_kw}
            tankKw={latest.q_tank_in_kw}
            dryKw={latest.q_dry_kw}
            towerKw={latest.q_tower_kw}
            ghTempC={latest.gh_temp_c}
            towerWaterL={latest.water_l_cum}
          />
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
