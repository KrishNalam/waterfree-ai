/**
 * Small pure helpers shared by the console (no React, no I/O): reading merge/dedupe, alert/fault shaping, error text,
 * sim-time formatting. Shared rules live in dccore.
 */
import type { Database } from "@/lib/database.types";

export type Tables = Database["public"]["Tables"];
export type AlertRow = Tables["alerts"]["Row"];
export type FaultRow = Tables["faults"]["Row"];
export type FaultKind = "pump_failure" | "sensor_dropout";

export const FAULT_KINDS: readonly FaultKind[] = ["pump_failure", "sensor_dropout"];
export const FAULT_LABELS: Record<FaultKind, string> = {
  pump_failure: "Greenhouse pump failure",
  sensor_dropout: "Greenhouse temperature sensor dropout",
};

export const DECISION_LIMIT = 50;

export type ReadingPoint = {
  /** sim_time as epoch ms (the dedupe key within a run; the channel/query is already filtered by run_id). */
  t: number;
  it_kw: number;
  q_gh_kw: number;
  q_dry_kw: number;
  q_tower_kw: number;
  gh_temp_c: number | null;
  t_out_c: number;
  it_kwh_cum: number;
  water_l_cum: number;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(s: string): boolean {
  return UUID_RE.test(s);
}

export function isRunActive(status: string): boolean {
  return status === "requested" || status === "running";
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/**
 * Merge `incoming` into `existing` (both may be unsorted / overlap), deduping by sim_time (the run is fixed per view);
 * the later arrival wins. Returns a new array sorted ascending by time. Fast path for the common "append newer" case.
 */
export function mergeReadings(existing: ReadingPoint[], incoming: ReadingPoint[]): ReadingPoint[] {
  if (incoming.length === 0) return existing;
  const lastT = existing.length ? existing[existing.length - 1].t : -Infinity;
  if (incoming.every((p, i) => p.t > lastT && (i === 0 || p.t > incoming[i - 1].t))) {
    return existing.concat(incoming);
  }
  const byT = new Map<number, ReadingPoint>();
  for (const p of existing) byT.set(p.t, p);
  for (const p of incoming) byT.set(p.t, p);
  return [...byT.values()].sort((a, b) => a.t - b.t);
}

export type RefLines = { band_low: number; heating: number; vent: number; band_high: number };

/**
 * Reference lines for the temperature chart from `runs.site_config` (SiteConfig.to_dict()). Falls back to
 * `runs.constants` DEFAULT_* (dccore) for any missing key; null for a line if neither has it (the chart then omits it).
 */
export function refLinesFromConfig(siteConfig: unknown, constants: unknown): Record<keyof RefLines, number | null> {
  const get = (o: unknown, k: string): number | null =>
    o && typeof o === "object" ? num((o as Record<string, unknown>)[k]) : null;
  const pick = (cfgKey: string, constKey: string) => get(siteConfig, cfgKey) ?? get(constants, constKey);
  return {
    band_low: pick("band_low_c", "DEFAULT_BAND_LOW_C"),
    heating: pick("heating_setpoint_c", "DEFAULT_HEATING_SETPOINT_C"),
    vent: pick("vent_setpoint_c", "DEFAULT_VENT_SETPOINT_C"),
    band_high: pick("band_high_c", "DEFAULT_BAND_HIGH_C"),
  };
}

/** Upsert rows by numeric `id` (realtime INSERT/UPDATE or refetch). Returns a new array; order not guaranteed. */
export function upsertById<T extends { id: number }>(existing: T[], incoming: T[]): T[] {
  if (incoming.length === 0) return existing;
  const m = new Map<number, T>();
  for (const r of existing) m.set(r.id, r);
  for (const r of incoming) m.set(r.id, r);
  return [...m.values()];
}

/** Alerts, open ones first (critical before warning, newest first), then resolved (newest first). */
export function orderAlerts<T extends Pick<AlertRow, "id" | "severity" | "opened_sim_time" | "resolved_sim_time">>(
  alerts: T[],
): T[] {
  const sev = (s: string) => (s === "critical" ? 0 : 1);
  return [...alerts].sort((a, b) => {
    const ao = a.resolved_sim_time === null ? 0 : 1;
    const bo = b.resolved_sim_time === null ? 0 : 1;
    if (ao !== bo) return ao - bo;
    if (ao === 0 && sev(a.severity) !== sev(b.severity)) return sev(a.severity) - sev(b.severity);
    const at = Date.parse(a.opened_sim_time);
    const bt = Date.parse(b.opened_sim_time);
    if (at !== bt) return bt - at;
    return b.id - a.id;
  });
}

/** Kinds of faults currently active (cleared_at is null). */
export function activeFaultKinds(faults: Pick<FaultRow, "kind" | "cleared_at">[]): Set<string> {
  return new Set(faults.filter((f) => f.cleared_at === null).map((f) => f.kind));
}

/** Human message for an RPC / PostgREST error (code 23505 = fault already active, 42501 = not a site member). */
export function describeRpcError(err: { message?: string; code?: string } | null | undefined): string {
  if (!err) return "Unknown error";
  if (err.code === "23505") return "That fault is already active.";
  if (err.code === "42501") return "You are not allowed to do that for this site.";
  return err.message && err.message.length > 0 ? err.message : "Unknown error";
}

/** `2024-01-15 03:20Z` (UTC, minute resolution) for sim times. */
export function formatSimTime(t: number | string): string {
  const ms = typeof t === "string" ? Date.parse(t) : t;
  if (!Number.isFinite(ms)) return "—";
  return new Date(ms).toISOString().replace("T", " ").slice(0, 16) + "Z";
}
