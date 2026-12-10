import { describe, expect, it } from "vitest";
import {
  baselineAt,
  commandInForce,
  computeTotals,
  tankView,
  toConsoleReading,
  type BaselineRow,
  type CommandRow,
  type ConsoleDecision,
} from "@/lib/console";
import {
  BASELINE_NOTE,
  LEDGER_ORDER,
  feedModel,
  formatTonnes,
  headerClock,
  ledgerModel,
  runBanner,
  statusStripModel,
} from "@/lib/console-view";

const RUN = "11111111-1111-4111-8111-111111111111";
const constants = { WATER_FACTOR_L_PER_KWH: 1.99, GAS_CO2_KG_PER_KWH: 0.2, GRID_CO2_KG_PER_KWH: 0.04 };
const siteConfig = { band_low_c: 16, band_high_c: 20, tank_capacity_kwh: 140 };

function rawReading(over: Record<string, unknown> = {}) {
  return {
    run_id: RUN,
    sim_time: "2024-01-15T03:20:00Z",
    received_at: "2024-01-15T12:00:00Z",
    minutes_cum: 1500, // day 2
    applied_command_id: 7,
    boiler_setpoint_c: 18,
    it_kw: 800, jobs_running: 3, jobs_waiting: 1,
    q_gh_kw: 400, q_tank_in_kw: 0, q_tank_out_kw: 0, q_dry_kw: 200, q_tower_kw: 100, q_backup_kw: 5, q_sun_kw: 20, q_vent_kw: 1,
    gh_temp_c: 18, t_out_c: -3, tank_soc_kwh: 0,
    it_kwh_cum: 1000, water_l_cum: 500, gas_kwh_cum: 100, gh_kwh_cum: 0, dry_kwh_cum: 0, tower_kwh_cum: 0, backup_heat_kwh_cum: 0,
    gh_pump_kwh_cum: 5, dry_fan_kwh_cum: 3, tower_fan_kwh_cum: 2, tank_in_kwh_cum: 0, tank_out_kwh_cum: 0,
    comfort_min_cum: 1350, training_backlog_kwh: 0, jobs_deferred_min_cum: 150, jobs_missed_cum: 0,
    ...over,
  };
}
const latest = toConsoleReading(rawReading(), RUN)!;

const baseline: BaselineRow = {
  run_id: RUN,
  site_id: "s",
  step_min: 1500,
  it_kwh_cum: [0, 1000],
  gas_kwh_cum: [0, 1100],
  aux_kwh_cum: [0, 4],
  water_l_cum: [0, 1990],
};

const cmd = (over: Partial<CommandRow> = {}): CommandRow => ({
  id: 7, run_id: RUN, site_id: "s", controller: "mpc", effective_sim_time: "2024-01-15T03:00:00Z", created_at: "",
  gh_max_kw: 900, dry_max_kw: 600, vent_frac: 0.25, defer_training: false, safe_mode: false, reason: "x", reason_codes: [],
  boiler_setpoint_c: 18.5, tank_charge_kw: 0, tank_discharge_kw: 120, ...over,
});

describe("headerClock", () => {
  it("formats sim time as UTC", () => {
    expect(headerClock("2024-01-15T00:00:00Z")).toBe("Mon 15 Jan 00:00 UTC");
    expect(headerClock(Date.parse("2024-12-31T23:59:00Z"))).toBe("Tue 31 Dec 23:59 UTC");
  });
  it("is a dash before the first reading or for junk", () => {
    expect(headerClock(null)).toBe("—");
    expect(headerClock(undefined)).toBe("—");
    expect(headerClock("not a date")).toBe("—");
  });
});

describe("ledgerModel", () => {
  const withBase = computeTotals(latest, baselineAt(baseline, latest.minutes_cum), constants, siteConfig);

  it("is in the fixed pitch order, details adding extra electricity and training", () => {
    expect(LEDGER_ORDER).toEqual(["gas", "co2", "water", "comfort", "extra", "training"]);
    expect(ledgerModel(withBase, true, false).map((i) => i.key)).toEqual(["gas", "co2", "water", "comfort"]);
    expect(ledgerModel(withBase, true, true).map((i) => i.key)).toEqual(["gas", "co2", "water", "comfort", "extra", "training"]);
  });

  it("shows the real numbers with a baseline", () => {
    const m = Object.fromEntries(ledgerModel(withBase, true, true).map((i) => [i.key, i]));
    expect(m.gas.value).toBe("1,000 kWh"); // 1100 − 100
    expect(m.gas.sub).toBe("of 1,100 kWh without reuse");
    // extra = (5+3+2) − 4 = 6 kWh; net = 1000·0.2 − 6·0.04 = 199.76 kg
    expect(m.extra.value).toBe("+6 kWh");
    expect(m.co2.value).toBe("0.20 t");
    expect(m.co2.label).toMatch(/estimate/i);
    expect(m.water.value).toBe("1,490 L"); // 1000·1.99 − 500
    expect(m.water.sub).toBe("of 1,990 L without reuse · WF 1.99 L/kWh");
    expect(m.comfort.value).toBe("90.0%");
    expect(m.comfort.sub).toBe("time in 16–20 °C band");
    expect(m.training.value).toBe("0 missed");
    expect(m.training.sub).toBe("2.5 job-hours deferred");
  });

  it("all-null baseline: baseline-derived totals are '—' with the baseline note; water and comfort stay real", () => {
    const totals = computeTotals(latest, baselineAt(null, latest.minutes_cum), constants, siteConfig);
    const m = Object.fromEntries(ledgerModel(totals, false, true).map((i) => [i.key, i]));
    for (const k of ["gas", "co2", "extra"]) {
      expect(m[k].value).toBe("—");
      expect(m[k].sub).toBe(BASELINE_NOTE);
    }
    expect(BASELINE_NOTE).toBe("baseline: same weather and seed, no reuse, start settings");
    expect(m.water.value).toBe("1,490 L");
    expect(m.comfort.value).toBe("90.0%");
  });

  it("no reading yet: everything is '—' and nothing throws", () => {
    for (const hasBaseline of [true, false]) {
      const items = ledgerModel(null, hasBaseline, true);
      expect(items.map((i) => i.key)).toEqual([...LEDGER_ORDER]);
      expect(items.every((i) => i.value === "—")).toBe(true);
    }
  });

  it("a missing water factor shows '—' rather than NaN", () => {
    const totals = computeTotals(latest, null, {}, siteConfig);
    const water = ledgerModel(totals, false, false).find((i) => i.key === "water")!;
    expect(water.value).toBe("—");
  });

  it("formatTonnes keeps the sign and handles null", () => {
    expect(formatTonnes(-1500)).toBe("-1.50 t");
    expect(formatTonnes(null)).toBe("—");
  });
});

describe("statusStripModel", () => {
  const base = { controller: "rule", horizonMin: 7 * 1440, latest, faults: [], nowMs: Date.parse("2024-01-15T12:00:03Z") };

  it("normal mode, day d of D, progress and age", () => {
    const m = statusStripModel({ ...base, command: commandInForce([cmd()], 7) });
    expect(m.mode).toBe("normal");
    expect(m.dayLabel).toBe("day 2 of 7");
    expect(m.fraction).toBeCloseTo(1500 / (7 * 1440));
    expect(m.ageLabel).toBe("last reading 3 s ago");
    expect(m.faults).toEqual([]);
  });

  it("command-in-force chips (details): limits, vent %, tank discharge, boiler setpoint", () => {
    const m = statusStripModel({ ...base, command: commandInForce([cmd()], 7) });
    expect(m.commandChips.map((c) => c.text)).toEqual([
      "greenhouse ≤ 900 kW",
      "dry cooler ≤ 600 kW",
      "vent 25%",
      "tank discharge 120 kW",
      "boiler sp 18.5 °C",
    ]);
  });

  it("baseline controller -> baseline; safe_mode command -> safe", () => {
    expect(statusStripModel({ ...base, controller: "none", command: null }).mode).toBe("baseline");
    const safe = statusStripModel({ ...base, command: commandInForce([cmd({ safe_mode: true })], 7) });
    expect(safe.mode).toBe("safe");
    expect(safe.modeLabel).toBe("safe mode");
  });

  it("only uncleared faults become chips", () => {
    const m = statusStripModel({
      ...base,
      command: null,
      faults: [
        { kind: "pump_failure", cleared_at: null },
        { kind: "sensor_dropout", cleared_at: "2024-01-15T03:00:00Z" },
      ],
    });
    expect(m.faults.map((f) => f.key)).toEqual(["pump_failure"]);
    expect(m.faults[0].tone).toBe("bad");
  });

  it("stopped run before any reading: dashes, no command chips, no throw", () => {
    const m = statusStripModel({ controller: "rule", horizonMin: null, latest: null, command: null, faults: [], nowMs: 0 });
    expect(m.dayLabel).toBe("—");
    expect(m.fraction).toBe(0);
    expect(m.commandChips).toEqual([]);
    expect(m.ageLabel).toBe("no readings yet");
    expect(m.mode).toBe("normal");
  });
});

describe("runBanner", () => {
  it("is shown for stopped / finished / failed, not for active runs", () => {
    expect(runBanner("stopped", null)?.text).toMatch(/stopped/);
    expect(runBanner("finished", null)?.text).toMatch(/finished/);
    const failed = runBanner("failed", "runner crashed");
    expect(failed?.tone).toBe("bad");
    expect(failed?.text).toContain("runner crashed");
    expect(runBanner("running", null)).toBeNull();
    expect(runBanner("requested", null)).toBeNull();
  });
});

describe("feedModel", () => {
  const mk = (id: number, min: number, over: Partial<ConsoleDecision> = {}): ConsoleDecision => ({
    id, run_id: RUN, sim_time: new Date(Date.UTC(2024, 0, 15, 0, min)).toISOString(), controller: "rule",
    command_changed: true, override_applied: false, stale: false, reason: `r${id}`, reason_codes: [], ...over,
  });
  const decisions = [
    mk(1, 0), mk(2, 10), mk(3, 20, { command_changed: false, override_applied: true, reason_codes: ["OVERRIDE_GH_MAX", "HEAT_NEEDED"] }),
    mk(4, 30), mk(5, 40), mk(6, 50, { command_changed: false }),
  ];

  it("3 items simple, newest first; ignores decisions that changed nothing", () => {
    const f = feedModel(decisions, false);
    expect(f.map((r) => r.id)).toEqual([5, 4, 3]);
  });

  it("marks override-applied items and keeps only their OVERRIDE_* codes", () => {
    const f = feedModel(decisions, true);
    expect(f.map((r) => r.id)).toEqual([5, 4, 3, 2, 1]);
    const o = f.find((r) => r.id === 3)!;
    expect(o.override).toBe(true);
    expect(o.overrideCodes).toEqual(["OVERRIDE_GH_MAX"]);
    expect(f.filter((r) => r.override)).toHaveLength(1);
  });

  it("caps at 50 with details", () => {
    const many = Array.from({ length: 80 }, (_, i) => mk(i + 1, i));
    expect(feedModel(many, true)).toHaveLength(50);
    expect(feedModel(many, false)).toHaveLength(3);
  });
});

describe("heat store box visibility", () => {
  it("is hidden for a no-tank site (demo-b) and shown for a tank site (demo-a)", () => {
    expect(tankView(latest, { ...siteConfig, tank_capacity_kwh: 0 })).toBeNull();
    expect(tankView(latest, siteConfig)).not.toBeNull();
  });
});
