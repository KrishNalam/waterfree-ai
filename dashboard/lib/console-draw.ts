/**
 * Pure drawing helpers for the console boxes (SVG path / width math, sparkline path, gauge scales). No React, no I/O.
 * Data shaping stays in `lib/console.ts`; this file only turns already-computed numbers into geometry.
 */
import type { ConnectorWidths } from "@/lib/console";

function finite(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

const r2 = (n: number) => Math.round(n * 100) / 100;

// ---------------------------------------------------------------------------------------------------------------------
// Sparkline
// ---------------------------------------------------------------------------------------------------------------------

export type SparkPoint = { t: number; v: number };

export type SparkOptions = {
  /** y-axis floor / ceiling; default 0 and the data maximum (so a load curve always starts at zero). */
  min?: number;
  max?: number;
  /** inner padding in px (top/bottom keep the stroke inside the box). */
  pad?: number;
};

/** Sorted, finite-only copy of the points, ascending by t, one per t (later wins). */
function cleanPoints(points: readonly SparkPoint[]): SparkPoint[] {
  const byT = new Map<number, number>();
  for (const p of points) if (finite(p.t) && finite(p.v)) byT.set(p.t, p.v);
  return [...byT.entries()].sort((a, b) => a[0] - b[0]).map(([t, v]) => ({ t, v }));
}

function sparkCoords(points: readonly SparkPoint[], w: number, h: number, opts: SparkOptions): [number, number][] {
  const pts = cleanPoints(points);
  if (pts.length < 2 || !(w > 0) || !(h > 0)) return [];
  const pad = opts.pad ?? 2;
  const t0 = pts[0].t;
  const span = pts[pts.length - 1].t - t0;
  if (!(span > 0)) return [];
  const lo = opts.min ?? 0;
  const dataMax = Math.max(...pts.map((p) => p.v));
  let hi = opts.max ?? dataMax;
  if (!(hi > lo)) hi = lo + 1; // flat zero line: avoid a zero-height scale
  const innerH = Math.max(0, h - 2 * pad);
  return pts.map((p) => [
    r2(((p.t - t0) / span) * w),
    r2(pad + innerH * (1 - clamp((p.v - lo) / (hi - lo), 0, 1))),
  ]);
}

/** SVG polyline path `M x,y L x,y …` for a load sparkline; "" with fewer than 2 usable points (or a zero time span). */
export function sparkPath(points: readonly SparkPoint[], w: number, h: number, opts: SparkOptions = {}): string {
  const c = sparkCoords(points, w, h, opts);
  return c.length < 2 ? "" : c.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x},${y}`).join(" ");
}

/** Closed area under the sparkline (for a fill); "" with fewer than 2 usable points. */
export function sparkAreaPath(points: readonly SparkPoint[], w: number, h: number, opts: SparkOptions = {}): string {
  const c = sparkCoords(points, w, h, opts);
  if (c.length < 2) return "";
  const line = c.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x},${y}`).join(" ");
  return `${line} L${c[c.length - 1][0]},${h} L${c[0][0]},${h} Z`;
}

/** The last `hours` of points relative to the newest point's time (input need not be sorted). */
export function lastHours(points: readonly SparkPoint[], hours: number): SparkPoint[] {
  const pts = cleanPoints(points);
  if (pts.length === 0) return [];
  const from = pts[pts.length - 1].t - hours * 3_600_000;
  return pts.filter((p) => p.t >= from);
}

// ---------------------------------------------------------------------------------------------------------------------
// Water gauge
// ---------------------------------------------------------------------------------------------------------------------

/** Smallest 1/2/5·10ⁿ at or above `maxL` (min 1000 L): a stable gauge scale that only steps when the data outgrows it. */
export function gaugeScale(maxL: number): number {
  if (!finite(maxL) || maxL <= 1000) return 1000;
  const exp = Math.floor(Math.log10(maxL));
  const base = 10 ** exp;
  for (const m of [1, 2, 5, 10]) if (m * base >= maxL) return m * base;
  return 10 * base;
}

/** Percent of the gauge height (0–100) for `litres` on `scale`; 0 for unusable input. */
export function gaugePct(litres: number | null | undefined, scale: number): number {
  if (!finite(litres) || !(scale > 0)) return 0;
  return clamp((100 * litres) / scale, 0, 100);
}

// ---------------------------------------------------------------------------------------------------------------------
// Small gauges / bars
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Position (0–100 %) of the greenhouse temperature marker on a gauge spanning the band plus `marginC` °C each side.
 * null when the temperature or band is unknown.
 */
export function bandMarkerPct(
  tempC: number | null,
  bandLowC: number | null,
  bandHighC: number | null,
  marginC = 4,
): number | null {
  if (tempC === null || bandLowC === null || bandHighC === null) return null;
  const lo = bandLowC - marginC;
  const hi = bandHighC + marginC;
  return hi > lo ? clamp((100 * (tempC - lo)) / (hi - lo), 0, 100) : null;
}

/** Left/right edges (0–100 %) of the band on the same gauge as `bandMarkerPct`. */
export function bandEdgesPct(bandLowC: number | null, bandHighC: number | null, marginC = 4): { left: number; right: number } | null {
  if (bandLowC === null || bandHighC === null) return null;
  const lo = bandLowC - marginC;
  const hi = bandHighC + marginC;
  if (!(hi > lo)) return null;
  // CSS-style insets: `left` from the left edge, `right` from the right edge (both = margin share of the gauge span)
  const inset = (100 * marginC) / (hi - lo);
  return { left: inset, right: inset };
}

/** Bar heights (percent of the box, 0–100) for the forecast bars; the coldest hour is the shortest, never below `minPct`. */
export function forecastHeights(temps: readonly number[], minPct = 8): number[] {
  const t = temps.filter(finite);
  if (t.length === 0) return [];
  const lo = Math.min(...t);
  const hi = Math.max(...t);
  if (hi === lo) return t.map(() => 55);
  return t.map((v) => minPct + ((100 - minPct) * (v - lo)) / (hi - lo));
}

/** Duration (s) of one fan revolution for `spin` ∈ [0,1]; null when the fan is stopped. 0.6 s at full speed, 6 s at the slowest visible spin. */
export function fanPeriodSeconds(spin: number): number | null {
  if (!finite(spin) || spin <= 0.01) return null;
  return r2(0.6 + (1 - clamp(spin, 0, 1)) * 5.4);
}

// ---------------------------------------------------------------------------------------------------------------------
// Connectors
// ---------------------------------------------------------------------------------------------------------------------

export type Pt = { x: number; y: number };
export type Rect = { l: number; r: number; t: number; b: number };

/** Cubic path leaving `a` and entering `b` horizontally (mockup style). */
export function linkPathH(a: Pt, b: Pt): string {
  const mx = r2((a.x + b.x) / 2);
  return `M${r2(a.x)},${r2(a.y)} C${mx},${r2(a.y)} ${mx},${r2(b.y)} ${r2(b.x)},${r2(b.y)}`;
}

/** Cubic path leaving `a` and entering `b` vertically (for a box directly above / below another). */
export function linkPathV(a: Pt, b: Pt): string {
  const my = r2((a.y + b.y) / 2);
  return `M${r2(a.x)},${r2(a.y)} C${r2(a.x)},${my} ${r2(b.x)},${my} ${r2(b.x)},${r2(b.y)}`;
}

export type LinkKey = "gh" | "tankIn" | "tankOut" | "dry" | "tower";

/** Box rectangles in board coordinates; `tank` is absent when the heat store is hidden. */
export type BoardRects = { dc: Rect; water: Rect; dry: Rect; gh: Rect; tank?: Rect | null };

export type ConnectorFlowsKw = { gh: number; tankIn: number; tankOut: number; dry: number; tower: number };

export type ConnectorLink = {
  key: LinkKey;
  d: string;
  /** stroke width (px); 0 = no flow (the line is not drawn). */
  width: number;
  kw: number;
  labelX: number;
  labelY: number;
};

const cy = (r: Rect) => (r.t + r.b) / 2;
const cx = (r: Rect) => (r.l + r.r) / 2;

/**
 * Connector geometry: data centre -> dry cooler / greenhouse / heat store (right side), data centre -> water gauge (left),
 * heat store -> greenhouse (discharge). `widths` comes from `connectorWidths` (zero flow -> width 0 -> not drawn).
 * Links whose boxes are missing (no tank) are omitted. Pure: same rects + widths -> same output.
 */
export function connectorLinks(rects: BoardRects, widths: ConnectorWidths, flows: ConnectorFlowsKw): ConnectorLink[] {
  const { dc, water, dry, gh, tank } = rects;
  const out: ConnectorLink[] = [
    {
      key: "dry",
      d: linkPathH({ x: dc.r, y: cy(dry) }, { x: dry.l, y: cy(dry) }),
      width: widths.dry,
      kw: flows.dry,
      labelX: (dc.r + dry.l) / 2,
      labelY: cy(dry) - 10,
    },
    {
      key: "gh",
      d: linkPathH({ x: dc.r, y: cy(gh) }, { x: gh.l, y: cy(gh) }),
      width: widths.gh,
      kw: flows.gh,
      labelX: (dc.r + gh.l) / 2,
      labelY: cy(gh) - 12,
    },
    {
      key: "tower",
      // tower right of the data centre (flow layout) or on its left (legacy rail)
      ...(water.l >= dc.r
        ? { d: linkPathH({ x: dc.r, y: cy(water) }, { x: water.l, y: cy(water) }), labelX: (dc.r + water.l) / 2, labelY: cy(water) - 12 }
        : {
            d: linkPathH({ x: dc.l, y: dc.t + (dc.b - dc.t) / 2 }, { x: water.r, y: dc.t + (dc.b - dc.t) / 2 }),
            labelX: (dc.l + water.r) / 2,
            labelY: dc.t + (dc.b - dc.t) / 2 - 12,
          }),
      width: widths.tower,
      kw: flows.tower,
    },
  ];
  if (tank) {
    out.push({
      key: "tankIn",
      d: linkPathH({ x: dc.r, y: cy(tank) }, { x: tank.l, y: cy(tank) }),
      width: widths.tankIn,
      kw: flows.tankIn,
      labelX: (dc.r + tank.l) / 2,
      labelY: cy(tank) - 10,
    });
    // discharge: tank -> greenhouse, vertical when the greenhouse is below the tank, else sideways
    const below = gh.t >= tank.b;
    out.push({
      key: "tankOut",
      d: below
        ? linkPathV({ x: cx(tank) + (tank.r - tank.l) * 0.25, y: tank.b }, { x: cx(gh) + (gh.r - gh.l) * 0.25, y: gh.t })
        : linkPathH({ x: tank.l, y: tank.b - 8 }, { x: gh.l, y: cy(gh) + 8 }),
      width: widths.tankOut,
      kw: flows.tankOut,
      labelX: below ? cx(tank) + (tank.r - tank.l) * 0.25 + 36 : tank.l - 24,
      labelY: below ? (tank.b + gh.t) / 2 : (tank.b + cy(gh)) / 2,
    });
  }
  return out;
}

/** Dash-flow animation duration (s) for a link: faster with more flow; null when there is no flow. */
export function flowPeriodSeconds(kw: number): number | null {
  if (!finite(kw) || kw < 1) return null;
  return r2(clamp(2.4 - kw / 400, 0.5, 2.4));
}
