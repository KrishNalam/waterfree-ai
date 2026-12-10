import { formatKwh } from "@/lib/metrics";
import { describe, expect, it } from "vitest";
import {
  anyActive,
  commonMinute,
  comparisonState,
  computeDeltas,
  formatKg,
  formatPct,
  formatSimMinute,
  kwh,
  litres,
  loadGroupSummaries,
  parseRunSummary,
  pickGroupRuns,
  signed,
  type RunSummary,
} from "@/lib/compare";

const WF = 1.991;
const CO2 = 0.2;

function summary(over: Partial<RunSummary> & { controller: string }): RunSummary {
  return {
    run_id: `run-${over.controller}`,
    status: "finished",
    minutes: 129600,
    energy_kwh: { it: 79110, greenhouse: 0, dry_cooler: 0, tower: 0, backup_heat: 0 },
    gas_kwh: 0,
    co2_gas_kg_estimate: 0,
    water_l: { tower: 0, baseline_equivalent: 157509, saved_total: 0, saved_greenhouse: 0, saved_dry_cooler: 0 },
    aux_electricity_kwh: { gh_pump: 0, dry_fan: 0, tower_fan: 0, total: 0 },
    comfort: { pct_in_band: 100 },
    water_factor_l_per_kwh: WF,
    schema: 2,
    sim_time: "2026-01-01T00:00:00Z",
    horizon_min: 129600,
    tank_in_kwh: 0,
    tank_out_kwh: 0,
    saved_tank_l: 0,
    tank: { soc_kwh: 0, capacity_kwh: 5232.5 },
    baseline: { gas_kwh: 114903, aux_electricity_kwh: 1000, water_l: 157509 },
    gas_avoided_kwh: 0,
    aux_extra_kwh: 0,
    co2_net_avoided_kg: 0,
    grid_co2_kg_per_kwh: 0.25,
    training: { jobs_missed: 0, deferred_job_hours: 0 },
    ...over,
  };
}

// winter, seed 42 batch numbers
const none = summary({
  controller: "none",
  gas_kwh: 114903,
  co2_gas_kg_estimate: 114903 * CO2,
  water_l: { tower: 157509, baseline_equivalent: 157509, saved_total: 0, saved_greenhouse: 0, saved_dry_cooler: 0 },
  aux_electricity_kwh: { gh_pump: 0, dry_fan: 0, tower_fan: 1000, total: 1000 },
  comfort: { pct_in_band: 91.5 },
});
const rule = summary({
  controller: "rule",
  gas_kwh: 31488,
  co2_gas_kg_estimate: 31488 * CO2,
  water_l: {
    tower: 1051,
    baseline_equivalent: 157509,
    saved_total: 156458,
    saved_greenhouse: 145568,
    saved_dry_cooler: 10890,
  },
  aux_electricity_kwh: { gh_pump: 800, dry_fan: 400, tower_fan: 50, total: 1250 },
  comfort: { pct_in_band: 99.2 },
});

describe("computeDeltas", () => {
  const d = computeDeltas(none, rule);
  it("net CO2 = gas avoided × factor − extra aux × grid factor", () => {
    expect(d.co2NetAvoidedKgEstimate).toBeCloseTo(83415 * CO2 - 250 * 0.25, 6);
  });
  it("yields deltas for rule and mpc separately vs none, incl. tank and training", () => {
    const mpc = summary({
      controller: "mpc",
      gas_kwh: 20000,
      co2_gas_kg_estimate: 20000 * CO2,
      water_l: { tower: 500, baseline_equivalent: 157509, saved_total: 157009, saved_greenhouse: 100000, saved_dry_cooler: 17009 },
      saved_tank_l: 40000,
      aux_electricity_kwh: { gh_pump: 900, dry_fan: 400, tower_fan: 40, total: 1340 },
      training: { jobs_missed: 2, deferred_job_hours: 5.5 },
    });
    const dm = computeDeltas(none, mpc);
    expect(dm.waterSavedL).toBe(157009);
    expect(dm.savedTankL).toBe(40000);
    expect(dm.unattributedL).toBe(0);
    expect(dm.gasAvoidedKwh).toBe(94903);
    expect(dm.auxExtraKwh).toBe(340);
    expect(dm.jobsMissedDelta).toBe(2);
    expect(dm.deferredHoursOther).toBe(5.5);
    // rule delta is unaffected by the mpc run
    expect(computeDeltas(none, rule).gasAvoidedKwh).toBe(83415);
  });
  it("any null/NaN/Infinity input gives a null field, formatted as an em dash", () => {
    const bad = summary({ controller: "rule", gas_kwh: Number.NaN, grid_co2_kg_per_kwh: null, training: null });
    bad.comfort = { pct_in_band: Number.POSITIVE_INFINITY };
    const db = computeDeltas(none, bad);
    expect(db.gasAvoidedKwh).toBeNull();
    expect(db.co2AvoidedKgEstimate).toBeNull();
    expect(db.co2NetAvoidedKgEstimate).toBeNull();
    expect(db.comfortDeltaPct).toBeNull();
    expect(db.jobsMissedDelta).toBeNull();
    expect(signed(db.gasAvoidedKwh, formatKwh)).toBe("—");
    expect(formatKg(db.co2NetAvoidedKgEstimate)).toBe("—");
    expect(formatPct(db.comfortDeltaPct)).toBe("—");
    expect(kwh(db.gasAvoidedKwh)).toBe("—");
    expect(litres(null)).toBe("—");
    expect(formatKg(Number.POSITIVE_INFINITY)).toBe("—");
    expect(formatKg(undefined)).toBe("—");
  });
  it("water saved = none.tower − rule.tower, from both runs", () => {
    expect(d.waterSavedL).toBe(156458);
    expect(d.waterNoneL).toBe(157509);
    expect(d.waterOtherL).toBe(1051);
  });
  it("splits by sink and reconciles", () => {
    expect(d.savedGreenhouseL).toBe(145568);
    expect(d.savedDryCoolerL).toBe(10890);
    expect(d.unattributedL).toBe(0);
  });
  it("gas avoided and CO2 estimate from the summaries' factor", () => {
    expect(d.gasAvoidedKwh).toBe(83415);
    expect(d.co2AvoidedKgEstimate).toBeCloseTo(83415 * CO2, 6);
  });
  it("comfort and aux deltas", () => {
    expect(d.comfortDeltaPct).toBeCloseTo(7.7, 9);
    expect(d.auxExtraKwh).toBe(250);
  });
  it("exposes the water factor", () => {
    expect(d.waterFactor).toBe(WF);
  });
  it("co2 is 0 when neither run used gas", () => {
    const z = computeDeltas(summary({ controller: "none" }), summary({ controller: "rule" }));
    expect(z.co2AvoidedKgEstimate).toBe(0);
  });
});

describe("parseRunSummary", () => {
  it("accepts a full summary", () => {
    const raw = {
      ...rule,
      energy_kwh: { ...rule.energy_kwh, tank_in: rule.tank_in_kwh, tank_out: rule.tank_out_kwh },
      water_l: { ...rule.water_l, saved_tank: rule.saved_tank_l },
    };
    expect(parseRunSummary(JSON.parse(JSON.stringify(raw)))).toEqual(rule);
  });
  it("rejects null, missing keys and non-numbers", () => {
    expect(parseRunSummary(null)).toBeNull();
    expect(parseRunSummary({})).toBeNull();
    const bad = JSON.parse(JSON.stringify(rule));
    bad.water_l.tower = "1";
    expect(parseRunSummary(bad)).toBeNull();
    delete bad.comfort;
    expect(parseRunSummary(bad)).toBeNull();
  });
});

describe("parseRunSummary v1/v2", () => {
  const v1 = {
    run_id: "r1",
    controller: "none",
    status: "finished",
    minutes: 60,
    energy_kwh: { it: 1, greenhouse: 0, dry_cooler: 0, tower: 0, backup_heat: 0 },
    gas_kwh: 1,
    co2_gas_kg_estimate: 0.2,
    water_l: { tower: 1, baseline_equivalent: 1, saved_total: 0, saved_greenhouse: 0, saved_dry_cooler: 0 },
    aux_electricity_kwh: { gh_pump: 0, dry_fan: 0, tower_fan: 0, total: 0 },
    comfort: { pct_in_band: 100 },
    water_factor_l_per_kwh: 1.99,
  };
  it("v1 summaries still parse; new fields are null", () => {
    const p = parseRunSummary(v1);
    expect(p).not.toBeNull();
    expect(p?.schema).toBeNull();
    expect(p?.tank).toBeNull();
    expect(p?.baseline).toBeNull();
    expect(p?.training).toBeNull();
    expect(p?.saved_tank_l).toBeNull();
    expect(p?.co2_net_avoided_kg).toBeNull();
  });
  it("v2 summary keys are parsed, a null baseline / null field stays null", () => {
    const v2 = {
      ...v1,
      schema: 2,
      sim_time: "2026-01-02T03:04:05Z",
      horizon_min: 1440,
      energy_kwh: { ...v1.energy_kwh, tank_in: 10, tank_out: 8 },
      water_l: { ...v1.water_l, saved_tank: 16 },
      tank: { soc_kwh: 2, capacity_kwh: 5232.5 },
      baseline: null,
      gas_avoided_kwh: null,
      aux_extra_kwh: 3,
      co2_net_avoided_kg: null,
      grid_co2_kg_per_kwh: 0.25,
      training: { jobs_missed: 1, deferred_job_hours: 2.5 },
    };
    const p = parseRunSummary(v2);
    expect(p?.schema).toBe(2);
    expect(p?.tank_in_kwh).toBe(10);
    expect(p?.tank_out_kwh).toBe(8);
    expect(p?.saved_tank_l).toBe(16);
    expect(p?.tank).toEqual({ soc_kwh: 2, capacity_kwh: 5232.5 });
    expect(p?.baseline).toBeNull();
    expect(p?.gas_avoided_kwh).toBeNull();
    expect(p?.aux_extra_kwh).toBe(3);
    expect(p?.training).toEqual({ jobs_missed: 1, deferred_job_hours: 2.5 });
  });
});

describe("common minute", () => {
  it("is the minimum over runs with data", () => {
    expect(commonMinute([300, 120, 600])).toBe(120);
    expect(commonMinute([null, 90, undefined])).toBe(90);
    expect(commonMinute([null, null])).toBeNull();
    expect(commonMinute([])).toBeNull();
    expect(commonMinute([Number.NaN, 45])).toBe(45);
  });
  it("formats day and time", () => {
    expect(formatSimMinute(0)).toBe("day 1 00:00");
    expect(formatSimMinute(1440 + 6 * 60 + 15)).toBe("day 2 06:15");
    expect(formatSimMinute(null)).toBe("—");
  });
  it("loadGroupSummaries asks every run for the minimum minute", async () => {
    const latest: Record<string, number | null> = { a: 500, b: 200, c: null };
    const asked: Array<[string, number | null]> = [];
    const out = await loadGroupSummaries(
      {
        none: { id: "a", controller: "none", status: "running" },
        rule: { id: "b", controller: "rule", status: "running" },
        mpc: { id: "c", controller: "mpc", status: "requested" },
      },
      async (id) => latest[id],
      async (id, until) => {
        asked.push([id, until]);
        return { data: null, error: null };
      },
    );
    expect(out.atMinute).toBe(200);
    expect(asked).toEqual([["a", 200], ["b", 200], ["c", 200]]);
    expect(out.error).toBeNull();
  });
});

describe("helpers", () => {
  it("pickGroupRuns", () => {
    const p = pickGroupRuns([
      { id: "b", controller: "rule", status: "running" },
      { id: "a", controller: "none", status: "finished" },
    ]);
    expect(p.none?.id).toBe("a");
    expect(p.rule?.id).toBe("b");
    expect(p.mpc).toBeNull();
    expect(pickGroupRuns([]).none).toBeNull();
  });
  it("pickGroupRuns returns all three controllers when present", () => {
    const p = pickGroupRuns([
      { id: "m", controller: "mpc", status: "running" },
      { id: "r", controller: "rule", status: "running" },
      { id: "n", controller: "none", status: "finished" },
    ]);
    expect([p.none?.id, p.rule?.id, p.mpc?.id]).toEqual(["n", "r", "m"]);
  });
  it("anyActive", () => {
    expect(anyActive(["finished", "running"])).toBe(true);
    expect(anyActive(["requested", undefined])).toBe(true);
    expect(anyActive(["finished", "stopped", "failed"])).toBe(false);
    expect(anyActive([])).toBe(false);
  });
  it("formatting", () => {
    expect(formatKg(16683)).toBe("16.68 t");
    expect(formatKg(420.4)).toBe("420 kg");
    expect(formatPct(99.24)).toBe("99.2 %");
    expect(signed(-3, (x) => `${x} kWh`)).toBe("−3 kWh");
    expect(signed(2, (x) => `${x} kWh`)).toBe("+2 kWh");
    expect(signed(0, (x) => `${x}`)).toBe("0");
  });
});

describe("comparisonState", () => {
  it("is final only when both runs finished", () => {
    expect(comparisonState("finished", "finished")).toBe("final");
  });
  it("is partial while either run is requested or running", () => {
    expect(comparisonState("finished", "running")).toBe("partial");
    expect(comparisonState("running", "running")).toBe("partial");
    expect(comparisonState("requested", "finished")).toBe("partial");
  });
  it("handles three runs", () => {
    expect(comparisonState("finished", "finished", "finished")).toBe("final");
    expect(comparisonState("finished", "finished", "running")).toBe("partial");
    expect(comparisonState("finished", "stopped", "running")).toBe("invalid");
  });
  it("is invalid when either run failed or stopped, even if the other is still running", () => {
    expect(comparisonState("finished", "failed")).toBe("invalid");
    expect(comparisonState("stopped", "finished")).toBe("invalid");
    expect(comparisonState("running", "failed")).toBe("invalid");
  });
  it("is invalid for unknown or missing statuses", () => {
    expect(comparisonState("finished", "weird")).toBe("invalid");
    expect(comparisonState(null, "finished")).toBe("invalid");
    expect(comparisonState(undefined, undefined)).toBe("invalid");
  });
});
