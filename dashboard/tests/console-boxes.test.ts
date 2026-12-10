import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  DataCentreBox,
  DryCoolerBox,
  GreenhouseBox,
  HeatStoreBox,
  SiteBox,
  WaterBox,
} from "@/components/console";
import { dryCoolerView, ghView, tankView } from "@/lib/console";

const html = (el: ReturnType<typeof h>) => renderToStaticMarkup(el);

const latest = {
  it_kw: 800, jobs_running: 3, jobs_waiting: 2, q_gh_kw: 400, q_tank_in_kw: 100, q_tank_out_kw: 0, q_dry_kw: 200,
  q_tower_kw: 100, it_kwh_cum: 1000, water_l_cum: 500, gh_temp_c: 18, q_backup_kw: 5, q_sun_kw: 20, q_vent_kw: 1,
  comfort_min_cum: 90, minutes_cum: 100, tank_soc_kwh: 70,
};
const site = { band_low_c: 16, band_high_c: 20, tank_capacity_kwh: 140, dry_max_kw: 600 };

describe("console boxes (static render)", () => {
  it("each box is focusable with its data-panel key", () => {
    const cases: [string, ReturnType<typeof h>][] = [
      ["water", h(WaterBox, { totals: { waterFactor: 2, waterSavedL: 1500, waterWithoutReuseL: 2000 }, latest })],
      ["dc", h(DataCentreBox, { latest, series: [] })],
      ["setup", h(SiteBox, { locationName: "Stockholm", lat: 59.33, lon: 18.07, tOutC: -3, forecast: [] })],
      ["dry", h(DryCoolerBox, { view: dryCoolerView(latest, { dryMaxKw: 600 }, { DRY_FAN_KWE_PER_KWTH: 0.01 }) })],
      ["tank", h(HeatStoreBox, { view: tankView(latest, site) })],
      ["gh", h(GreenhouseBox, { view: ghView(latest, site) })],
    ];
    for (const [key, el] of cases) {
      const out = html(el);
      expect(out).toContain(`data-panel="${key}"`);
      expect(out).toContain('tabindex="0"');
    }
  });

  it("heat store renders nothing at capacity 0", () => {
    expect(html(h(HeatStoreBox, { view: tankView(latest, { tank_capacity_kwh: 0 }) }))).toBe("");
  });

  it("water: info button, saved value, and 'how water use is estimated'", () => {
    const out = html(h(WaterBox, { totals: { waterFactor: 1.99, waterSavedL: 1500, waterWithoutReuseL: 2000 }, latest }));
    expect(out).toContain("How water use is estimated");
    expect(out).toContain("1,500 L");
  });

  it("greenhouse: sensor offline when temperature is null, illustrative label, details gating", () => {
    const view = ghView({ ...latest, gh_temp_c: null }, site);
    const simple = html(h(GreenhouseBox, { view }));
    expect(simple).toContain("sensor offline");
    expect(simple).toContain("illustrative until crop model (M3)");
    expect(simple).not.toContain("vent out");
    expect(html(h(GreenhouseBox, { view, details: true }))).toContain("vent out");
    expect(simple).toContain("400 kW reused"); // q_gh + q_tank_out
  });

  it("data centre: details-only content and illustrative racks label", () => {
    const simple = html(h(DataCentreBox, { latest, series: [], itCapacityKw: 1000 }));
    expect(simple).not.toContain("Heat out");
    expect(simple).not.toContain("illustrative");
    const det = html(h(DataCentreBox, { latest, series: [], itCapacityKw: 1000, details: true }));
    expect(det).toContain("Heat out");
    expect(det).toContain("illustrative");
  });

  it("dry cooler says no water and has no fan spin at zero load", () => {
    const view = dryCoolerView({ q_dry_kw: 0 }, { dryMaxKw: 600 }, {});
    const out = html(h(DryCoolerBox, { view }));
    expect(out).toContain("no water");
    expect(out).toContain('data-spin-period=""');
  });
});
