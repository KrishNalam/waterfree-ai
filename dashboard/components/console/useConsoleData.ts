"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { applyRealtime, type CommandRow, type ConsoleData } from "@/lib/console";
import { loadCommand, loadConsoleData, loadForecast } from "@/lib/console-load";
import { createClient } from "@/lib/supabase/client";
import type { LoadPoint } from "./DataCentreBox";

const HOUR_MS = 3_600_000;
export const LOAD_REFRESH_MS = 30_000;
const LOAD_SPAN_H = 24;
const LOAD_BUCKET_MIN = 5;

export type RealtimeState = "connecting" | "connected" | "reconnecting";

export type ConsoleDataState = {
  data: ConsoleData;
  /** Commands loaded so far (the one in force is looked up by the latest reading's applied_command_id). */
  commands: CommandRow[];
  /** 24 h IT-load sparkline rows (readings_series, 5 min). */
  loadSeries: LoadPoint[];
  /** Wall clock, ticks every 1 s (drives "last reading … ago"). */
  nowMs: number;
  realtime: RealtimeState;
  error: string | null;
};

/**
 * One realtime hook for the whole console: INSERT readings/decisions/operator_overrides, UPDATE runs/faults/alerts/
 * operator_overrides (faults/alerts/overrides are subscribed to all events and upserted), reading-age tick (1 s), forecast
 * refresh on each new simulated hour, 24 h load sparkline refresh (30 s), re-sync on reconnect.
 */
export function useConsoleData(initial: ConsoleData, initialCommands: CommandRow[]): ConsoleDataState {
  const runId = initial.run.id;
  const supabase = useMemo(() => createClient(), []);
  const [data, setData] = useState<ConsoleData>(initial);
  const [commands, setCommands] = useState<CommandRow[]>(initialCommands);
  const [loadSeries, setLoadSeries] = useState<LoadPoint[]>([]);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [realtime, setRealtime] = useState<RealtimeState>("connecting");
  const [error, setError] = useState<string | null>(null);

  const dataRef = useRef(data);
  dataRef.current = data;
  const commandsRef = useRef(commands);
  commandsRef.current = commands;

  // --- realtime -------------------------------------------------------------------------------------------------------
  const resync = useCallback(async () => {
    const res = await loadConsoleData(supabase, dataRef.current.run);
    setError(res.error ? `Could not refresh: ${res.error}` : null);
    setData((prev) => {
      // keep a newer live reading if one arrived while we were fetching
      const latest = prev.latest && res.data.latest && prev.latest.t > res.data.latest.t ? prev.latest : res.data.latest;
      return { ...res.data, latest };
    });
    if (res.commands.length) {
      setCommands((prev) => [...prev.filter((c) => !res.commands.some((n) => n.id === c.id)), ...res.commands]);
    }
  }, [supabase]);

  useEffect(() => {
    const filter = `run_id=eq.${runId}`;
    const apply = (table: string) => (p: { eventType: string; new: unknown }) =>
      setData((d) => applyRealtime(d, { table, eventType: p.eventType, new: p.new }));
    let everSubscribed = false;
    const channel = supabase
      .channel(`console-${runId}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "readings", filter }, apply("readings"))
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "decisions", filter }, apply("decisions"))
      .on("postgres_changes", { event: "*", schema: "public", table: "operator_overrides", filter }, apply("operator_overrides"))
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "runs", filter: `id=eq.${runId}` }, apply("runs"))
      .on("postgres_changes", { event: "*", schema: "public", table: "faults", filter }, apply("faults"))
      .on("postgres_changes", { event: "*", schema: "public", table: "alerts", filter }, apply("alerts"))
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          setRealtime("connected");
          // (Re)connected: catch up on anything missed while disconnected (the first subscribe has fresh server data).
          if (everSubscribed) void resync();
          everSubscribed = true;
        } else if (status === "CLOSED" || status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          setRealtime(everSubscribed ? "reconnecting" : "connecting");
        }
      });
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [runId, supabase, resync]);

  // --- 1 s tick for "last reading … ago" ------------------------------------------------------------------------------
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // --- command in force: fetch the commands row when the plant starts using one we have not loaded ---------------------
  const appliedId = data.latest?.applied_command_id ?? null;
  useEffect(() => {
    if (appliedId === null || commandsRef.current.some((c) => c.id === appliedId)) return;
    let cancelled = false;
    void loadCommand(supabase, appliedId).then((c) => {
      if (!cancelled && c) setCommands((prev) => (prev.some((x) => x.id === c.id) ? prev : [...prev, c]));
    });
    return () => {
      cancelled = true;
    };
  }, [appliedId, supabase]);

  // --- forecast: refresh on each new simulated hour -------------------------------------------------------------------
  const simHour = data.latest ? Math.floor(data.latest.t / HOUR_MS) : null;
  const firstHourRef = useRef(simHour);
  useEffect(() => {
    if (simHour === null || simHour === firstHourRef.current) return;
    let cancelled = false;
    const simTime = dataRef.current.latest?.sim_time;
    if (!simTime) return;
    void loadForecast(supabase, runId, simTime).then((forecast) => {
      if (!cancelled) setData((d) => ({ ...d, forecast }));
    });
    return () => {
      cancelled = true;
    };
  }, [simHour, runId, supabase]);

  // --- 24 h load sparkline: on the first reading and every 30 s while the run is active -------------------------------
  const hasLatest = data.latest !== null;
  const active = data.run.status === "requested" || data.run.status === "running";
  useEffect(() => {
    if (!hasLatest) return;
    let cancelled = false;
    const load = async () => {
      const to = dataRef.current.latest?.t;
      if (to === undefined) return;
      const { data: rows } = await supabase.rpc("readings_series", {
        p_run: runId,
        p_from: new Date(to - LOAD_SPAN_H * HOUR_MS).toISOString(),
        p_to: new Date(to).toISOString(),
        p_bucket_min: LOAD_BUCKET_MIN,
      });
      if (cancelled || !rows) return;
      const pts: LoadPoint[] = [];
      for (const r of rows) {
        const t = Date.parse(r.bucket);
        if (Number.isFinite(t) && typeof r.it_kw === "number") pts.push({ t, it_kw: r.it_kw });
      }
      setLoadSeries(pts);
    };
    void load();
    if (!active) return () => void (cancelled = true);
    const id = setInterval(() => void load(), LOAD_REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [hasLatest, active, runId, supabase]);

  return { data, commands, loadSeries, nowMs, realtime, error };
}
