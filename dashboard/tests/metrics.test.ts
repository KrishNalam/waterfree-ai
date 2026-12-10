import { describe, expect, it } from "vitest";
import { formatKwh, formatL, waterFactorFromConstants, waterSavedL } from "@/lib/metrics";

describe("metrics", () => {
  it("waterSavedL vector: it 1000 kWh, water 500 L, wf 1.991 -> 1491 L", () => {
    expect(waterSavedL(1000, 500, 1.991)).toBeCloseTo(1491, 6);
  });
  it("uses the supplied water factor", () => {
    expect(waterSavedL(100, 0, 2)).toBe(200);
  });
  it("formatL", () => {
    expect(formatL(1491)).toBe("1,491 L");
    expect(formatL(1_234_000)).toBe("1.23 ML");
    expect(formatL(Number.NaN)).toBe("—");
  });
  it("formatKwh", () => {
    expect(formatKwh(950.4)).toBe("950 kWh");
    expect(formatKwh(12_345)).toBe("12.3 MWh");
    expect(formatKwh(2_500_000)).toBe("2.5 GWh");
  });
  it("reads the water factor from runs.constants", () => {
    expect(waterFactorFromConstants({ WATER_FACTOR_L_PER_KWH: 1.5 })).toBe(1.5);
    expect(waterFactorFromConstants({})).toBeNull();
    expect(waterFactorFromConstants(null)).toBeNull();
  });
});
