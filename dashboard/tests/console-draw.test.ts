import { describe, expect, it } from "vitest";
import { connectorWidths, tankView } from "@/lib/console";
import {
  bandEdgesPct,
  bandMarkerPct,
  connectorLinks,
  fanPeriodSeconds,
  flowPeriodSeconds,
  forecastHeights,
  gaugePct,
  gaugeScale,
  lastHours,
  linkPathH,
  linkPathV,
  sparkAreaPath,
  sparkPath,
  type BoardRects,
} from "@/lib/console-draw";

const H = 3_600_000;

describe("sparkPath", () => {
  it("returns an empty path with fewer than 2 points", () => {
    expect(sparkPath([], 100, 40)).toBe("");
    expect(sparkPath([{ t: 0, v: 5 }], 100, 40)).toBe("");
    expect(sparkAreaPath([{ t: 0, v: 5 }], 100, 40)).toBe("");
  });

  it("returns an empty path when all points share one timestamp or the box has no size", () => {
    expect(sparkPath([{ t: 1, v: 1 }, { t: 1, v: 2 }], 100, 40)).toBe("");
    expect(sparkPath([{ t: 0, v: 1 }, { t: 1, v: 2 }], 0, 40)).toBe("");
  });

  it("ignores non-finite points and spans the full width, zero at the bottom", () => {
    const d = sparkPath(
      [
        { t: 0, v: 0 },
        { t: 1, v: Number.NaN },
        { t: 10, v: 100 },
      ],
      100,
      52,
      { pad: 2 },
    );
    expect(d).toBe("M0,50 L100,2");
  });

  it("sorts by time and keeps a flat zero line inside the box", () => {
    const d = sparkPath(
      [
        { t: 20, v: 0 },
        { t: 0, v: 0 },
      ],
      100,
      40,
    );
    expect(d).toBe("M0,38 L100,38");
  });

  it("area path closes along the bottom", () => {
    const d = sparkAreaPath(
      [
        { t: 0, v: 10 },
        { t: 5, v: 10 },
      ],
      50,
      20,
    );
    expect(d.endsWith("L50,20 L0,20 Z")).toBe(true);
  });

  it("lastHours keeps the trailing window", () => {
    const pts = [0, 10, 20, 30].map((h) => ({ t: h * H, v: h }));
    expect(lastHours(pts, 12).map((p) => p.v)).toEqual([20, 30]);
    expect(lastHours([], 24)).toEqual([]);
  });
});

describe("gauge helpers", () => {
  it("gaugeScale steps through 1/2/5 x 10^n and never goes below 1000 L", () => {
    expect(gaugeScale(0)).toBe(1000);
    expect(gaugeScale(Number.NaN)).toBe(1000);
    expect(gaugeScale(1000)).toBe(1000);
    expect(gaugeScale(1001)).toBe(2000);
    expect(gaugeScale(2001)).toBe(5000);
    expect(gaugeScale(5001)).toBe(10_000);
    expect(gaugeScale(150_000)).toBe(200_000);
  });

  it("gaugePct clamps and tolerates bad input", () => {
    expect(gaugePct(500, 1000)).toBe(50);
    expect(gaugePct(5000, 1000)).toBe(100);
    expect(gaugePct(-5, 1000)).toBe(0);
    expect(gaugePct(null, 1000)).toBe(0);
    expect(gaugePct(5, 0)).toBe(0);
  });

  it("bandMarkerPct is null when unknown and clamped otherwise", () => {
    expect(bandMarkerPct(null, 16, 20)).toBeNull();
    expect(bandMarkerPct(18, null, 20)).toBeNull();
    expect(bandMarkerPct(18, 16, 20)).toBe(50);
    expect(bandMarkerPct(-50, 16, 20)).toBe(0);
    expect(bandMarkerPct(99, 16, 20)).toBe(100);
    expect(bandEdgesPct(16, 20)).toEqual({ left: 100 / 3, right: 100 / 3 });
    expect(bandEdgesPct(null, 20)).toBeNull();
  });

  it("forecastHeights scales to the range and handles flat / empty input", () => {
    expect(forecastHeights([])).toEqual([]);
    expect(forecastHeights([3, 3, 3])).toEqual([55, 55, 55]);
    const h = forecastHeights([-10, 0, 10]);
    expect(h[0]).toBe(8);
    expect(h[2]).toBe(100);
    expect(h[1]).toBeGreaterThan(h[0]);
  });

  it("fan spins faster with more load and stops at zero", () => {
    expect(fanPeriodSeconds(0)).toBeNull();
    const slow = fanPeriodSeconds(0.2)!;
    const fast = fanPeriodSeconds(1)!;
    expect(fast).toBeLessThan(slow);
  });
});

describe("connectors", () => {
  const rects: BoardRects = {
    dc: { l: 150, r: 650, t: 0, b: 600 },
    water: { l: 0, r: 86, t: 0, b: 600 },
    dry: { l: 714, r: 1000, t: 100, b: 160 },
    gh: { l: 714, r: 1000, t: 400, b: 600 },
    tank: { l: 714, r: 1000, t: 200, b: 340 },
  };
  const readingZero = { it_kw: 800, q_gh_kw: 0, q_tank_in_kw: 0, q_tank_out_kw: 0, q_dry_kw: 0, q_tower_kw: 0 };

  it("zero flow -> zero width on every link", () => {
    const w = connectorWidths(readingZero);
    expect(w).toEqual({ gh: 0, tankIn: 0, tankOut: 0, dry: 0, tower: 0 });
    const links = connectorLinks(rects, w, { gh: 0, tankIn: 0, tankOut: 0, dry: 0, tower: 0 });
    expect(links).toHaveLength(5);
    expect(links.every((l) => l.width === 0)).toBe(true);
  });

  it("widths are proportional to flow", () => {
    const r = { it_kw: 800, q_gh_kw: 400, q_tank_in_kw: 100, q_tank_out_kw: 50, q_dry_kw: 200, q_tower_kw: 100 };
    const w = connectorWidths(r, 16);
    const links = connectorLinks(rects, w, { gh: 400, tankIn: 100, tankOut: 50, dry: 200, tower: 100 });
    const by = Object.fromEntries(links.map((l) => [l.key, l.width]));
    expect(by.gh).toBeCloseTo(8);
    expect(by.dry).toBeCloseTo(4);
    expect(by.tankIn).toBeCloseTo(2);
    expect(by.tankOut).toBeCloseTo(1);
    expect(by.tower).toBeCloseTo(2);
  });

  it("omits the tank links when there is no tank box (capacity 0 -> tankView null)", () => {
    expect(tankView({ tank_soc_kwh: 0, q_tank_in_kw: 0, q_tank_out_kw: 0 }, { tank_capacity_kwh: 0 })).toBeNull();
    const links = connectorLinks({ ...rects, tank: null }, connectorWidths(readingZero), {
      gh: 0,
      tankIn: 0,
      tankOut: 0,
      dry: 0,
      tower: 0,
    });
    expect(links.map((l) => l.key).sort()).toEqual(["dry", "gh", "tower"]);
  });

  it("paths start and end on the box edges", () => {
    expect(linkPathH({ x: 0, y: 10 }, { x: 100, y: 50 })).toBe("M0,10 C50,10 50,50 100,50");
    expect(linkPathV({ x: 10, y: 0 }, { x: 50, y: 100 })).toBe("M10,0 C10,50 50,50 50,100");
    const dry = connectorLinks(rects, connectorWidths(readingZero), { gh: 0, tankIn: 0, tankOut: 0, dry: 0, tower: 0 }).find(
      (l) => l.key === "dry",
    )!;
    expect(dry.d.startsWith("M650,130")).toBe(true);
    expect(dry.d.endsWith("714,130")).toBe(true);
  });

  it("flow animation stops at zero flow", () => {
    expect(flowPeriodSeconds(0)).toBeNull();
    expect(flowPeriodSeconds(0.5)).toBeNull();
    expect(flowPeriodSeconds(800)!).toBeLessThan(flowPeriodSeconds(10)!);
  });
});
