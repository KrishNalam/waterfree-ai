import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyRealtime,
  baselineAt,
  commandInForce,
  computeTotals,
  connectorWidths,
  dryCoolerView,
  feedItems,
  feedLimit,
  forecastNext12h,
  formatAge,
  formatWf,
  ghView,
  heatSplit,
  overrideState,
  progress,
  racksIllustrative,
  readingAgeSeconds,
  runMode,
  tankView,
  toConsoleReading,
  type BaselineRow,
  type CommandRow,
  type ConsoleData,
  type ConsoleDecision,
  type ConsoleReading,
  type ForecastRow,
  type OverrideRow,
  type RunRow,
} from "@/lib/console";

const RUN_ID = "11111111-1111-4111-8111-111111111111";
const SIM0 = "2024-01-15T00:00:00Z";

const CONSTANTS = {
  WATER_FACTOR_L_PER_KWH: 1.99115,
  GAS_CO2_KG_PER_KWH: 0.202,
  GRID_CO2_KG_PER_KWH: 0.045,
  DRY_FAN_KWE_PER_KWTH: 0.025,
};
const SITE = { band_low_c: 17, band_high_c: 25, it_capacity_kw: 1000, tank_capacity_kwh: 5000, dry_max_kw: 600 };

/** A raw `readings` row exactly as PostgREST / realtime delivers it. */
function rawReading(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    run_id: RUN_ID,
    sim_time: SIM0,
    received_at: "2024-06-01T12:00:00Z",
    minutes_cum: 0,
    applied_command_id: 7,
    boiler_setpoint_c: 18.5,
    it_kw: 800,
    jobs_running: 3,
    jobs_waiting: 2,
    q_gh_kw: 400,
    q_tank_in_kw: 100,
    q_tank_out_kw: 0,
    q_dry_kw: 200,
    q_tower_kw: 100,
    q_backup_kw: 50,
    q_sun_kw: 120,
    q_vent_kw: 30,
    gh_temp_c: 19.5,
    t_out_c: -3,
    tank_soc_kwh: 1000,
    it_kwh_cum: 0,
    water_l_cum: 0,
    gas_kwh_cum: 0,
    gh_kwh_cum: 0,
    dry_kwh_cum: 0,
    tower_kwh_cum: 0,
    backup_heat_kwh_cum: 0,
    gh_pump_kwh_cum: 0,
    dry_fan_kwh_cum: 0,
    tower_fan_kwh_cum: 0,
    tank_in_kwh_cum: 0,
    tank_out_kwh_cum: 0,
    comfort_min_cum: 0,
    training_backlog_kwh: 0,
    jobs_deferred_min_cum: 0,
    jobs_missed_cum: 0,
    ...over,
  };
}

function reading(over: Record<string, unknown> = {}): ConsoleReading {
  const r = toConsoleReading(rawReading(over));
  if (!r) throw new Error("fixture reading invalid");
  return r;
}

describe("toConsoleReading", () => {
  it("maps every v2 column and keeps nullable ones null", () => {
    const r = toConsoleReading(rawReading({ gh_temp_c: null, applied_command_id: null, boiler_setpoint_c: null }), RUN_ID)!;
    expect(r.t).toBe(Date.parse(SIM0));
    expect(r.gh_temp_c).toBeNull();
    expect(r.applied_command_id).toBeNull();
    expect(r.boiler_setpoint_c).toBeNull();
    expect(r.q_tank_in_kw).toBe(100);
    expect(r.q_tank_out_kw).toBe(0);
    expect(r.tank_soc_kwh).toBe(1000);
    expect(r.jobs_missed_cum).toBe(0);
    expect(r.received_t).toBe(Date.parse("2024-06-01T12:00:00Z"));
  });
  it("returns null for junk, a missing/NaN column, a bad time, or another run", () => {
    expect(toConsoleReading(null)).toBeNull();
    expect(toConsoleReading("x")).toBeNull();
    expect(toConsoleReading(rawReading({ q_tank_out_kw: undefined }))).toBeNull();
    expect(toConsoleReading(rawReading({ it_kw: Number.NaN }))).toBeNull();
    expect(toConsoleReading(rawReading({ sim_time: "nope" }))).toBeNull();
    expect(toConsoleReading(rawReading({ received_at: null }))).toBeNull();
    expect(toConsoleReading(rawReading({ run_id: "other" }), RUN_ID)).toBeNull();
  });
});

describe("baselineAt", () => {
  const b: BaselineRow = {
    run_id: RUN_ID,
    site_id: "s",
    step_min: 60,
    it_kwh_cum: [0, 100, 300],
    gas_kwh_cum: [0, 50, 150],
    aux_kwh_cum: [0, 10, 10],
    water_l_cum: [0, 200, 600],
  };
  it("returns exact elements on step boundaries", () => {
    expect(baselineAt(b, 60)).toEqual({ itKwh: 100, gasKwh: 50, auxKwh: 10, waterL: 200 });
    expect(baselineAt(b, 0)).toEqual({ itKwh: 0, gasKwh: 0, auxKwh: 0, waterL: 0 });
  });
  it("interpolates linearly between elements", () => {
    // 90 min = halfway between element 1 (60) and 2 (120)
    expect(baselineAt(b, 90)).toEqual({ itKwh: 200, gasKwh: 100, auxKwh: 10, waterL: 400 });
    expect(baselineAt(b, 30)!.gasKwh).toBeCloseTo(25, 12);
  });
  it("clamps to the last element beyond the horizon and to the first before 0", () => {
    expect(baselineAt(b, 5000)!.gasKwh).toBe(150);
    expect(baselineAt(b, -10)!.gasKwh).toBe(0);
  });
  it("is null without a baseline, with empty arrays, or with a bad step", () => {
    expect(baselineAt(null, 10)).toBeNull();
    expect(baselineAt(undefined, 10)).toBeNull();
    expect(baselineAt({ ...b, gas_kwh_cum: [] }, 10)).toBeNull();
    expect(baselineAt({ ...b, step_min: 0 }, 10)).toBeNull();
    expect(baselineAt(b, Number.NaN)).toBeNull();
  });
});

describe("computeTotals", () => {
  /**
   * Hand-derived vector (matches ARCH run_summary v2 / batch summary v2 formulas; cross-checked against the real batch
   * summary in tests/golden/batch_v2_vector.json by the next test).
   *
   * Baseline, step_min = 60: gas[24] = 9600, gas[25] = 10000; aux[24] = 100, aux[25] = 120.
   * Latest reading at minutes_cum = 1470 -> position 1470/60 = 24.5 -> halfway:
   *   baseline.gas = 9600 + 0.5*(10000-9600) = 9800        baseline.aux = 100 + 0.5*(120-100) = 110
   * Reading: it_kwh_cum 24000, water_l_cum 30000, gas_kwh_cum 5000, gh_pump 100 + dry_fan 50 + tower_fan 30 = 180 kWh,
   *   comfort_min_cum 1323, jobs_missed 2, jobs_deferred_min 90.
   * Constants: WF 1.99115, GAS_CO2 0.202, GRID_CO2 0.045.
   *   water_without_reuse = 24000 * 1.99115       = 47787.6 L
   *   water_saved         = 47787.6 - 30000       = 17787.6 L
   *   gas_avoided         = 9800 - 5000           = 4800 kWh
   *   extra_elec          = 180 - 110             = 70 kWh
   *   co2_net             = 4800*0.202 - 70*0.045 = 969.6 - 3.15 = 966.45 kg
   *   comfort             = 100*1323/1470         = 90 %
   *   deferred job-hours  = 90/60                 = 1.5
   */
  const baseline: BaselineRow = {
    run_id: RUN_ID,
    site_id: "s",
    step_min: 60,
    it_kwh_cum: Array.from({ length: 26 }, (_, i) => i * 1000),
    gas_kwh_cum: Array.from({ length: 26 }, (_, i) => (i === 24 ? 9600 : i === 25 ? 10000 : i * 400)),
    aux_kwh_cum: Array.from({ length: 26 }, (_, i) => (i === 24 ? 100 : i === 25 ? 120 : i * 4)),
    water_l_cum: Array.from({ length: 26 }, (_, i) => i * 2000),
  };
  const latest = reading({
    minutes_cum: 1470,
    it_kwh_cum: 24000,
    water_l_cum: 30000,
    gas_kwh_cum: 5000,
    gh_pump_kwh_cum: 100,
    dry_fan_kwh_cum: 50,
    tower_fan_kwh_cum: 30,
    comfort_min_cum: 1323,
    jobs_missed_cum: 2,
    jobs_deferred_min_cum: 90,
  });

  it("matches the hand-derived vector", () => {
    const bl = baselineAt(baseline, latest.minutes_cum)!;
    expect(bl.gasKwh).toBeCloseTo(9800, 9);
    expect(bl.auxKwh).toBeCloseTo(110, 9);
    const t = computeTotals(latest, bl, CONSTANTS, SITE);
    expect(t.waterWithoutReuseL).toBeCloseTo(47787.6, 6);
    expect(t.waterSavedL).toBeCloseTo(17787.6, 6);
    expect(t.gasWithoutReuseKwh).toBeCloseTo(9800, 9);
    expect(t.gasAvoidedKwh).toBeCloseTo(4800, 9);
    expect(t.extraElectricityKwh).toBeCloseTo(70, 9);
    expect(t.netCo2AvoidedKg).toBeCloseTo(966.45, 6);
    expect(t.comfortPct).toBeCloseTo(90, 9);
    expect(t.jobsMissed).toBe(2);
    expect(t.deferredJobHours).toBeCloseTo(1.5, 12);
    expect(t.bandLowC).toBe(17);
    expect(t.bandHighC).toBe(25);
    expect(formatWf(t.waterFactor)).toBe("1.99");
  });

  it("matches the batch v2 golden vector (tests/golden/batch_v2_vector.json)", () => {
    const g = JSON.parse(readFileSync(path.resolve(__dirname, "../../tests/golden/batch_v2_vector.json"), "utf8"));
    const last = g.readings[g.readings.length - 1];
    const latestG = reading({
      minutes_cum: last.minutes_cum,
      it_kwh_cum: last.it_kwh_cum,
      water_l_cum: last.water_l_cum,
      gas_kwh_cum: last.gas_kwh_cum,
      gh_pump_kwh_cum: last.gh_pump_kwh_cum,
      dry_fan_kwh_cum: last.dry_fan_kwh_cum,
      tower_fan_kwh_cum: last.tower_fan_kwh_cum,
      comfort_min_cum: last.comfort_min_cum,
      jobs_missed_cum: last.jobs_missed_cum,
      jobs_deferred_min_cum: last.jobs_deferred_min_cum,
    });
    // The golden baseline holds end-of-run scalars; as a one-step cumulative array [0, end] sampled at the last minute.
    const b = g.baseline;
    const row: BaselineRow = {
      run_id: RUN_ID,
      site_id: "s",
      step_min: g.minutes,
      it_kwh_cum: [0, b.it_kwh],
      gas_kwh_cum: [0, b.gas_kwh],
      aux_kwh_cum: [0, b.aux_electricity_kwh],
      water_l_cum: [0, b.water_l],
    };
    const consts = g.summary.constants;
    const t = computeTotals(latestG, baselineAt(row, latestG.minutes_cum)!, consts, g.summary.site);
    expect(t.gasAvoidedKwh).toBeCloseTo(g.derived.gas_avoided_kwh, 3);
    expect(t.extraElectricityKwh).toBeCloseTo(g.derived.aux_extra_kwh, 3);
    expect(t.netCo2AvoidedKg).toBeCloseTo(g.derived.co2_net_avoided_kg, 3);
    expect(t.waterSavedL).toBeCloseTo(g.summary.water_l.saved_total, 2);
    expect(t.comfortPct).toBeCloseTo(g.summary.comfort.pct_in_band, 9);
    expect(t.deferredJobHours).toBeCloseTo(g.summary.training.deferred_job_hours, 5);
    expect(t.jobsMissed).toBe(g.summary.training.missed_deadline);
  });

  it("baseline-dependent totals are null (shown as —) without a baseline; water and comfort still work", () => {
    const t = computeTotals(latest, null, CONSTANTS, SITE);
    expect(t.gasAvoidedKwh).toBeNull();
    expect(t.gasWithoutReuseKwh).toBeNull();
    expect(t.extraElectricityKwh).toBeNull();
    expect(t.netCo2AvoidedKg).toBeNull();
    expect(t.waterSavedL).toBeCloseTo(17787.6, 6);
    expect(t.comfortPct).toBeCloseTo(90, 9);
  });

  it("comfort is 100 % at minute 0; net CO2 is null if a factor is missing; WF unknown -> water null", () => {
    expect(computeTotals(reading({ minutes_cum: 0, comfort_min_cum: 0 }), null, CONSTANTS, SITE).comfortPct).toBe(100);
    const bl = baselineAt(baseline, 1470)!;
    const noGrid = { WATER_FACTOR_L_PER_KWH: 1.99115, GAS_CO2_KG_PER_KWH: 0.202 };
    expect(computeTotals(latest, bl, noGrid, SITE).netCo2AvoidedKg).toBeNull();
    const t = computeTotals(latest, bl, {}, SITE);
    expect(t.waterSavedL).toBeNull();
    expect(t.waterWithoutReuseL).toBeNull();
    expect(t.waterFactor).toBeNull();
    expect(formatWf(null)).toBe("—");
  });
});

describe("status strip", () => {
  const cmd = (over: Partial<CommandRow> = {}): CommandRow => ({
    id: 7,
    run_id: RUN_ID,
    site_id: "s",
    controller: "rule",
    created_at: SIM0,
    effective_sim_time: SIM0,
    gh_max_kw: 700,
    dry_max_kw: 500,
    vent_frac: 0.25,
    safe_mode: false,
    defer_training: false,
    boiler_setpoint_c: 18,
    tank_charge_kw: 0,
    tank_discharge_kw: 250,
    reason: "ok",
    reason_codes: [],
    ...over,
  });

  it("commandInForce finds the applied command id", () => {
    const v = commandInForce([cmd({ id: 6 }), cmd()], 7)!;
    expect(v).toMatchObject({ id: 7, ghMaxKw: 700, dryMaxKw: 500, ventPct: 25, tankDischargeKw: 250, boilerSetpointC: 18 });
    expect(commandInForce([cmd()], 99)).toBeNull();
    expect(commandInForce([cmd()], null)).toBeNull();
  });

  it("runMode: none -> baseline (even if safe), safe_mode -> safe, else normal", () => {
    const safe = commandInForce([cmd({ safe_mode: true })], 7);
    const normal = commandInForce([cmd()], 7);
    expect(runMode("none", safe)).toBe("baseline");
    expect(runMode("rule", safe)).toBe("safe");
    expect(runMode("mpc", normal)).toBe("normal");
    expect(runMode("mpc", null)).toBe("normal");
  });

  it("progress: day d of D and fraction, clamped; null without horizon", () => {
    expect(progress(0, 7 * 1440)).toEqual({ day: 1, days: 7, fraction: 0 });
    expect(progress(1440, 7 * 1440)).toEqual({ day: 2, days: 7, fraction: 1 / 7 });
    expect(progress(7 * 1440, 7 * 1440)).toEqual({ day: 7, days: 7, fraction: 1 });
    expect(progress(99999, 7 * 1440)!.fraction).toBe(1);
    expect(progress(10, null)).toBeNull();
    expect(progress(10, 0)).toBeNull();
  });

  it("readingAgeSeconds is whole, non-negative, null for junk; formatAge", () => {
    const now = Date.parse("2024-06-01T12:00:30.900Z");
    expect(readingAgeSeconds("2024-06-01T12:00:00Z", now)).toBe(30);
    expect(readingAgeSeconds(Date.parse("2024-06-01T12:01:00Z"), now)).toBe(0);
    expect(readingAgeSeconds("garbage", now)).toBeNull();
    expect(formatAge(30)).toBe("30 s");
    expect(formatAge(300)).toBe("5 min");
    expect(formatAge(7200)).toBe("2 h");
    expect(formatAge(null)).toBe("—");
  });
});

describe("boxes", () => {
  it("heatSplit shares heat out among gh / tank / dry / tower", () => {
    const s = heatSplit(reading());
    expect(s.totalKw).toBe(800);
    expect(s.parts.map((p) => [p.key, p.fraction])).toEqual([
      ["greenhouse", 0.5],
      ["tank", 0.125],
      ["dry", 0.25],
      ["tower", 0.125],
    ]);
    const none = heatSplit(reading({ q_gh_kw: 0, q_tank_in_kw: 0, q_dry_kw: 0, q_tower_kw: 0 }));
    expect(none.totalKw).toBe(0);
    expect(none.parts.every((p) => p.fraction === 0)).toBe(true);
  });

  it("connectorWidths are proportional to the five flows; zero flow -> zero width", () => {
    const w = connectorWidths(reading({ it_kw: 800, q_tank_out_kw: 200 }), 16);
    expect(w.gh).toBeCloseTo(8, 12); // 400/800*16
    expect(w.tankIn).toBeCloseTo(2, 12);
    expect(w.tankOut).toBeCloseTo(4, 12);
    expect(w.dry).toBeCloseTo(4, 12);
    expect(w.tower).toBeCloseTo(2, 12);
    const z = connectorWidths(reading({ it_kw: 0, q_gh_kw: 0, q_tank_in_kw: 0, q_dry_kw: 0, q_tower_kw: 0 }));
    expect(z).toEqual({ gh: 0, tankIn: 0, tankOut: 0, dry: 0, tower: 0 });
  });

  it("tankView: SoC %, charge/discharge, hidden when capacity is 0 or unknown", () => {
    const v = tankView(reading({ tank_soc_kwh: 1250, q_tank_in_kw: 300 }), SITE)!;
    expect(v.socPct).toBeCloseTo(25, 12);
    expect(v.state).toBe("charging");
    expect(tankView(reading({ q_tank_in_kw: 0, q_tank_out_kw: 40 }), SITE)!.state).toBe("discharging");
    expect(tankView(reading({ q_tank_in_kw: 0 }), SITE)!.state).toBe("idle");
    expect(tankView(reading({ tank_soc_kwh: 9999 }), SITE)!.socPct).toBe(100);
    expect(tankView(reading(), { ...SITE, tank_capacity_kwh: 0 })).toBeNull();
    expect(tankView(reading(), { band_low_c: 17 })).toBeNull(); // M1 run: no tank key
  });

  it("racksIllustrative is flagged illustrative and proportional to it_kw / capacity", () => {
    expect(racksIllustrative(500, 1000)).toEqual({ illustrative: true, total: 20, lit: 10 });
    expect(racksIllustrative(2000, 1000).lit).toBe(20);
    expect(racksIllustrative(500, 0).lit).toBe(0);
    expect(racksIllustrative(500, null).lit).toBe(0);
  });

  it("dryCoolerView: fan kW = q_dry * DRY_FAN_KWE_PER_KWTH, limit from command else site, spin ∝ q_dry", () => {
    const cmd = { dryMaxKw: 400 };
    const v = dryCoolerView(reading({ q_dry_kw: 200 }), cmd, CONSTANTS, SITE);
    expect(v.fanKw).toBeCloseTo(5, 12);
    expect(v.limitKw).toBe(400);
    expect(v.spin).toBeCloseTo(0.5, 12);
    expect(v.noWater).toBe(true);
    expect(dryCoolerView(reading({ q_dry_kw: 200 }), null, CONSTANTS, SITE).limitKw).toBe(600);
    expect(dryCoolerView(reading({ q_dry_kw: 0 }), cmd, CONSTANTS).spin).toBe(0);
    expect(dryCoolerView(reading(), null, {}).fanKw).toBeNull();
    expect(dryCoolerView(reading(), null, CONSTANTS).spin).toBe(0); // no limit known
  });

  it("ghView: reused = q_gh + q_tank_out; sensor offline when gh_temp_c is null", () => {
    const v = ghView(reading({ q_gh_kw: 400, q_tank_out_kw: 150, minutes_cum: 100, comfort_min_cum: 75 }), SITE);
    expect(v.reusedKw).toBe(550);
    expect(v.boilerKw).toBe(50);
    expect(v.sunKw).toBe(120);
    expect(v.ventKw).toBe(30);
    expect(v.inBand).toBe(true);
    expect(v.statusLabel).toBeNull();
    expect(v.inBandPct).toBeCloseTo(75, 12);
    expect(v.illustrativeLabel).toBe("illustrative until crop model (M3)");
    expect(ghView(reading({ gh_temp_c: 30 }), SITE).inBand).toBe(false);

    const off = ghView(reading({ gh_temp_c: null }), SITE);
    expect(off.tempC).toBeNull();
    expect(off.statusLabel).toBe("sensor offline");
    expect(off.inBand).toBeNull();
  });

  it("forecastNext12h: ascending, deduped, finite, at most 12; optional start", () => {
    const row = (h: number, temp: number): ForecastRow => ({
      run_id: RUN_ID,
      issued_at: SIM0,
      valid_time: new Date(Date.parse(SIM0) + h * 3600_000).toISOString(),
      lead_h: h,
      temp_c: temp,
      sw_wm2: 0,
    });
    const rows = [row(3, 3), row(1, 1), row(2, 2), row(2, 22), ...Array.from({ length: 20 }, (_, i) => row(4 + i, i))];
    const bars = forecastNext12h(rows);
    expect(bars).toHaveLength(12);
    expect(bars.slice(0, 3).map((b) => b.tempC)).toEqual([1, 22, 3]); // later duplicate wins
    expect(bars.every((b, i) => i === 0 || b.t > bars[i - 1].t)).toBe(true);
    expect(forecastNext12h([row(1, Number.NaN), row(2, 5)]).map((b) => b.tempC)).toEqual([5]);
    expect(forecastNext12h(rows, Date.parse(SIM0) + 3 * 3600_000)[0].tempC).toBe(3);
    expect(forecastNext12h([])).toEqual([]);
  });
});

describe("feed and overrides", () => {
  const dec = (id: number, min: number, over: Partial<ConsoleDecision> = {}): ConsoleDecision => ({
    id,
    run_id: RUN_ID,
    sim_time: new Date(Date.parse(SIM0) + min * 60_000).toISOString(),
    controller: "rule",
    command_changed: true,
    override_applied: false,
    stale: false,
    reason: `r${id}`,
    reason_codes: [],
    ...over,
  });

  it("feedItems: command_changed or override_applied only, newest first, limited", () => {
    const ds = [
      dec(1, 0),
      dec(2, 5, { command_changed: false }),
      dec(3, 10, { command_changed: false, override_applied: true }),
      dec(4, 15),
      dec(5, 20),
    ];
    expect(feedItems(ds, 3).map((f) => f.id)).toEqual([5, 4, 3]);
    expect(feedItems(ds, 3)[2].kind).toBe("override");
    expect(feedItems(ds, 50).map((f) => f.id)).toEqual([5, 4, 3, 1]);
    expect(feedItems(ds, 0)).toEqual([]);
    expect(feedLimit(false)).toBe(3);
    expect(feedLimit(true)).toBe(50);
  });

  it("overrideState: pending until applied_sim_time is set", () => {
    expect(overrideState({ applied_sim_time: null })).toBe("pending");
    expect(overrideState({ applied_sim_time: SIM0 })).toBe("applied");
  });
});

describe("applyRealtime", () => {
  const run = { id: RUN_ID, status: "running", controller: "rule", horizon_min: 1440 } as unknown as RunRow;
  const base = (): ConsoleData => ({
    run,
    baseline: null,
    latest: null,
    decisions: [],
    faults: [],
    alerts: [],
    overrides: [],
    forecast: [],
  });
  const rawDec = (id: number, min: number, over: Record<string, unknown> = {}) => ({
    id,
    run_id: RUN_ID,
    sim_time: new Date(Date.parse(SIM0) + min * 60_000).toISOString(),
    controller: "rule",
    command_changed: true,
    override_applied: false,
    stale: false,
    reason: `r${id}`,
    reason_codes: ["X"],
    inputs: {},
    ...over,
  });
  const rawOv = (id: number, over: Record<string, unknown> = {}) => ({
    id,
    run_id: RUN_ID,
    site_id: "s",
    param: "gh_max_kw",
    value: 500,
    created_by: null,
    created_at: SIM0,
    applied_sim_time: null,
    applied_decision_id: null,
    ...over,
  });

  it("INSERT readings keeps the newest sim_time; ignores older, other-run and invalid rows", () => {
    let d = applyRealtime(base(), { table: "readings", eventType: "INSERT", new: rawReading({ minutes_cum: 1 }) });
    expect(d.latest?.minutes_cum).toBe(1);
    const t5 = rawReading({ sim_time: "2024-01-15T00:05:00Z", minutes_cum: 5 });
    d = applyRealtime(d, { table: "readings", eventType: "INSERT", new: t5 });
    expect(d.latest?.minutes_cum).toBe(5);
    const stale = applyRealtime(d, { table: "readings", eventType: "INSERT", new: rawReading({ minutes_cum: 1 }) });
    expect(stale).toBe(d);
    expect(applyRealtime(d, { table: "readings", eventType: "INSERT", new: { ...t5, run_id: "other" } })).toBe(d);
    expect(applyRealtime(d, { table: "readings", eventType: "INSERT", new: { foo: 1 } })).toBe(d);
    expect(applyRealtime(d, { table: "readings", eventType: "UPDATE", new: t5 })).toBe(d);
  });

  it("INSERT decisions: only feed-relevant, newest first, deduped by id, capped at 50", () => {
    let d = base();
    d = applyRealtime(d, { table: "decisions", eventType: "INSERT", new: rawDec(1, 0) });
    d = applyRealtime(d, { table: "decisions", eventType: "INSERT", new: rawDec(2, 5, { command_changed: false }) });
    expect(d.decisions.map((x) => x.id)).toEqual([1]);
    d = applyRealtime(d, { table: "decisions", eventType: "INSERT", new: rawDec(3, 10, { command_changed: false, override_applied: true }) });
    expect(d.decisions.map((x) => x.id)).toEqual([3, 1]);
    d = applyRealtime(d, { table: "decisions", eventType: "INSERT", new: rawDec(3, 10, { command_changed: false, override_applied: true }) });
    expect(d.decisions).toHaveLength(2);
    for (let i = 10; i < 70; i++) d = applyRealtime(d, { table: "decisions", eventType: "INSERT", new: rawDec(i, i) });
    expect(d.decisions).toHaveLength(50);
    expect(d.decisions[0].id).toBe(69);
  });

  it("INSERT and UPDATE operator_overrides: pending -> applied by id; unknown params ignored", () => {
    let d = applyRealtime(base(), { table: "operator_overrides", eventType: "INSERT", new: rawOv(1) });
    expect(overrideState(d.overrides[0] as OverrideRow)).toBe("pending");
    d = applyRealtime(d, { table: "operator_overrides", eventType: "INSERT", new: rawOv(2, { param: "dry_max_kw" }) });
    d = applyRealtime(d, { table: "operator_overrides", eventType: "UPDATE", new: rawOv(1, { applied_sim_time: SIM0, applied_decision_id: 9 }) });
    expect(d.overrides.map((o) => o.id)).toEqual([2, 1]);
    expect(overrideState(d.overrides[1])).toBe("applied");
    expect(applyRealtime(d, { table: "operator_overrides", eventType: "INSERT", new: rawOv(3, { param: "bogus" }) })).toBe(d);
  });

  it("UPDATE runs merges into the run (this run only)", () => {
    const d = applyRealtime(base(), { table: "runs", eventType: "UPDATE", new: { id: RUN_ID, status: "finished" } });
    expect(d.run.status).toBe("finished");
    expect(d.run.horizon_min).toBe(1440);
    const other = base();
    expect(applyRealtime(other, { table: "runs", eventType: "UPDATE", new: { id: "x", status: "failed" } })).toBe(other);
    expect(applyRealtime(other, { table: "runs", eventType: "INSERT", new: { id: RUN_ID, status: "failed" } })).toBe(other);
  });

  it("UPDATE faults and alerts upsert by id (clearing a fault)", () => {
    const fault = { id: 4, run_id: RUN_ID, kind: "pump_failure", cleared_at: null };
    let d = applyRealtime(base(), { table: "faults", eventType: "INSERT", new: fault });
    expect(d.faults).toHaveLength(1);
    d = applyRealtime(d, { table: "faults", eventType: "UPDATE", new: { ...fault, cleared_at: SIM0 } });
    expect(d.faults).toHaveLength(1);
    expect(d.faults[0].cleared_at).toBe(SIM0);
    const alert = { id: 8, run_id: RUN_ID, severity: "warning", opened_sim_time: SIM0, resolved_sim_time: null };
    d = applyRealtime(d, { table: "alerts", eventType: "UPDATE", new: alert });
    d = applyRealtime(d, { table: "alerts", eventType: "UPDATE", new: { ...alert, resolved_sim_time: SIM0 } });
    expect(d.alerts).toHaveLength(1);
    expect(d.alerts[0].resolved_sim_time).toBe(SIM0);
    expect(applyRealtime(d, { table: "alerts", eventType: "UPDATE", new: { ...alert, run_id: "other" } })).toBe(d);
  });

  it("ignores DELETE and unknown tables", () => {
    const d = base();
    expect(applyRealtime(d, { table: "faults", eventType: "DELETE", new: { id: 1 } })).toBe(d);
    expect(applyRealtime(d, { table: "commands", eventType: "INSERT", new: { id: 1 } })).toBe(d);
  });
});
