/**
 * Console data loading (ARCH "Console": initial data). Used by the server page for the first paint and by useConsoleData to
 * re-sync after a realtime reconnect. No React.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";
import {
  FEED_DETAILS,
  toConsoleReading,
  type BaselineRow,
  type CommandRow,
  type ConsoleData,
  type ConsoleDecision,
  type ForecastRow,
  type OverrideRow,
  type RunRow,
} from "@/lib/console";
import type { AlertRow, FaultRow } from "@/lib/live";

type Db = SupabaseClient<Database>;

export const DECISION_FEED_COLUMNS = "id,run_id,sim_time,controller,command_changed,override_applied,stale,reason,reason_codes";

export type LoadedConsole = {
  data: ConsoleData;
  /** The `commands` row for the latest reading's applied_command_id (empty if none / not found). */
  commands: CommandRow[];
  /** First error message, if any query failed (data still holds what did load). */
  error: string | null;
};

/** forecast_at(run, at) rows; [] on error or before the first reading. */
export async function loadForecast(supabase: Db, runId: string, simTime: string): Promise<ForecastRow[]> {
  const { data } = await supabase.rpc("forecast_at", { p_run: runId, p_at: simTime });
  return (data ?? []) as ForecastRow[];
}

export async function loadCommand(supabase: Db, id: number): Promise<CommandRow | null> {
  const { data } = await supabase.from("commands").select("*").eq("id", id).maybeSingle();
  return data ?? null;
}

/**
 * Everything the console shows, for one run: `run` is given (the page loaded it, the hook refreshes it separately).
 * Runs the independent queries in parallel, then the two that depend on the latest reading (forecast, command in force).
 */
export async function loadConsoleData(supabase: Db, run: RunRow): Promise<LoadedConsole> {
  const runId = run.id;
  const [runRes, baseRes, readRes, decRes, faultRes, alertRes, ovRes] = await Promise.all([
    supabase.from("runs").select("*").eq("id", runId).maybeSingle(),
    supabase.from("run_baselines").select("*").eq("run_id", runId).maybeSingle(),
    supabase.from("readings").select("*").eq("run_id", runId).order("sim_time", { ascending: false }).limit(1),
    supabase
      .from("decisions")
      .select(DECISION_FEED_COLUMNS)
      .eq("run_id", runId)
      .or("command_changed.eq.true,override_applied.eq.true")
      .order("sim_time", { ascending: false })
      .limit(FEED_DETAILS),
    supabase.from("faults").select("*").eq("run_id", runId).order("created_at", { ascending: false }).limit(100),
    supabase.from("alerts").select("*").eq("run_id", runId).order("opened_sim_time", { ascending: false }).limit(200),
    supabase.from("operator_overrides").select("*").eq("run_id", runId).order("id", { ascending: false }).limit(100),
  ]);
  const errors = [runRes, baseRes, readRes, decRes, faultRes, alertRes, ovRes]
    .map((r) => r.error?.message)
    .filter((m): m is string => !!m);

  const latest = toConsoleReading(readRes.data?.[0] ?? null, runId);
  const [forecast, command] = await Promise.all([
    latest ? loadForecast(supabase, runId, latest.sim_time) : Promise.resolve([] as ForecastRow[]),
    latest?.applied_command_id != null ? loadCommand(supabase, latest.applied_command_id) : Promise.resolve(null),
  ]);

  return {
    data: {
      run: (runRes.data as RunRow | null) ?? run,
      baseline: (baseRes.data as BaselineRow | null) ?? null,
      latest,
      decisions: (decRes.data ?? []) as ConsoleDecision[],
      faults: (faultRes.data ?? []) as FaultRow[],
      alerts: (alertRes.data ?? []) as AlertRow[],
      overrides: (ovRes.data ?? []) as OverrideRow[],
      forecast,
    },
    commands: command ? [command] : [],
    error: errors[0] ?? null,
  };
}
