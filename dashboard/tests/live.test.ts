import { describe, expect, it } from "vitest";
import {
  activeFaultKinds,
  describeRpcError,
  formatSimTime,
  isUuid,
  mergeReadings,
  orderAlerts,
  refLinesFromConfig,
  upsertById,
  type ReadingPoint,
} from "@/lib/live";

const T0 = Date.parse("2024-01-15T00:00:00Z");
const pt = (min: number, over: Partial<ReadingPoint> = {}): ReadingPoint => ({
  t: T0 + min * 60_000,
  it_kw: 700,
  q_gh_kw: 500,
  q_dry_kw: 100,
  q_tower_kw: 100,
  gh_temp_c: 18,
  t_out_c: -5,
  it_kwh_cum: min * (700 / 60),
  water_l_cum: min,
  ...over,
});
describe("mergeReadings", () => {
  it("appends newer rows (fast path) without mutating the input", () => {
    const base = [pt(0), pt(1)];
    const out = mergeReadings(base, [pt(2), pt(3)]);
    expect(out.map((p) => p.t)).toEqual([0, 1, 2, 3].map((m) => T0 + m * 60_000));
    expect(base).toHaveLength(2);
  });
  it("dedupes by sim_time, later arrival wins, and sorts", () => {
    const out = mergeReadings([pt(0), pt(2)], [pt(2, { it_kw: 999 }), pt(1), pt(1)]);
    expect(out.map((p) => p.t)).toEqual([0, 1, 2].map((m) => T0 + m * 60_000));
    expect(out[2].it_kw).toBe(999);
  });
  it("is idempotent for replayed rows and returns the same array for empty input", () => {
    const base = [pt(0), pt(1)];
    expect(mergeReadings(base, [])).toBe(base);
    expect(mergeReadings(base, [pt(0), pt(1)])).toHaveLength(2);
  });
});

describe("refLinesFromConfig", () => {
  it("reads site_config", () => {
    expect(
      refLinesFromConfig({ band_low_c: 15, heating_setpoint_c: 19, vent_setpoint_c: 27, band_high_c: 29 }, {}),
    ).toEqual({ band_low: 15, heating: 19, vent: 27, band_high: 29 });
  });
  it("falls back to dccore defaults in runs.constants, else null", () => {
    const c = { DEFAULT_BAND_LOW_C: 16, DEFAULT_HEATING_SETPOINT_C: 18, DEFAULT_VENT_SETPOINT_C: 26, DEFAULT_BAND_HIGH_C: 28 };
    expect(refLinesFromConfig({}, c)).toEqual({ band_low: 16, heating: 18, vent: 26, band_high: 28 });
    expect(refLinesFromConfig(null, null)).toEqual({ band_low: null, heating: null, vent: null, band_high: null });
  });
});

describe("orderAlerts", () => {
  const a = (id: number, severity: string, opened: string, resolved: string | null) => ({
    id,
    severity,
    opened_sim_time: opened,
    resolved_sim_time: resolved,
  });
  it("open first (critical, then newest), then resolved newest first", () => {
    const out = orderAlerts([
      a(1, "warning", "2024-01-15T01:00:00Z", "2024-01-15T02:00:00Z"),
      a(2, "warning", "2024-01-15T03:00:00Z", null),
      a(3, "critical", "2024-01-15T01:30:00Z", null),
      a(4, "warning", "2024-01-15T04:00:00Z", "2024-01-15T05:00:00Z"),
      a(5, "warning", "2024-01-15T03:30:00Z", null),
    ]);
    expect(out.map((x) => x.id)).toEqual([3, 5, 2, 4, 1]);
  });
});

describe("faults / upsert", () => {
  const d = (id: number) => ({ id, reason: `reason ${id}` });
  it("upsertById replaces by id", () => {
    const out = upsertById([d(1), d(2)], [{ ...d(2), reason: "new" }, d(3)]);
    expect(out).toHaveLength(3);
    expect(out.find((x) => x.id === 2)!.reason).toBe("new");
  });
  it("activeFaultKinds ignores cleared faults", () => {
    const s = activeFaultKinds([
      { kind: "pump_failure", cleared_at: null },
      { kind: "sensor_dropout", cleared_at: "2024-01-01T00:00:00Z" },
    ]);
    expect([...s]).toEqual(["pump_failure"]);
  });
});

describe("misc", () => {
  it("describeRpcError", () => {
    expect(describeRpcError({ code: "23505", message: "dup" })).toMatch(/already active/);
    expect(describeRpcError({ code: "42501", message: "x" })).toMatch(/not allowed/);
    expect(describeRpcError({ message: "boom" })).toBe("boom");
    expect(describeRpcError(null)).toBe("Unknown error");
  });
  it("isUuid", () => {
    expect(isUuid("3f2b8c1e-6d7a-4b1e-9c11-0a1b2c3d4e5f")).toBe(true);
    expect(isUuid("nope")).toBe(false);
    expect(isUuid("../etc")).toBe(false);
  });
  it("formatSimTime", () => {
    expect(formatSimTime("2024-01-15T03:20:00+00:00")).toBe("2024-01-15 03:20Z");
    expect(formatSimTime(T0)).toBe("2024-01-15 00:00Z");
    expect(formatSimTime("x")).toBe("—");
  });
});
