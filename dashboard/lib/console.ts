/**
 * Pure data shaping for the console (ARCH "Console (EXACT data mapping)"): raw rows -> typed views, totals, feed, realtime
 * reducers. No React, no Supabase calls, no I/O. Components and the page import ONLY from here (plus lib/live.ts helpers);
 * the exported types are the interface between the console tasks.
 *
 * Formulas are shared with `run_summary` v2 / batch summary v2:
 *   water_saved  = it_kwh_cum·WF − water_l_cum
 *   gas_avoided  = baseline.gas(m) − gas_kwh_cum
 *   extra_elec   = (gh_pump + dry_fan + tower_fan)_cum − baseline.aux(m)
 *   co2_net      = gas_avoided·GAS_CO2 − extra_elec·GRID_CO2   (null without baseline)
 * with WF / GAS_CO2 / GRID_CO2 read from `runs.constants` (never hard-coded).
 */
import type { Database } from "@/lib/database.types";
import {
  mergeReadings,
  upsertById,
  DECISION_LIMIT,
  type AlertRow,
  type FaultRow,
  type ReadingPoint,
} from "@/lib/live";
import { waterFactorFromConstants, waterSavedL } from "@/lib/metrics";

type Tables = Database["public"]["Tables"];
export type RunRow = Tables["runs"]["Row"];
export type CommandRow = Tables["commands"]["Row"];

// ---------------------------------------------------------------------------------------------------------------------
// Row shapes not (yet) in database.types.ts
// TODO(db regen): replace these with Tables["run_baselines" | "operator_overrides" | "weather_forecasts"]["Row"] once db
// regenerates database.types.ts (migrations 000200 / 000300 / 000400).
// ---------------------------------------------------------------------------------------------------------------------

/** run_baselines row: element i of each array = value after i·step_min minutes (JS 0-based; SQL element i+1). */
export type BaselineRow = {
  run_id: string;
  site_id: string;
  step_min: number;
  it_kwh_cum: number[];
  gas_kwh_cum: number[];
  aux_kwh_cum: number[];
  water_l_cum: number[];
};

export type OverrideParam = "heating_setpoint_c" | "gh_max_kw" | "dry_max_kw";

export type OverrideRow = {
  id: number;
  run_id: string;
  site_id: string;
  param: OverrideParam;
  value: number;
  created_by: string | null;
  created_at: string;
  applied_sim_time: string | null;
  applied_decision_id: number | null;
};

/** forecast_at(run, at) row (weather_forecasts columns). */
export type ForecastRow = {
  run_id: string;
  issued_at: string;
  valid_time: string;
  lead_h: number;
  temp_c: number;
  sw_wm2: number;
};

/** Decision as the console needs it (feed). */
export type ConsoleDecision = Pick<
  Tables["decisions"]["Row"],
  "id" | "run_id" | "sim_time" | "controller" | "command_changed" | "override_applied" | "stale" | "reason" | "reason_codes"
>;

// ---------------------------------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------------------------------

function finite(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
}

function constNum(constants: unknown, key: string): number | null {
  return finite(obj(constants)?.[key]);
}

function siteNum(siteConfig: unknown, key: string): number | null {
  return finite(obj(siteConfig)?.[key]);
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

/** Constants keys read from `runs.constants` (= dccore.constants.as_dict()). */
export const GAS_CO2_KEY = "GAS_CO2_KG_PER_KWH";
export const GRID_CO2_KEY = "GRID_CO2_KG_PER_KWH";
export const DRY_FAN_KEY = "DRY_FAN_KWE_PER_KWTH";

/** Feed sizes: 3 items in the simple view, 50 with details. */
export const FEED_SIMPLE = 3;
export const FEED_DETAILS = DECISION_LIMIT;

/** `1.99` — the water factor, always 2 dp; "—" if unknown. */
export function formatWf(wf: number | null | undefined): string {
  return typeof wf === "number" && Number.isFinite(wf) ? wf.toFixed(2) : "—";
}

// ---------------------------------------------------------------------------------------------------------------------
// ConsoleReading
// ---------------------------------------------------------------------------------------------------------------------

/**
 * One `readings` row (v2 columns). Structurally a superset of live.ts `ReadingPoint` (t = sim_time epoch ms), so
 * `mergeReadings` applies to it unchanged.
 */
export type ConsoleReading = ReadingPoint & {
  sim_time: string;
  received_at: string;
  /** received_at as epoch ms (for the "last reading age" ticker). */
  received_t: number;
  minutes_cum: number;
  applied_command_id: number | null;
  boiler_setpoint_c: number | null;
  it_kw: number;
  jobs_running: number;
  jobs_waiting: number;
  q_gh_kw: number;
  q_tank_in_kw: number;
  q_tank_out_kw: number;
  q_dry_kw: number;
  q_tower_kw: number;
  q_backup_kw: number;
  q_sun_kw: number;
  q_vent_kw: number;
  gh_temp_c: number | null;
  t_out_c: number;
  tank_soc_kwh: number;
  it_kwh_cum: number;
  water_l_cum: number;
  gas_kwh_cum: number;
  gh_kwh_cum: number;
  dry_kwh_cum: number;
  tower_kwh_cum: number;
  backup_heat_kwh_cum: number;
  gh_pump_kwh_cum: number;
  dry_fan_kwh_cum: number;
  tower_fan_kwh_cum: number;
  tank_in_kwh_cum: number;
  tank_out_kwh_cum: number;
  comfort_min_cum: number;
  training_backlog_kwh: number;
  jobs_deferred_min_cum: number;
  jobs_missed_cum: number;
};

const REQUIRED_NUMERIC = [
  "it_kw",
  "jobs_running",
  "jobs_waiting",
  "q_gh_kw",
  "q_tank_in_kw",
  "q_tank_out_kw",
  "q_dry_kw",
  "q_tower_kw",
  "q_backup_kw",
  "q_sun_kw",
  "q_vent_kw",
  "t_out_c",
  "tank_soc_kwh",
  "it_kwh_cum",
  "water_l_cum",
  "gas_kwh_cum",
  "gh_kwh_cum",
  "dry_kwh_cum",
  "tower_kwh_cum",
  "backup_heat_kwh_cum",
  "gh_pump_kwh_cum",
  "dry_fan_kwh_cum",
  "tower_fan_kwh_cum",
  "tank_in_kwh_cum",
  "tank_out_kwh_cum",
  "minutes_cum",
  "comfort_min_cum",
  "training_backlog_kwh",
  "jobs_deferred_min_cum",
  "jobs_missed_cum",
] as const;

/** Project a raw reading row (select or realtime payload.new) to a ConsoleReading; null if unusable or for another run. */
export function toConsoleReading(raw: unknown, runId?: string): ConsoleReading | null {
  const r = obj(raw);
  if (!r) return null;
  if (runId !== undefined && typeof r.run_id === "string" && r.run_id !== runId) return null;
  const t = typeof r.sim_time === "string" ? Date.parse(r.sim_time) : Number.NaN;
  const receivedT = typeof r.received_at === "string" ? Date.parse(r.received_at) : Number.NaN;
  if (!Number.isFinite(t) || !Number.isFinite(receivedT)) return null;
  const n: Record<string, number> = {};
  for (const k of REQUIRED_NUMERIC) {
    const v = finite(r[k]);
    if (v === null) return null;
    n[k] = v;
  }
  return {
    ...(n as Pick<ConsoleReading, (typeof REQUIRED_NUMERIC)[number]>),
    t,
    sim_time: r.sim_time as string,
    received_at: r.received_at as string,
    received_t: receivedT,
    gh_temp_c: finite(r.gh_temp_c), // null stays null: sensor dropout, not zero
    applied_command_id: finite(r.applied_command_id),
    boiler_setpoint_c: finite(r.boiler_setpoint_c),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Baseline interpolation and totals
// ---------------------------------------------------------------------------------------------------------------------

export type BaselineValues = { itKwh: number; gasKwh: number; auxKwh: number; waterL: number };

function interp(arr: unknown, pos: number): number | null {
  if (!Array.isArray(arr) || arr.length === 0) return null;
  const last = arr.length - 1;
  const p = clamp(pos, 0, last); // before 0 -> first element, beyond the end -> last element
  const i = Math.floor(p);
  const a = finite(arr[i]);
  if (a === null) return null;
  if (i >= last) return a;
  const b = finite(arr[i + 1]);
  if (b === null) return null;
  return a + (b - a) * (p - i);
}

/** Baseline values at `minutes` by linear interpolation (element i = i·step_min minutes), clamped to the last element. */
export function baselineAt(baseline: BaselineRow | null | undefined, minutes: number): BaselineValues | null {
  if (!baseline || !Number.isFinite(minutes)) return null;
  const step = finite(baseline.step_min);
  if (step === null || step <= 0) return null;
  const pos = minutes / step;
  const itKwh = interp(baseline.it_kwh_cum, pos);
  const gasKwh = interp(baseline.gas_kwh_cum, pos);
  const auxKwh = interp(baseline.aux_kwh_cum, pos);
  const waterL = interp(baseline.water_l_cum, pos);
  if (itKwh === null || gasKwh === null || auxKwh === null || waterL === null) return null;
  return { itKwh, gasKwh, auxKwh, waterL };
}

export type Totals = {
  /** WF actually used (L per kWh of IT heat); null if runs.constants lacks it. */
  waterFactor: number | null;
  waterSavedL: number | null;
  /** it_kwh_cum·WF: what an all-tower setup would have used. */
  waterWithoutReuseL: number | null;
  /** null without a baseline ("—"). */
  gasAvoidedKwh: number | null;
  gasWithoutReuseKwh: number | null;
  extraElectricityKwh: number | null;
  /** gas_avoided·GAS_CO2 − extra_elec·GRID_CO2 (an estimate); null without baseline or a missing factor. */
  netCo2AvoidedKg: number | null;
  /** % of time in band, 100 if no minutes yet. */
  comfortPct: number;
  bandLowC: number | null;
  bandHighC: number | null;
  jobsMissed: number;
  deferredJobHours: number;
};

/** % of simulated minutes the greenhouse was in band (`100·comfort_min_cum/minutes_cum`, 100 when minutes_cum is 0). */
export function comfortPct(r: Pick<ConsoleReading, "comfort_min_cum" | "minutes_cum">): number {
  return r.minutes_cum > 0 ? (100 * r.comfort_min_cum) / r.minutes_cum : 100;
}

/** All headline/detail totals from the latest reading, the baseline at its minute, `runs.constants` and `runs.site_config`. */
export function computeTotals(
  latest: ConsoleReading,
  baseline: BaselineValues | null,
  constants: unknown,
  siteConfig: unknown,
): Totals {
  const wf = waterFactorFromConstants(constants);
  const gasCo2 = constNum(constants, GAS_CO2_KEY);
  const gridCo2 = constNum(constants, GRID_CO2_KEY);
  const auxCum = latest.gh_pump_kwh_cum + latest.dry_fan_kwh_cum + latest.tower_fan_kwh_cum;
  const gasAvoided = baseline ? baseline.gasKwh - latest.gas_kwh_cum : null;
  const extraElec = baseline ? auxCum - baseline.auxKwh : null;
  const net =
    gasAvoided !== null && extraElec !== null && gasCo2 !== null && gridCo2 !== null
      ? gasAvoided * gasCo2 - extraElec * gridCo2
      : null;
  return {
    waterFactor: wf,
    waterSavedL: wf === null ? null : waterSavedL(latest.it_kwh_cum, latest.water_l_cum, wf),
    waterWithoutReuseL: wf === null ? null : latest.it_kwh_cum * wf,
    gasAvoidedKwh: gasAvoided,
    gasWithoutReuseKwh: baseline ? baseline.gasKwh : null,
    extraElectricityKwh: extraElec,
    netCo2AvoidedKg: net,
    comfortPct: comfortPct(latest),
    bandLowC: siteNum(siteConfig, "band_low_c") ?? constNum(constants, "DEFAULT_BAND_LOW_C"),
    bandHighC: siteNum(siteConfig, "band_high_c") ?? constNum(constants, "DEFAULT_BAND_HIGH_C"),
    jobsMissed: latest.jobs_missed_cum,
    deferredJobHours: latest.jobs_deferred_min_cum / 60,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Status strip
// ---------------------------------------------------------------------------------------------------------------------

export type CommandView = {
  id: number;
  ghMaxKw: number;
  dryMaxKw: number;
  /** vent opening, 0–100 %. */
  ventPct: number;
  tankChargeKw: number;
  tankDischargeKw: number;
  boilerSetpointC: number | null;
  safeMode: boolean;
  deferTraining: boolean;
  reason: string;
};

/** The `commands` row the plant is running (id = latest `readings.applied_command_id`); null if unknown / not loaded. */
export function commandInForce(
  commands: readonly CommandRow[],
  appliedCommandId: number | null | undefined,
): CommandView | null {
  if (appliedCommandId === null || appliedCommandId === undefined) return null;
  const c = commands.find((x) => x.id === appliedCommandId);
  if (!c) return null;
  return {
    id: c.id,
    ghMaxKw: c.gh_max_kw,
    dryMaxKw: c.dry_max_kw,
    ventPct: Math.round(c.vent_frac * 100),
    tankChargeKw: c.tank_charge_kw,
    tankDischargeKw: c.tank_discharge_kw,
    boilerSetpointC: c.boiler_setpoint_c,
    safeMode: c.safe_mode,
    deferTraining: c.defer_training,
    reason: c.reason,
  };
}

export type RunMode = "baseline" | "safe" | "normal";

/** controller `none` -> baseline; command in force `safe_mode` -> safe; else normal. */
export function runMode(controller: string, command: { safeMode: boolean } | null): RunMode {
  if (controller === "none") return "baseline";
  return command?.safeMode ? "safe" : "normal";
}

export type Progress = { day: number; days: number; fraction: number };

/** "day d of D" + bar from `minutes_cum / runs.horizon_min`; null while the horizon is unknown. */
export function progress(minutesCum: number, horizonMin: number | null | undefined): Progress | null {
  if (typeof horizonMin !== "number" || !Number.isFinite(horizonMin) || horizonMin <= 0) return null;
  const m = Math.max(0, minutesCum);
  const days = Math.ceil(horizonMin / 1440);
  return {
    day: Math.min(days, Math.floor(m / 1440) + 1),
    days,
    fraction: clamp(m / horizonMin, 0, 1),
  };
}

/** Whole seconds since the reading arrived (wall clock `nowMs − received_at`); never negative; null if unparseable. */
export function readingAgeSeconds(receivedAt: string | number, nowMs: number): number | null {
  const t = typeof receivedAt === "number" ? receivedAt : Date.parse(receivedAt);
  if (!Number.isFinite(t) || !Number.isFinite(nowMs)) return null;
  return Math.max(0, Math.floor((nowMs - t) / 1000));
}

/** `12 s`, `3 min`, `2 h`. */
export function formatAge(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return "—";
  if (seconds < 90) return `${seconds} s`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
  return `${Math.round(seconds / 3600)} h`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Boxes
// ---------------------------------------------------------------------------------------------------------------------

export type HeatSplitKey = "greenhouse" | "tank" | "dry" | "tower";
export type HeatSplit = {
  /** heat leaving the data centre = q_gh + q_tank_in + q_dry + q_tower (kW). */
  totalKw: number;
  parts: { key: HeatSplitKey; kw: number; fraction: number }[];
};

/** Heat-split bar: where the data centre's heat goes (fractions sum to 1, or all 0 when no heat leaves). */
export function heatSplit(
  r: Pick<ConsoleReading, "q_gh_kw" | "q_tank_in_kw" | "q_dry_kw" | "q_tower_kw">,
): HeatSplit {
  const raw: [HeatSplitKey, number][] = [
    ["greenhouse", r.q_gh_kw],
    ["tank", r.q_tank_in_kw],
    ["dry", r.q_dry_kw],
    ["tower", r.q_tower_kw],
  ];
  const totalKw = raw.reduce((s, [, kw]) => s + Math.max(0, kw), 0);
  return {
    totalKw,
    parts: raw.map(([key, kw]) => ({ key, kw, fraction: totalKw > 0 ? Math.max(0, kw) / totalKw : 0 })),
  };
}

export type ConnectorWidths = {
  gh: number;
  tankIn: number;
  tankOut: number;
  dry: number;
  tower: number;
};

/**
 * Connector line widths (same unit as `maxWidth`), proportional to q_gh, q_tank_in, q_tank_out, q_dry, q_tower. Full scale is
 * `fullScaleKw` (default: the larger of it_kw and the largest flow), so zero flow -> zero width.
 */
export function connectorWidths(
  r: Pick<ConsoleReading, "it_kw" | "q_gh_kw" | "q_tank_in_kw" | "q_tank_out_kw" | "q_dry_kw" | "q_tower_kw">,
  maxWidth = 16,
  fullScaleKw?: number,
): ConnectorWidths {
  const flows = [r.q_gh_kw, r.q_tank_in_kw, r.q_tank_out_kw, r.q_dry_kw, r.q_tower_kw].map((x) => Math.max(0, x));
  const ref = fullScaleKw ?? Math.max(r.it_kw, ...flows);
  const w = (kw: number) => (ref > 0 ? (maxWidth * kw) / ref : 0);
  return { gh: w(flows[0]), tankIn: w(flows[1]), tankOut: w(flows[2]), dry: w(flows[3]), tower: w(flows[4]) };
}

export type TankView = {
  socKwh: number;
  capacityKwh: number;
  /** 0–100. */
  socPct: number;
  chargeKw: number;
  dischargeKw: number;
  state: "charging" | "discharging" | "idle";
};

/** Heat store box; null (box hidden) when the site has no tank (capacity 0 or unknown, e.g. an M1 run). */
export function tankView(
  r: Pick<ConsoleReading, "tank_soc_kwh" | "q_tank_in_kw" | "q_tank_out_kw">,
  siteConfig: unknown,
): TankView | null {
  const cap = siteNum(siteConfig, "tank_capacity_kwh");
  if (cap === null || cap <= 0) return null;
  return {
    socKwh: r.tank_soc_kwh,
    capacityKwh: cap,
    socPct: clamp((100 * r.tank_soc_kwh) / cap, 0, 100),
    chargeKw: r.q_tank_in_kw,
    dischargeKw: r.q_tank_out_kw,
    state: r.q_tank_in_kw > 0 ? "charging" : r.q_tank_out_kw > 0 ? "discharging" : "idle",
  };
}

export const RACKS_TOTAL = 20;

/** ILLUSTRATIVE racks icon row (no rack data exists): lit racks ∝ it_kw / site it_capacity_kw. Must be labelled as illustrative. */
export function racksIllustrative(
  itKw: number,
  itCapacityKw: number | null | undefined,
  totalRacks: number = RACKS_TOTAL,
): { illustrative: true; total: number; lit: number } {
  const frac = typeof itCapacityKw === "number" && itCapacityKw > 0 ? clamp(itKw / itCapacityKw, 0, 1) : 0;
  return { illustrative: true, total: totalRacks, lit: Math.round(frac * totalRacks) };
}

export type DryCoolerView = {
  qDryKw: number;
  /** dry_max from the command in force (else the site's dry_max_kw); null if unknown. */
  limitKw: number | null;
  /** q_dry·DRY_FAN_KWE_PER_KWTH (kW electric); null if the constant is missing. */
  fanKw: number | null;
  /** The dry cooler uses no water — always true (label "no water"). */
  noWater: true;
  /** Fan spin 0–1, ∝ q_dry (relative to the limit; 0 when the limit is unknown). */
  spin: number;
};

export function dryCoolerView(
  r: Pick<ConsoleReading, "q_dry_kw">,
  command: Pick<CommandView, "dryMaxKw"> | null,
  constants: unknown,
  siteConfig?: unknown,
): DryCoolerView {
  const k = constNum(constants, DRY_FAN_KEY);
  const limit = command?.dryMaxKw ?? siteNum(siteConfig, "dry_max_kw");
  return {
    qDryKw: r.q_dry_kw,
    limitKw: limit,
    fanKw: k === null ? null : r.q_dry_kw * k,
    noWater: true,
    spin: limit !== null && limit > 0 ? clamp(r.q_dry_kw / limit, 0, 1) : 0,
  };
}

export type GhView = {
  tempC: number | null;
  /** "sensor offline" when gh_temp_c is null, else null. */
  statusLabel: "sensor offline" | null;
  bandLowC: number | null;
  bandHighC: number | null;
  /** null when the temperature (or band) is unknown. */
  inBand: boolean | null;
  /** heat reused in the greenhouse = q_gh + q_tank_out (kW). */
  reusedKw: number;
  boilerKw: number;
  sunKw: number;
  ventKw: number;
  inBandPct: number;
  /** Plants and growth day are illustrative until the crop model (M3). */
  illustrativeLabel: "illustrative until crop model (M3)";
};

export function ghView(
  r: Pick<
    ConsoleReading,
    "gh_temp_c" | "q_gh_kw" | "q_tank_out_kw" | "q_backup_kw" | "q_sun_kw" | "q_vent_kw" | "comfort_min_cum" | "minutes_cum"
  >,
  siteConfig: unknown,
  constants?: unknown,
): GhView {
  const lo = siteNum(siteConfig, "band_low_c") ?? constNum(constants, "DEFAULT_BAND_LOW_C");
  const hi = siteNum(siteConfig, "band_high_c") ?? constNum(constants, "DEFAULT_BAND_HIGH_C");
  const t = r.gh_temp_c;
  return {
    tempC: t,
    statusLabel: t === null ? "sensor offline" : null,
    bandLowC: lo,
    bandHighC: hi,
    inBand: t === null || lo === null || hi === null ? null : t >= lo && t <= hi,
    reusedKw: r.q_gh_kw + r.q_tank_out_kw,
    boilerKw: r.q_backup_kw,
    sunKw: r.q_sun_kw,
    ventKw: r.q_vent_kw,
    inBandPct: comfortPct(r),
    illustrativeLabel: "illustrative until crop model (M3)",
  };
}

export type ForecastBar = { t: number; tempC: number };

/**
 * Next-12 h temperature bars from `forecast_at(run, sim_time)` rows: ascending by valid_time, one per valid_time,
 * finite temps only, at most 12. `fromMs` (optional) drops hours before the current sim time.
 */
export function forecastNext12h(rows: readonly ForecastRow[], fromMs?: number): ForecastBar[] {
  const byT = new Map<number, number>();
  for (const f of rows) {
    const t = Date.parse(f.valid_time);
    const temp = finite(f.temp_c);
    if (!Number.isFinite(t) || temp === null) continue;
    if (fromMs !== undefined && t < fromMs) continue;
    byT.set(t, temp);
  }
  return [...byT.entries()]
    .sort((a, b) => a[0] - b[0])
    .slice(0, 12)
    .map(([t, tempC]) => ({ t, tempC }));
}

// ---------------------------------------------------------------------------------------------------------------------
// Decision feed and overrides
// ---------------------------------------------------------------------------------------------------------------------

export type FeedItem = {
  id: number;
  simTime: string;
  reason: string;
  kind: "override" | "command";
};

/** Decision feed: command_changed or override_applied, newest first; `limit` = 3 (simple) / 50 (details). */
export function feedItems(decisions: readonly ConsoleDecision[], limit: number = FEED_DETAILS): FeedItem[] {
  return decisions
    .filter((d) => d.command_changed || d.override_applied)
    .sort((a, b) => Date.parse(b.sim_time) - Date.parse(a.sim_time) || b.id - a.id)
    .slice(0, Math.max(0, limit))
    .map((d) => ({
      id: d.id,
      simTime: d.sim_time,
      reason: d.reason,
      kind: d.override_applied ? "override" : "command",
    }));
}

/** `limit` for the feed given the Show-details toggle. */
export function feedLimit(details: boolean): number {
  return details ? FEED_DETAILS : FEED_SIMPLE;
}

/** An override is "pending" until the runner stamps `applied_sim_time`. */
export function overrideState(o: Pick<OverrideRow, "applied_sim_time">): "pending" | "applied" {
  return o.applied_sim_time ? "applied" : "pending";
}

// ---------------------------------------------------------------------------------------------------------------------
// Page data + realtime reducers
// ---------------------------------------------------------------------------------------------------------------------

export type ConsoleData = {
  run: RunRow;
  baseline: BaselineRow | null;
  latest: ConsoleReading | null;
  /** Feed-relevant decisions (command_changed or override_applied), newest 50. */
  decisions: ConsoleDecision[];
  faults: FaultRow[];
  alerts: AlertRow[];
  overrides: OverrideRow[];
  forecast: ForecastRow[];
};

export type RealtimeEvent = {
  table: string;
  eventType: "INSERT" | "UPDATE" | "DELETE" | string;
  /** payload.new */
  new: unknown;
};

function toConsoleDecision(raw: unknown, runId: string): ConsoleDecision | null {
  const r = obj(raw);
  if (!r || r.run_id !== runId) return null;
  const id = finite(r.id);
  if (id === null || typeof r.sim_time !== "string" || !Number.isFinite(Date.parse(r.sim_time))) return null;
  return {
    id,
    run_id: runId,
    sim_time: r.sim_time,
    controller: typeof r.controller === "string" ? r.controller : "",
    command_changed: r.command_changed === true,
    override_applied: r.override_applied === true,
    stale: r.stale === true,
    reason: typeof r.reason === "string" ? r.reason : "",
    reason_codes: Array.isArray(r.reason_codes) ? r.reason_codes.filter((c): c is string => typeof c === "string") : [],
  };
}

const OVERRIDE_PARAMS: readonly string[] = ["heating_setpoint_c", "gh_max_kw", "dry_max_kw"];

function toOverrideRow(raw: unknown, runId: string): OverrideRow | null {
  const r = obj(raw);
  if (!r || r.run_id !== runId) return null;
  const id = finite(r.id);
  const value = finite(r.value);
  if (id === null || value === null) return null;
  if (typeof r.param !== "string" || !OVERRIDE_PARAMS.includes(r.param)) return null;
  return {
    id,
    run_id: runId,
    site_id: typeof r.site_id === "string" ? r.site_id : "",
    param: r.param as OverrideParam,
    value,
    created_by: typeof r.created_by === "string" ? r.created_by : null,
    created_at: typeof r.created_at === "string" ? r.created_at : "",
    applied_sim_time: typeof r.applied_sim_time === "string" ? r.applied_sim_time : null,
    applied_decision_id: finite(r.applied_decision_id),
  };
}

function rowForRun<T extends { id: number }>(raw: unknown, runId: string): T | null {
  const r = obj(raw);
  if (!r || r.run_id !== runId || finite(r.id) === null) return null;
  return r as unknown as T;
}

/**
 * Apply one realtime event to the page data (pure; returns the same object when nothing changed).
 * INSERT: readings (keeps the newest), decisions (feed-relevant only, newest 50), operator_overrides.
 * UPDATE: runs, faults, alerts, operator_overrides. faults/alerts INSERT are upserted too (an injected fault / opened alert
 * arrives as an INSERT). Rows of other runs and unusable payloads are ignored.
 */
export function applyRealtime(data: ConsoleData, ev: RealtimeEvent): ConsoleData {
  const runId = data.run.id;
  const insert = ev.eventType === "INSERT";
  const update = ev.eventType === "UPDATE";
  if (!insert && !update) return data;

  switch (ev.table) {
    case "readings": {
      if (!insert) return data;
      const next = toConsoleReading(ev.new, runId);
      if (!next) return data;
      if (!data.latest) return { ...data, latest: next };
      // newest sim_time wins; on a tie the later arrival wins (mergeReadings semantics); an older late arrival is dropped
      const merged = mergeReadings([data.latest], [next]);
      return merged[merged.length - 1].t === next.t ? { ...data, latest: next } : data;
    }
    case "decisions": {
      if (!insert) return data;
      const d = toConsoleDecision(ev.new, runId);
      if (!d || !(d.command_changed || d.override_applied)) return data;
      return { ...data, decisions: feedItemsRaw(upsertById(data.decisions, [d])) };
    }
    case "operator_overrides": {
      const o = toOverrideRow(ev.new, runId);
      if (!o) return data;
      return { ...data, overrides: upsertById(data.overrides, [o]).sort((a, b) => b.id - a.id) };
    }
    case "runs": {
      if (!update) return data;
      const n = obj(ev.new);
      if (!n || n.id !== runId) return data;
      return { ...data, run: { ...data.run, ...(n as Partial<RunRow>) } };
    }
    case "faults": {
      const f = rowForRun<FaultRow>(ev.new, runId);
      return f ? { ...data, faults: upsertById(data.faults, [f]) } : data;
    }
    case "alerts": {
      const a = rowForRun<AlertRow>(ev.new, runId);
      return a ? { ...data, alerts: upsertById(data.alerts, [a]) } : data;
    }
    default:
      return data;
  }
}

/** Newest-first, capped at FEED_DETAILS (the array the page keeps; `feedItems` re-slices for the simple view). */
function feedItemsRaw(decisions: ConsoleDecision[]): ConsoleDecision[] {
  return [...decisions]
    .sort((a, b) => Date.parse(b.sim_time) - Date.parse(a.sim_time) || b.id - a.id)
    .slice(0, FEED_DETAILS);
}
