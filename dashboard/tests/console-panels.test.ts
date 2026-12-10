import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SidePanel } from "@/components/console";
import {
  PANEL_BUCKET_MIN,
  PANEL_SERIES,
  PANEL_SPAN_H,
  assumptionsText,
  canOpenPanel,
  chartData,
  layoutRefLabels,
  panelStats,
  type SeriesRow,
} from "@/lib/console-panels";

function noOverlap(pos: number[], gap: number) {
  const s = [...pos].sort((a, b) => a - b);
  for (let i = 1; i < s.length; i++) expect(s[i] - s[i - 1]).toBeGreaterThanOrEqual(gap - 1e-9);
}

describe("layoutRefLabels (fix C)", () => {
  it("stockholm band values never overlap and stay inside the plot", () => {
    for (const h of [120, 208, 300]) {
      const pos = layoutRefLabels([16, 17, 20, 25], h, 16);
      expect(pos).toHaveLength(4);
      noOverlap(pos, 16);
      for (const p of pos) {
        expect(p).toBeGreaterThanOrEqual(0);
        expect(p).toBeLessThanOrEqual(h);
      }
      // higher value is higher on screen (smaller y)
      expect(pos[3]).toBeLessThan(pos[2]);
      expect(pos[2]).toBeLessThan(pos[1]);
      expect(pos[1]).toBeLessThan(pos[0]);
    }
  });

  it("equal values are spread apart", () => {
    noOverlap(layoutRefLabels([18, 18, 18, 18], 208, 16), 16);
    noOverlap(layoutRefLabels([20, 20], 100, 14), 14);
  });

  it("works with a wider axis domain and keeps input order", () => {
    const pos = layoutRefLabels([16, 17], 208, 16, [10, 30]);
    expect(pos[1]).toBeLessThan(pos[0]);
    noOverlap(pos, 16);
  });

  it("edge cases", () => {
    expect(layoutRefLabels([], 100, 10)).toEqual([]);
    expect(layoutRefLabels([5], 100, 10)).toHaveLength(1);
    // physically impossible: still evenly spread, ordered
    const p = layoutRefLabels([1, 2, 3], 10, 20);
    expect(p[2]).toBeLessThan(p[1]);
    expect(p[1]).toBeLessThan(p[0]);
  });

  it("pushes labels at the bottom edge back up", () => {
    const pos = layoutRefLabels([10, 10.1, 10.2, 30], 100, 20);
    noOverlap(pos, 20);
    expect(Math.max(...pos)).toBeLessThanOrEqual(100);
  });
});

const rows = (n = 4): SeriesRow[] =>
  Array.from({ length: n }, (_, i) => ({
    bucket: new Date(Date.UTC(2024, 0, 1, 0, i * 5)).toISOString(),
    it_kw: 100 + i * 100,
    inference_kw: 50,
    training_kw: 50 + i * 100,
    q_dry_kw: 60,
    gh_temp_c: 18 + i,
    gh_temp_min_c: 17 + i,
    gh_temp_max_c: 19 + i,
    t_out_c: -5,
    sw_wm2: 0,
    tank_soc_kwh: 10 * i,
    it_kwh_cum: 10 * i,
    water_l_cum: 5 * i,
  }));

describe("panelStats", () => {
  it("min/mean/max per series", () => {
    const st = panelStats("dc", rows());
    const it = st.series.find((s) => s.key === "it_kw")!;
    expect([it.min, it.mean, it.max]).toEqual([100, 250, 400]);
    expect(st.totals[0]).toEqual({ label: "IT energy in window", value: 30, unit: "kWh" });
  });

  it("water totals use the water factor", () => {
    const st = panelStats("water", rows(), { waterFactor: 2 });
    expect(st.totals.map((t) => t.value)).toEqual([15, 60, 45]);
    const noReuse = st.series.find((s) => s.key === "water_no_reuse_l")!;
    expect(noReuse.max).toBe(60);
    expect(panelStats("water", rows()).totals[2].value).toBeNull();
  });

  it("dry total integrates kW over bucket hours; tank is net SoC change; gh is time in band", () => {
    expect(panelStats("dry", rows()).totals[0].value).toBeCloseTo((4 * 60 * 5) / 60);
    expect(panelStats("tank", rows()).totals[0].value).toBe(30);
    expect(panelStats("gh", rows(), { bandLowC: 16, bandHighC: 20 }).totals[0].value).toBe(75);
    expect(panelStats("gh", rows()).totals[0].value).toBeNull();
  });

  it("empty rows / nulls give nulls, not NaN", () => {
    const st = panelStats("dc", []);
    expect(st.series.every((s) => s.min === null && s.mean === null && s.max === null)).toBe(true);
    const r = rows();
    r[1].it_kw = null;
    expect(panelStats("dc", r).series[0].mean).toBeCloseTo(800 / 3);
  });

  it("each panel plots the series the task names", () => {
    expect(PANEL_SERIES.dc.map((s) => s.key)).toEqual(["it_kw", "inference_kw", "training_kw"]);
    expect(PANEL_SERIES.setup.map((s) => s.key)).toEqual(["t_out_c", "sw_wm2"]);
    expect(PANEL_SERIES.dry.map((s) => s.key)).toEqual(["q_dry_kw"]);
    expect(PANEL_SERIES.tank.map((s) => s.key)).toEqual(["tank_soc_kwh"]);
    expect(PANEL_SERIES.gh.map((s) => s.key)).toEqual(["gh_temp_min_c", "gh_temp_max_c"]);
    expect(PANEL_SERIES.water.map((s) => s.key)).toEqual(["water_l_cum", "water_no_reuse_l"]);
  });

  it("chartData derives the no-reuse line and keeps nulls", () => {
    const r = rows(2);
    r[1].gh_temp_c = null;
    const d = chartData(r, 2);
    expect(d[1].water_no_reuse_l).toBe(20);
    expect(d[1].gh_temp_c).toBeNull();
    expect(chartData(r, null)[1].water_no_reuse_l).toBeNull();
  });
});

describe("assumptionsText", () => {
  const constants = {
    WATER_FACTOR_L_PER_KWH: 1.9908,
    BOILER_EFFICIENCY: 0.9,
    GAS_CO2_KG_PER_KWH: 0.202,
    GRID_CO2_KG_PER_KWH: 0.045,
  };
  it("water shows WF to 2 dp", () => {
    expect(assumptionsText("water", constants).join(" ")).toContain("1.99 L");
  });
  it("gh shows efficiency and CO2 factors labelled estimate", () => {
    const t = assumptionsText("gh", constants);
    expect(t.join("\n")).toContain("0.90");
    expect(t.find((l) => l.includes("Gas CO₂"))).toMatch(/0\.202 kg\/kWh \(estimate\)/);
    expect(t.find((l) => l.includes("Grid CO₂"))).toMatch(/0\.045 kg\/kWh \(estimate\)/);
  });
  it("tank values come from site_config", () => {
    const t = assumptionsText("tank", constants, { tank_capacity_kwh: 5232.5, tank_max_kw: 900 }).join(" ");
    expect(t).toContain("5233 kWh");
    expect(t).toContain("900 kW");
  });
  it("missing constants say unknown", () => {
    expect(assumptionsText("water", {}).join(" ")).toContain("unknown");
  });
  it("every panel has text", () => {
    for (const k of ["water", "dc", "setup", "dry", "tank", "gh"] as const) expect(assumptionsText(k, constants, {}).length).toBeGreaterThan(0);
  });
});

describe("SidePanel", () => {
  const base = { runId: "r", simNowMs: Date.UTC(2024, 0, 3), active: true, constants: {}, onClose: () => {} };
  it("the 48 h / 5 min window is what ARCH says (576 rows)", () => {
    expect((PANEL_SPAN_H * 60) / PANEL_BUCKET_MIN).toBe(576);
  });
  it("heat store is openable only with a tank", () => {
    expect(canOpenPanel("tank", { tank_capacity_kwh: 0 })).toBe(false);
    expect(canOpenPanel("tank", {})).toBe(false);
    expect(canOpenPanel("tank", { tank_capacity_kwh: 140 })).toBe(true);
    expect(canOpenPanel("gh", {})).toBe(true);
    expect(renderToStaticMarkup(h(SidePanel, { ...base, panel: "tank", siteConfig: { tank_capacity_kwh: 0 } }))).toBe("");
  });
  it("renders closed as nothing, and open with loading state, close controls and assumptions", () => {
    expect(renderToStaticMarkup(h(SidePanel, { ...base, panel: null, siteConfig: {} }))).toBe("");
    const out = renderToStaticMarkup(h(SidePanel, { ...base, panel: "gh", siteConfig: {} }));
    expect(out).toContain('role="dialog"');
    expect(out).toContain("Loading…");
    expect(out).toContain('aria-label="Close panel"');
    expect(out).toContain("Assumptions");
  });
});
