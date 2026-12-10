import { formatKwh, formatL } from "@/lib/metrics";

/**
 * Pure logic for the compare view (1–3 runs: none / rule / mpc). Inputs are `rpc('run_summary')` JSON only — no constants.
 * Parses run_summary v1 and v2; v2-only fields are optional (null when absent). Any null/NaN/Infinity renders as "—".
 */

export interface RunSummary {
  run_id: string;
  controller: string;
  status: string;
  minutes: number;
  energy_kwh: { it: number; greenhouse: number; dry_cooler: number; tower: number; backup_heat: number };
  gas_kwh: number;
  co2_gas_kg_estimate: number;
  water_l: {
    tower: number;
    baseline_equivalent: number;
    saved_total: number;
    saved_greenhouse: number;
    saved_dry_cooler: number;
  };
  aux_electricity_kwh: { gh_pump: number; dry_fan: number; tower_fan: number; total: number };
  comfort: { pct_in_band: number };
  water_factor_l_per_kwh: number;
  /** v2 (schema 2) fields — null for v1 summaries or when the server could not compute them. */
  schema: number | null;
  sim_time: string | null;
  horizon_min: number | null;
  tank_in_kwh: number | null;
  tank_out_kwh: number | null;
  saved_tank_l: number | null;
  tank: { soc_kwh: number | null; capacity_kwh: number | null } | null;
  baseline: { gas_kwh: number | null; aux_electricity_kwh: number | null; water_l: number | null } | null;
  gas_avoided_kwh: number | null;
  aux_extra_kwh: number | null;
  co2_net_avoided_kg: number | null;
  grid_co2_kg_per_kwh: number | null;
  training: { jobs_missed: number | null; deferred_job_hours: number | null } | null;
}

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}
function num(o: Record<string, unknown> | null, k: string): number | null {
  const v = o?.[k];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** Validates the run_summary JSON shape (v1 required keys); returns null if one is missing or non-numeric. v2 keys are optional. */
export function parseRunSummary(raw: unknown): RunSummary | null {
  const o = obj(raw);
  if (!o) return null;
  const e = obj(o.energy_kwh);
  const w = obj(o.water_l);
  const a = obj(o.aux_electricity_kwh);
  const c = obj(o.comfort);
  if (typeof o.run_id !== "string" || typeof o.controller !== "string" || typeof o.status !== "string") return null;
  const nums = [
    num(o, "minutes"),
    num(e, "it"),
    num(e, "greenhouse"),
    num(e, "dry_cooler"),
    num(e, "tower"),
    num(e, "backup_heat"),
    num(o, "gas_kwh"),
    num(o, "co2_gas_kg_estimate"),
    num(w, "tower"),
    num(w, "baseline_equivalent"),
    num(w, "saved_total"),
    num(w, "saved_greenhouse"),
    num(w, "saved_dry_cooler"),
    num(a, "gh_pump"),
    num(a, "dry_fan"),
    num(a, "tower_fan"),
    num(a, "total"),
    num(c, "pct_in_band"),
    num(o, "water_factor_l_per_kwh"),
  ];
  if (nums.some((n) => n === null)) return null;
  const n = nums as number[];
  const t = obj(o.tank);
  const bl = obj(o.baseline);
  const tr = obj(o.training);
  return {
    run_id: o.run_id,
    controller: o.controller,
    status: o.status,
    minutes: n[0],
    energy_kwh: { it: n[1], greenhouse: n[2], dry_cooler: n[3], tower: n[4], backup_heat: n[5] },
    gas_kwh: n[6],
    co2_gas_kg_estimate: n[7],
    water_l: {
      tower: n[8],
      baseline_equivalent: n[9],
      saved_total: n[10],
      saved_greenhouse: n[11],
      saved_dry_cooler: n[12],
    },
    aux_electricity_kwh: { gh_pump: n[13], dry_fan: n[14], tower_fan: n[15], total: n[16] },
    comfort: { pct_in_band: n[17] },
    water_factor_l_per_kwh: n[18],
    schema: num(o, "schema"),
    sim_time: typeof o.sim_time === "string" ? o.sim_time : null,
    horizon_min: num(o, "horizon_min"),
    tank_in_kwh: num(e, "tank_in"),
    tank_out_kwh: num(e, "tank_out"),
    saved_tank_l: num(w, "saved_tank"),
    tank: t ? { soc_kwh: num(t, "soc_kwh"), capacity_kwh: num(t, "capacity_kwh") } : null,
    baseline: bl
      ? { gas_kwh: num(bl, "gas_kwh"), aux_electricity_kwh: num(bl, "aux_electricity_kwh"), water_l: num(bl, "water_l") }
      : null,
    gas_avoided_kwh: num(o, "gas_avoided_kwh"),
    aux_extra_kwh: num(o, "aux_extra_kwh"),
    co2_net_avoided_kg: num(o, "co2_net_avoided_kg"),
    grid_co2_kg_per_kwh: num(o, "grid_co2_kg_per_kwh"),
    training: tr ? { jobs_missed: num(tr, "jobs_missed"), deferred_job_hours: num(tr, "deferred_job_hours") } : null,
  };
}

export interface GroupRun {
  id: string;
  controller: string;
  status: string;
}

export type Controller = "none" | "rule" | "mpc";
export const CONTROLLERS: readonly Controller[] = ["none", "rule", "mpc"];

export interface GroupPick {
  none: GroupRun | null;
  rule: GroupRun | null;
  mpc: GroupRun | null;
}

/** Picks the none / rule / mpc runs of a compare group (first of each, input order); missing controllers are null. */
export function pickGroupRuns(runs: GroupRun[]): GroupPick {
  return {
    none: runs.find((r) => r.controller === "none") ?? null,
    rule: runs.find((r) => r.controller === "rule") ?? null,
    mpc: runs.find((r) => r.controller === "mpc") ?? null,
  };
}

/** True while any run can still change, i.e. the page should keep polling every 5 s. */
export function anyActive(statuses: ReadonlyArray<string | null | undefined>): boolean {
  return statuses.some((s) => s === "requested" || s === "running");
}

export type ComparisonState = "final" | "partial" | "invalid";

/**
 * Whether the numbers can be presented as a result (any number of runs, 1–3).
 * invalid: any run failed/stopped (or has an unknown/missing status) — the delta is meaningless;
 * partial: any run is still requested/running — values are in progress;
 * final: all finished.
 */
export function comparisonState(...statuses: Array<string | null | undefined>): ComparisonState {
  if (statuses.length === 0) return "invalid";
  if (statuses.some((s) => s === "failed" || s === "stopped")) return "invalid";
  if (statuses.every((s) => s === "finished")) return "final";
  if (anyActive(statuses)) return "partial";
  return "invalid";
}

/** Common sim minute for a fair comparison: the minimum over the runs that have data (null if none has). */
export function commonMinute(latest: ReadonlyArray<number | null | undefined>): number | null {
  const ok = latest.filter((m): m is number => typeof m === "number" && Number.isFinite(m) && m >= 0);
  return ok.length === 0 ? null : Math.min(...ok);
}

/** "day 3 06:15" for a sim minute (day is 1-based). */
export function formatSimMinute(minute: number | null | undefined): string {
  if (typeof minute !== "number" || !Number.isFinite(minute) || minute < 0) return "—";
  const m = Math.floor(minute);
  const day = Math.floor(m / 1440) + 1;
  const hh = String(Math.floor((m % 1440) / 60)).padStart(2, "0");
  const mm = String(m % 60).padStart(2, "0");
  return `day ${day} ${hh}:${mm}`;
}

export interface GroupLoad {
  summaries: Record<Controller, RunSummary | null>;
  /** The sim minute all summaries were evaluated at (null when no run has data yet). */
  atMinute: number | null;
  error: string | null;
}

/**
 * Loads the group's summaries at a common minute: asks each run for its latest `minutes_cum`, takes the minimum over the
 * runs with data, then calls `run_summary(p_run, p_until_minute)` for each. Transport is injected (server/browser client).
 */
export async function loadGroupSummaries(
  pick: GroupPick,
  fetchLatestMinute: (runId: string) => Promise<number | null>,
  fetchSummary: (runId: string, untilMinute: number | null) => Promise<{ data: unknown; error: { message: string } | null }>,
): Promise<GroupLoad> {
  const runs = CONTROLLERS.map((c) => [c, pick[c]] as const);
  const minutes = await Promise.all(runs.map(([, r]) => (r ? fetchLatestMinute(r.id) : Promise.resolve(null))));
  const atMinute = commonMinute(minutes);
  const results = await Promise.all(runs.map(([, r]) => (r ? fetchSummary(r.id, atMinute) : Promise.resolve(null))));
  const summaries: Record<Controller, RunSummary | null> = { none: null, rule: null, mpc: null };
  let error: string | null = null;
  runs.forEach(([c], i) => {
    const res = results[i];
    if (!res) return;
    if (res.error) error ??= res.error.message;
    else summaries[c] = parseRunSummary(res.data);
  });
  return { summaries, atMinute, error };
}

/** A finite number or null — the one place invalid values (null/NaN/±Infinity) are normalised. */
function fin(v: number | null | undefined): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
function minus(a: number | null | undefined, b: number | null | undefined): number | null {
  const x = fin(a);
  const y = fin(b);
  return x === null || y === null ? null : fin(x - y);
}

/** Deltas of one run (rule or mpc) versus `none`. Every field is null when an input is null/NaN/Infinity. */
export interface CompareDeltas {
  /** Headline: none.tower − other.tower (L), from both runs' stored data. */
  waterSavedL: number | null;
  /** Savings split by sink, from the other run (saved_greenhouse / saved_tank / saved_dry_cooler). */
  savedGreenhouseL: number | null;
  savedTankL: number | null;
  savedDryCoolerL: number | null;
  /** Headline minus the sink shares (≈ 0 when both runs saw the same IT load). */
  unattributedL: number | null;
  waterNoneL: number | null;
  waterOtherL: number | null;
  gasNoneKwh: number | null;
  gasOtherKwh: number | null;
  /** none.gas − other.gas (positive = other avoids gas). */
  gasAvoidedKwh: number | null;
  /** gas avoided × the CO₂ factor implied by the summaries (an estimate). */
  co2AvoidedKgEstimate: number | null;
  /** gas avoided × gas CO₂ − extra aux electricity × grid CO₂ (an estimate; null without the grid factor). */
  co2NetAvoidedKgEstimate: number | null;
  comfortNonePct: number | null;
  comfortOtherPct: number | null;
  /** other − none, percentage points. */
  comfortDeltaPct: number | null;
  auxNoneKwh: number | null;
  auxOtherKwh: number | null;
  /** other − none (positive = other uses more pump/fan electricity). */
  auxExtraKwh: number | null;
  jobsMissedNone: number | null;
  jobsMissedOther: number | null;
  /** other − none (positive = other misses more training deadlines). */
  jobsMissedDelta: number | null;
  deferredHoursNone: number | null;
  deferredHoursOther: number | null;
  waterFactor: number | null;
}

/** CO₂ per kWh gas, implied by a summary (`co2_gas_kg_estimate / gas_kwh`); null if the run burned no gas. */
export function co2FactorOf(s: RunSummary): number | null {
  return s.gas_kwh > 0 && Number.isFinite(s.co2_gas_kg_estimate) ? s.co2_gas_kg_estimate / s.gas_kwh : null;
}

export function computeDeltas(none: RunSummary, other: RunSummary): CompareDeltas {
  const waterSavedL = minus(none.water_l.tower, other.water_l.tower);
  const gasAvoidedKwh = minus(none.gas_kwh, other.gas_kwh);
  const factor = co2FactorOf(none) ?? co2FactorOf(other) ?? 0;
  const auxExtraKwh = minus(other.aux_electricity_kwh.total, none.aux_electricity_kwh.total);
  const grid = fin(other.grid_co2_kg_per_kwh) ?? fin(none.grid_co2_kg_per_kwh);
  const gh = fin(other.water_l.saved_greenhouse);
  const tank = fin(other.saved_tank_l);
  const dry = fin(other.water_l.saved_dry_cooler);
  return {
    waterSavedL,
    savedGreenhouseL: gh,
    savedTankL: tank,
    savedDryCoolerL: dry,
    unattributedL:
      waterSavedL === null || gh === null || dry === null
        ? null
        : fin(waterSavedL - gh - dry - (tank ?? 0)),
    waterNoneL: fin(none.water_l.tower),
    waterOtherL: fin(other.water_l.tower),
    gasNoneKwh: fin(none.gas_kwh),
    gasOtherKwh: fin(other.gas_kwh),
    gasAvoidedKwh,
    co2AvoidedKgEstimate: gasAvoidedKwh === null ? null : fin(gasAvoidedKwh * factor),
    co2NetAvoidedKgEstimate:
      gasAvoidedKwh === null || auxExtraKwh === null || grid === null ? null : fin(gasAvoidedKwh * factor - auxExtraKwh * grid),
    comfortNonePct: fin(none.comfort.pct_in_band),
    comfortOtherPct: fin(other.comfort.pct_in_band),
    comfortDeltaPct: minus(other.comfort.pct_in_band, none.comfort.pct_in_band),
    auxNoneKwh: fin(none.aux_electricity_kwh.total),
    auxOtherKwh: fin(other.aux_electricity_kwh.total),
    auxExtraKwh,
    jobsMissedNone: fin(none.training?.jobs_missed),
    jobsMissedOther: fin(other.training?.jobs_missed),
    jobsMissedDelta: minus(other.training?.jobs_missed, none.training?.jobs_missed),
    deferredHoursNone: fin(none.training?.deferred_job_hours),
    deferredHoursOther: fin(other.training?.deferred_job_hours),
    waterFactor: fin(other.water_factor_l_per_kwh),
  };
}

type Maybe = number | null | undefined;

export function formatKg(kg: Maybe): string {
  if (typeof kg !== "number" || !Number.isFinite(kg)) return "—";
  if (Math.abs(kg) >= 1000) return `${(kg / 1000).toFixed(2)} t`;
  return `${Math.round(kg)} kg`;
}

export function formatPct(p: Maybe): string {
  return typeof p === "number" && Number.isFinite(p) ? `${p.toFixed(1)} %` : "—";
}

/** Signed delta text, e.g. "+1.2 pp" / "−3 kWh" style helper; "—" for null/NaN/Infinity. */
export function signed(n: Maybe, fmt: (x: number) => string): string {
  if (typeof n !== "number" || !Number.isFinite(n)) return "—";
  return `${n > 0 ? "+" : n < 0 ? "−" : ""}${fmt(Math.abs(n))}`;
}

/** formatKwh / formatL (lib/metrics) accepting null/undefined → "—". */
export function kwh(v: Maybe): string {
  return typeof v === "number" ? formatKwh(v) : "—";
}
export function litres(v: Maybe): string {
  return typeof v === "number" ? formatL(v) : "—";
}
