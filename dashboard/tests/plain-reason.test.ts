import { expect, test } from "vitest";
import { plainReason } from "@/lib/plain-reason";

test("rule reason in plain words", () => {
  expect(
    plainReason(
      "Greenhouse 18.2 °C ≥ 18.0 °C heating setpoint → no heat needed; heat store charging up to 120 kW; outdoor -14.3 °C ≤ 15.0 °C → dry cooler up to 600 kW; vent closed; training deferred (no greenhouse heat need); gas boiler backs up below 16.0 °C",
    ),
  ).toBe(
    "Greenhouse is warm enough (18.2 °C), no heat needed; saving up to 120 kW as hot water for later; it is -14.3 °C outside, so outdoor air cooling takes up to 600 kW (no water); moved some computer work to when the greenhouse needs heat.",
  );
  expect(plainReason("baseline: all heat to cooling tower; vent closed; training runs now (baseline never defers); gas boiler holds 18.0 °C")).toBe(
    "No fix: all heat goes to the cooling tower, which evaporates water; the gas boiler keeps the greenhouse at 18.0 °C.",
  );
  expect(plainReason("greenhouse loop pump fault → no heat to greenhouse; vent closed; training runs now (greenhouse pump fault, heat cannot be reused)")).toBe(
    "The greenhouse pump is broken, so no heat can go there.",
  );
  expect(plainReason("something new")).toBe("Something new.");
});
