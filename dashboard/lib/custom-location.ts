// Custom-location helpers for the Start-run form (ARCH: GATE-2 ADDITION). Pure, so they are unit-tested.

export const GEOCODE_BASE = "https://geocoding-api.open-meteo.com/v1/search";
export const MAX_RANGE_DAYS = 14;
export const ARCHIVE_LAG_DAYS = 5;

export type GeoResult = { label: string; name: string; lat: number; lon: number };

export function geocodeUrl(query: string): string {
  return `${GEOCODE_BASE}?name=${encodeURIComponent(query.trim())}&count=5`;
}

/** Parse an Open-Meteo geocoding response; ignores malformed rows. */
export function parseGeocode(json: unknown): GeoResult[] {
  const results = (json as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) return [];
  const out: GeoResult[] = [];
  for (const r of results) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    if (typeof o.name !== "string" || typeof o.latitude !== "number" || typeof o.longitude !== "number") continue;
    const parts = [o.name, o.admin1, o.country].filter((p): p is string => typeof p === "string" && p.length > 0);
    out.push({ label: parts.join(", "), name: o.name, lat: o.latitude, lon: o.longitude });
  }
  return out;
}

export function isIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function dayNumber(s: string): number {
  return Math.round(new Date(`${s}T00:00:00Z`).getTime() / 86_400_000);
}

/** UTC date string `days` before `today` (YYYY-MM-DD). */
export function daysBefore(today: string, days: number): string {
  return new Date((dayNumber(today) - days) * 86_400_000).toISOString().slice(0, 10);
}

/** Latest allowed end date: today − 5 (archive lag). */
export function latestEndDate(today: string): string {
  return daysBefore(today, ARCHIVE_LAG_DAYS);
}

/** Returns an error message, or null when the range satisfies create_scenario's checks. */
export function validateRange(start: string, end: string, today: string): string | null {
  if (!isIsoDate(start) || !isIsoDate(end)) return "Enter start and end dates.";
  const span = dayNumber(end) - dayNumber(start) + 1;
  if (span < 1) return "End date must not be before the start date.";
  if (span > MAX_RANGE_DAYS) return `Range must be at most ${MAX_RANGE_DAYS} days.`;
  if (end > latestEndDate(today)) return `End date must be on or before ${latestEndDate(today)} (weather archive lag).`;
  return null;
}

export function validateLatLon(lat: number, lon: number): string | null {
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) return "Latitude must be between -90 and 90.";
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) return "Longitude must be between -180 and 180.";
  return null;
}

export function customScenarioName(locationName: string, start: string, end: string): string {
  return `${locationName} ${start} to ${end}`;
}

export type ControllerChoice = "none" | "rule" | "mpc" | "all";
export const THREE_WAY_SPEED = 12;
export function controllersFor(choice: ControllerChoice): string[] {
  return choice === "all" ? ["none", "rule", "mpc"] : [choice];
}

/** Hint under the speed field for a three-way compare (Gate-2 Q10: three live runs at once; 12x on erebus). */
export function speedHintFor(choice: ControllerChoice): string | null {
  return choice === "all"
    ? `Three-way compare launches three live runs at once; ${THREE_WAY_SPEED}x is recommended (it keeps all three runs keeping up).`
    : null;
}
