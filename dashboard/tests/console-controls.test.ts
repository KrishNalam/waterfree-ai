import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  debounce,
  describeOverrideError,
  overrideStatusByParam,
  paramLabel,
  parsePresetKey,
  presetKey,
  restartArgs,
  sliderBounds,
  validateRestartInputs,
} from "@/lib/console-controls";

const DEMO_A = { gh_loop_capacity_kw: 900, dry_max_kw: 600 };
const DEMO_B = { gh_loop_capacity_kw: 500, dry_max_kw: 600 };
const CONSTANTS = { OVERRIDE_SETPOINT_MIN_C: 14, OVERRIDE_SETPOINT_MAX_C: 22 };

describe("sliderBounds", () => {
  it("demo-a sizing (900 / 600)", () => {
    const b = sliderBounds(DEMO_A, CONSTANTS);
    expect(b.heating_setpoint_c).toMatchObject({ min: 14, max: 22 });
    expect(b.gh_max_kw).toMatchObject({ min: 0, max: 900 });
    expect(b.dry_max_kw).toMatchObject({ min: 0, max: 600 });
  });
  it("demo-b sizing (500 / 600)", () => {
    const b = sliderBounds(DEMO_B, CONSTANTS);
    expect(b.gh_max_kw.max).toBe(500);
    expect(b.dry_max_kw.max).toBe(600);
  });
  it("falls back to dccore defaults when constants are missing", () => {
    expect(sliderBounds(DEMO_A, null).heating_setpoint_c).toMatchObject({ min: 14, max: 22 });
    expect(sliderBounds(DEMO_A, { OVERRIDE_SETPOINT_MIN_C: 12, OVERRIDE_SETPOINT_MAX_C: 25 }).heating_setpoint_c).toMatchObject({
      min: 12,
      max: 25,
    });
  });
});

describe("paramLabel", () => {
  it("labels all params", () => {
    expect(paramLabel("heating_setpoint_c")).toBe("Heating setpoint");
    expect(paramLabel("gh_max_kw")).toBe("Max heat to greenhouse");
    expect(paramLabel("dry_max_kw")).toBe("Dry-cooler limit");
  });
});

describe("overrideStatusByParam", () => {
  it("keeps only the newest row per param, regardless of array order", () => {
    const s = overrideStatusByParam([
      { id: 5, param: "gh_max_kw", value: 300, applied_sim_time: "2024-01-15T03:00:00Z" },
      { id: 9, param: "gh_max_kw", value: 400, applied_sim_time: null },
      { id: 7, param: "dry_max_kw", value: 200, applied_sim_time: null },
      { id: 2, param: "gh_max_kw", value: 100, applied_sim_time: "2024-01-15T01:00:00Z" },
    ]);
    expect(s.gh_max_kw).toMatchObject({ id: 9, value: 400 });
    expect(s.dry_max_kw?.id).toBe(7);
    expect(s.heating_setpoint_c).toBeUndefined();
  });
  it("pending until applied_sim_time is set, then applied with the sim time", () => {
    const pending = overrideStatusByParam([{ id: 1, param: "heating_setpoint_c", value: 18, applied_sim_time: null }]);
    expect(pending.heating_setpoint_c).toMatchObject({ applied: false, appliedSimTime: null });
    const applied = overrideStatusByParam([
      { id: 1, param: "heating_setpoint_c", value: 18, applied_sim_time: "2024-01-15T04:10:00Z" },
    ]);
    expect(applied.heating_setpoint_c).toMatchObject({ applied: true, appliedSimTime: "2024-01-15T04:10:00Z" });
  });
  it("a newer pending row supersedes an older applied one", () => {
    const s = overrideStatusByParam([
      { id: 1, param: "dry_max_kw", value: 100, applied_sim_time: "2024-01-15T04:10:00Z" },
      { id: 2, param: "dry_max_kw", value: 150, applied_sim_time: null },
    ]);
    expect(s.dry_max_kw).toMatchObject({ id: 2, applied: false });
  });
});

describe("restartArgs", () => {
  for (const controller of ["none", "rule", "mpc"] as const) {
    it(`one controller: ${controller}`, () => {
      expect(
        restartArgs({ siteId: "site-1", scenarioKey: "madrid-summer", controller, seed: 7, speed: 48 }),
      ).toEqual({
        p_site: "site-1",
        p_scenario_key: "madrid-summer",
        p_controllers: [controller],
        p_seed: 7,
        p_speed: 48,
      });
    });
  }
  it("validates seed and speed", () => {
    expect(validateRestartInputs("1", "24")).toBeNull();
    expect(validateRestartInputs("1.5", "24")).toMatch(/Seed/);
    expect(validateRestartInputs("", "24")).toMatch(/Seed/);
    expect(validateRestartInputs("1", "0")).toMatch(/Speed/);
  });
});

describe("presets and errors", () => {
  it("round-trips preset keys", () => {
    expect(presetKey("phoenix", "winter")).toBe("phoenix-winter");
    expect(parsePresetKey("singapore-summer")).toEqual({ location: "singapore", season: "summer" });
    expect(parsePresetKey("oslo 2024-01-01 to 2024-01-05")).toBeNull();
  });
  it("maps override RPC errors", () => {
    expect(describeOverrideError({ code: "42501" })).toMatch(/operators only/i);
    expect(describeOverrideError({ code: "55000" })).toMatch(/not running/i);
    expect(describeOverrideError({ code: "22023" })).toMatch(/out of range/i);
    expect(describeOverrideError({ message: "boom" })).toBe("boom");
  });
});

describe("debounce", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  it("fires once, 400 ms after the last call, with the last args", () => {
    const fn = vi.fn();
    const d = debounce(fn, 400);
    d(1);
    vi.advanceTimersByTime(300);
    d(2);
    vi.advanceTimersByTime(399);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith(2);
  });
  it("cancel drops the pending call; flush runs it now", () => {
    const fn = vi.fn();
    const d = debounce(fn, 400);
    d("a");
    d.cancel();
    vi.advanceTimersByTime(1000);
    expect(fn).not.toHaveBeenCalled();
    d("b");
    d.flush();
    expect(fn).toHaveBeenCalledWith("b");
  });
});
