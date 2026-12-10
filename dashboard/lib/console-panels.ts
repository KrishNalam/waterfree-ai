/**
 * Pure helpers for the console side panels (ARCH "Console" row "Side panels"): series definitions per panel, stats,
 * assumptions text and the reference-line label layout (fix C). No React, no I/O.
 */
export type PanelKey = "water" | "dc" | "setup" | "dry" | "tank" | "gh";

export const PANEL_KEYS: readonly PanelKey[] = ["water", "dc", "setup", "dry", "tank", "gh"];

/** Window and bucket the panels ask `readings_series` for: 48 h in 5 min buckets = 576 rows. */
export const PANEL_SPAN_H = 48;
export const PANEL_BUCKET_MIN = 5;
export const PANEL_REFETCH_MS = 30_000;

export const PANEL_TITLES: Record<PanelKey, string> = {
  water: "Water",
  dc: "Data centre",
  setup: "Site & weather",
  dry: "Dry cooler",
  tank: "Heat store",
  gh: "Greenhouse",
};

/** One `readings_series` row; the DB returns nulls for empty buckets / dropped-out sensors. */
export type SeriesRow = {
  bucket: string;
  n?: number | null;
  it_kw?: number | null;
  inference_kw?: number | null;
  training_kw?: number | null;
  q_dry_kw?: number | null;
  gh_temp_c?: number | null;
  gh_temp_min_c?: number | null;
  gh_temp_max_c?: number | null;
  t_out_c?: number | null;
  sw_wm2?: number | null;
  tank_soc_kwh?: number | null;
  it_kwh_cum?: number | null;
  water_l_cum?: number | null;
  [k: string]: unknown;
};

function finite(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function cfgNum(o: unknown, key: string): number | null {
  return o && typeof o === "object" ? finite((o as Record<string, unknown>)[key]) : null;
}

/** The heat store panel is only openable when the site has a tank (capacity > 0). */
export function canOpenPanel(key: PanelKey, siteConfig: unknown): boolean {
  if (key !== "tank") return true;
  const cap = cfgNum(siteConfig, "tank_capacity_kwh");
  return cap !== null && cap > 0;
}

// ---------------------------------------------------------------------------------------------------------------------
// Series per panel
// ---------------------------------------------------------------------------------------------------------------------

export type SeriesDef = {
  /** Chart data key (a column of the row, or a derived key, see `chartData`). */
  key: string;
  label: string;
  unit: string;
  color: string;
};

// Okabe–Ito colour-blind-safe hues.
const BLUE = "#0072B2";
const GREEN = "#009E73";
const ORANGE = "#E69F00";
const SKY = "#56B4E9";
const VERMILION = "#D55E00";

export const PANEL_SERIES: Record<PanelKey, SeriesDef[]> = {
  water: [
    { key: "water_l_cum", label: "Water used", unit: "L", color: BLUE },
    { key: "water_no_reuse_l", label: "Without heat reuse (IT kWh × WF)", unit: "L", color: VERMILION },
  ],
  dc: [
    { key: "it_kw", label: "IT load", unit: "kW", color: BLUE },
    { key: "inference_kw", label: "Inference", unit: "kW", color: GREEN },
    { key: "training_kw", label: "Training", unit: "kW", color: ORANGE },
  ],
  setup: [
    { key: "t_out_c", label: "Outside temperature", unit: "°C", color: SKY },
    { key: "sw_wm2", label: "Shortwave radiation", unit: "W/m²", color: ORANGE },
  ],
  dry: [{ key: "q_dry_kw", label: "Dry-cooler heat", unit: "kW", color: ORANGE }],
  tank: [{ key: "tank_soc_kwh", label: "Stored heat", unit: "kWh", color: VERMILION }],
  gh: [
    { key: "gh_temp_min_c", label: "Greenhouse min", unit: "°C", color: GREEN },
    { key: "gh_temp_max_c", label: "Greenhouse max", unit: "°C", color: GREEN },
  ],
};

/** One chart point: `t` = bucket epoch ms, plus the row's numbers (null kept as null) and `water_no_reuse_l`. */
export type ChartRow = { t: number } & Record<string, number | null>;

/** Rows -> chart points; unparseable buckets dropped. `waterFactor` (L/kWh) derives the "without reuse" line. */
export function chartData(rows: readonly SeriesRow[], waterFactor: number | null): ChartRow[] {
  const out: ChartRow[] = [];
  for (const r of rows) {
    const t = Date.parse(r.bucket);
    if (!Number.isFinite(t)) continue;
    const p: ChartRow = { t } as ChartRow;
    for (const [k, v] of Object.entries(r)) if (k !== "bucket") p[k] = finite(v);
    const it = finite(r.it_kwh_cum);
    p.water_no_reuse_l = it !== null && waterFactor !== null ? it * waterFactor : null;
    out.push(p);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Stats
// ---------------------------------------------------------------------------------------------------------------------

export type SeriesStat = {
  key: string;
  label: string;
  unit: string;
  min: number | null;
  mean: number | null;
  max: number | null;
};

export type TotalStat = { label: string; value: number | null; unit: string };

export type PanelStats = { series: SeriesStat[]; totals: TotalStat[] };

export type StatsOptions = {
  /** L per kWh of IT heat (runs.constants WATER_FACTOR_L_PER_KWH). */
  waterFactor?: number | null;
  bandLowC?: number | null;
  bandHighC?: number | null;
};

function values(rows: readonly SeriesRow[], key: string): number[] {
  const out: number[] = [];
  for (const r of rows) {
    const v = finite(r[key]);
    if (v !== null) out.push(v);
  }
  return out;
}

function summarise(vs: number[]): { min: number | null; mean: number | null; max: number | null } {
  if (vs.length === 0) return { min: null, mean: null, max: null };
  let lo = vs[0];
  let hi = vs[0];
  let sum = 0;
  for (const v of vs) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
    sum += v;
  }
  return { min: lo, mean: sum / vs.length, max: hi };
}

/** Last minus first finite value of a cumulative column (null when fewer than 2 values). */
function delta(rows: readonly SeriesRow[], key: string): number | null {
  const vs = values(rows, key);
  return vs.length >= 2 ? vs[vs.length - 1] - vs[0] : null;
}

/** Bucket width in hours from the rows' own spacing (median gap); falls back to the panel bucket. */
function bucketHours(rows: readonly SeriesRow[]): number {
  const ts = rows.map((r) => Date.parse(r.bucket)).filter(Number.isFinite);
  const gaps: number[] = [];
  for (let i = 1; i < ts.length; i++) gaps.push(ts[i] - ts[i - 1]);
  gaps.sort((a, b) => a - b);
  const med = gaps.length ? gaps[Math.floor(gaps.length / 2)] : PANEL_BUCKET_MIN * 60_000;
  return med / 3_600_000;
}

/** Heat energy (kWh) of a kW column: Σ kW × bucket hours over finite buckets. */
function energyKwh(rows: readonly SeriesRow[], key: string): number | null {
  const vs = values(rows, key);
  if (vs.length === 0) return null;
  return vs.reduce((a, b) => a + b, 0) * bucketHours(rows);
}

/** min / mean / max per plotted series and the window totals for one panel. Empty rows -> all null. */
export function panelStats(key: PanelKey, rows: readonly SeriesRow[], opts: StatsOptions = {}): PanelStats {
  const wf = opts.waterFactor ?? null;
  const series: SeriesStat[] = PANEL_SERIES[key].map((d) => {
    const vs =
      d.key === "water_no_reuse_l"
        ? wf === null
          ? []
          : values(rows, "it_kwh_cum").map((v) => v * wf)
        : values(rows, d.key);
    return { key: d.key, label: d.label, unit: d.unit, ...summarise(vs) };
  });

  const totals: TotalStat[] = [];
  switch (key) {
    case "water": {
      const used = delta(rows, "water_l_cum");
      const it = delta(rows, "it_kwh_cum");
      const without = it !== null && wf !== null ? it * wf : null;
      totals.push({ label: "Water used in window", value: used, unit: "L" });
      totals.push({ label: "Without heat reuse", value: without, unit: "L" });
      totals.push({ label: "Water saved", value: used !== null && without !== null ? without - used : null, unit: "L" });
      break;
    }
    case "dc":
      totals.push({ label: "IT energy in window", value: delta(rows, "it_kwh_cum"), unit: "kWh" });
      break;
    case "dry":
      totals.push({ label: "Heat rejected in window", value: energyKwh(rows, "q_dry_kw"), unit: "kWh" });
      break;
    case "tank": {
      const soc = values(rows, "tank_soc_kwh");
      totals.push({ label: "Net change in window", value: soc.length >= 2 ? soc[soc.length - 1] - soc[0] : null, unit: "kWh" });
      break;
    }
    case "gh": {
      const lo = opts.bandLowC ?? null;
      const hi = opts.bandHighC ?? null;
      const temps = values(rows, "gh_temp_c");
      const inBand =
        lo !== null && hi !== null && temps.length > 0
          ? (100 * temps.filter((t) => t >= lo && t <= hi).length) / temps.length
          : null;
      totals.push({ label: "Time in band (bucket means)", value: inBand, unit: "%" });
      break;
    }
    case "setup":
      break;
  }
  return { series, totals };
}

// ---------------------------------------------------------------------------------------------------------------------
// Assumptions text
// ---------------------------------------------------------------------------------------------------------------------

function fixed(v: number | null, dp: number): string {
  return v === null ? "unknown" : v.toFixed(dp);
}

/**
 * Plain-language assumptions behind a panel, from `runs.constants` (and `runs.site_config` for the heat store). One string
 * per line. CO₂ factors are labelled estimates; the water factor is shown to 2 dp.
 */
export function assumptionsText(key: PanelKey, constants: unknown, siteConfig?: unknown): string[] {
  const wf = cfgNum(constants, "WATER_FACTOR_L_PER_KWH");
  const eff = cfgNum(constants, "BOILER_EFFICIENCY");
  const gas = cfgNum(constants, "GAS_CO2_KG_PER_KWH");
  const grid = cfgNum(constants, "GRID_CO2_KG_PER_KWH");
  switch (key) {
    case "water":
      return [
        `Water factor (WF): ${fixed(wf, 2)} L of cooling-tower water per kWh of IT heat (evaporation plus blowdown at 5 cycles of concentration).`,
        "Water saved = IT energy × WF − water the tower actually used.",
        "Heat sent to the greenhouse, the heat store or the dry cooler needs no tower water.",
      ];
    case "dc":
      return [
        "All IT power becomes heat; the loop captures it at a fixed 45 °C.",
        "Inference follows a synthetic daily curve with seeded noise; training jobs arrive randomly and may be deferred.",
        "The rack row in the box is illustrative: it scales with IT load, there is no per-rack data.",
      ];
    case "setup":
      return [
        "Weather is the scenario's historical data for the chosen location and season; the forecast adds seeded error that grows with lead time.",
        `Grid CO₂ factor: ${fixed(grid, 3)} kg/kWh (estimate).`,
      ];
    case "dry":
      return [
        "The dry cooler rejects heat without water while the outside temperature is at least 5 K below the 45 °C loop.",
        "Its capacity shrinks as the outside air warms; fans use a small share of the heat moved.",
      ];
    case "tank": {
      const cap = cfgNum(siteConfig, "tank_capacity_kwh");
      const max = cfgNum(siteConfig, "tank_max_kw");
      return [
        `Tank capacity: ${cap === null ? "unknown" : Math.round(cap)} kWh; charge and discharge limit ${max === null ? "unknown" : Math.round(max)} kW (from this site's configuration).`,
        "The store starts empty and loses a small fraction of its heat every hour.",
      ];
    }
    case "gh":
      return [
        `Backup boiler efficiency: ${fixed(eff, 2)} (gas heat in per heat out).`,
        `Gas CO₂ factor: ${fixed(gas, 3)} kg/kWh (estimate).`,
        `Grid CO₂ factor: ${fixed(grid, 3)} kg/kWh (estimate).`,
        "Greenhouse thermal mass, plants and growth are simplified; plants and growth day in the box are illustrative until the crop model (M3).",
      ];
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Fix C: reference-line label layout
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Vertical label positions (px from the top, label centre) for horizontal reference lines, so that no two labels are
 * closer than `minGapPx`. Values map linearly onto `heightPx` (largest value at the top; pass `domain` when the chart's
 * y-axis is wider than the values). Labels are pushed apart from their ideal position, keeping their order (ties keep input
 * order), then shifted back inside [0, heightPx]. Returns positions in the input order. If the labels cannot fit at all
 * (n·gap > height) they are spaced evenly at `heightPx / (n-1)` instead — never overlapping beyond that physical limit.
 */
export function layoutRefLabels(
  values: readonly number[],
  heightPx: number,
  minGapPx: number,
  domain?: readonly [number, number],
): number[] {
  const n = values.length;
  if (n === 0) return [];
  const lo = domain ? Math.min(domain[0], domain[1]) : Math.min(...values);
  const hi = domain ? Math.max(domain[0], domain[1]) : Math.max(...values);
  const span = hi - lo;
  const ideal = values.map((v) => (span > 0 ? ((hi - v) / span) * heightPx : heightPx / 2));
  const order = values.map((_, i) => i).sort((a, b) => ideal[a] - ideal[b] || a - b);
  const pos = order.map((i) => ideal[i]);
  if (n === 1) return [Math.min(heightPx, Math.max(0, pos[0]))];
  if ((n - 1) * minGapPx > heightPx) {
    const out = new Array<number>(n);
    order.forEach((idx, rank) => (out[idx] = (rank * heightPx) / (n - 1)));
    return out;
  }
  // Push down, then shift back up if the last label ran off the bottom; repeat the clamp from the top.
  pos[0] = Math.max(0, pos[0]);
  for (let k = 1; k < n; k++) pos[k] = Math.max(pos[k], pos[k - 1] + minGapPx);
  if (pos[n - 1] > heightPx) {
    pos[n - 1] = heightPx;
    for (let k = n - 2; k >= 0; k--) pos[k] = Math.min(pos[k], pos[k + 1] - minGapPx);
  }
  const out = new Array<number>(n);
  order.forEach((idx, rank) => (out[idx] = pos[rank]));
  return out;
}
