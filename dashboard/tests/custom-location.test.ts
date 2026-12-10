import { describe, expect, it } from "vitest";
import {
  controllersFor,
  customScenarioName,
  geocodeUrl,
  latestEndDate,
  parseGeocode,
  speedHintFor,
  THREE_WAY_SPEED,
  validateLatLon,
  validateRange,
} from "@/lib/custom-location";

const TODAY = "2026-12-08";

describe("custom location", () => {
  it("builds the geocoding URL", () => {
    expect(geocodeUrl(" São Paulo ")).toBe("https://geocoding-api.open-meteo.com/v1/search?name=S%C3%A3o%20Paulo&count=5");
  });
  it("parses geocoding results and skips bad rows", () => {
    const r = parseGeocode({
      results: [
        { name: "Stockholm", latitude: 59.3293, longitude: 18.0686, admin1: "Stockholm", country: "Sweden" },
        { name: "bad" },
        null,
      ],
    });
    expect(r).toEqual([{ label: "Stockholm, Stockholm, Sweden", name: "Stockholm", lat: 59.3293, lon: 18.0686 }]);
    expect(parseGeocode({})).toEqual([]);
    expect(parseGeocode(null)).toEqual([]);
  });
  it("latest end date is today - 5", () => {
    expect(latestEndDate(TODAY)).toBe("2026-12-03");
    expect(latestEndDate("2026-03-02")).toBe("2026-02-25");
  });
  it("validates the date range (<= 14 days, end <= today - 5)", () => {
    expect(validateRange("2026-11-20", "2026-12-03", TODAY)).toBeNull(); // 14 days, end = today-5
    expect(validateRange("2026-11-19", "2026-12-03", TODAY)).toMatch(/at most 14/);
    expect(validateRange("2026-11-25", "2026-12-04", TODAY)).toMatch(/archive lag/);
    expect(validateRange("2026-11-10", "2026-11-09", TODAY)).toMatch(/before the start/);
    expect(validateRange("", "2026-11-09", TODAY)).toMatch(/Enter/);
    expect(validateRange("2026-02-30", "2026-03-01", TODAY)).toMatch(/Enter/);
    expect(validateRange("2024-01-15", "2024-01-15", TODAY)).toBeNull(); // 1 day
  });
  it("validates lat/lon", () => {
    expect(validateLatLon(59, 18)).toBeNull();
    expect(validateLatLon(91, 0)).toMatch(/Latitude/);
    expect(validateLatLon(0, -181)).toMatch(/Longitude/);
    expect(validateLatLon(Number.NaN, 0)).toMatch(/Latitude/);
  });
  it("maps controller choice to request_run arrays", () => {
    expect(controllersFor("none")).toEqual(["none"]);
    expect(controllersFor("rule")).toEqual(["rule"]);
    expect(controllersFor("mpc")).toEqual(["mpc"]);
    expect(controllersFor("all")).toEqual(["none", "rule", "mpc"]);
  });
  it("shows the 12x speed hint only for the three-way compare", () => {
    expect(THREE_WAY_SPEED).toBe(12);
    expect(speedHintFor("all")).toMatch(/12x/);
    expect(speedHintFor("mpc")).toBeNull();
    expect(speedHintFor("none")).toBeNull();
  });
  it("names custom scenarios", () => {
    expect(customScenarioName("Oslo", "2024-01-01", "2024-01-07")).toBe("Oslo 2024-01-01 to 2024-01-07");
  });
});
