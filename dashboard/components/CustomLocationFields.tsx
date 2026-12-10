"use client";

import { useState } from "react";
import {
  customScenarioName,
  geocodeUrl,
  latestEndDate,
  parseGeocode,
  validateLatLon,
  validateRange,
  type GeoResult,
} from "@/lib/custom-location";

/** Form state of the custom-location fields; owned by the parent so it can resolve it on submit. */
export type CustomLocationState = {
  query: string;
  picked: GeoResult | null;
  useLatLon: boolean;
  lat: string;
  lon: string;
  start: string;
  end: string;
};

export const EMPTY_CUSTOM_LOCATION: CustomLocationState = {
  query: "",
  picked: null,
  useLatLon: false,
  lat: "",
  lon: "",
  start: "",
  end: "",
};

export type ResolvedCustomLocation = {
  place: { name: string; lat: number; lon: number };
  start: string;
  end: string;
  scenarioName: string;
};

/** Validates the custom fields (same rules as the Start-run form); returns the place + dates or an error message. */
export function resolveCustomLocation(
  s: CustomLocationState,
  today: string,
): { error: string } | { value: ResolvedCustomLocation } {
  let place: { name: string; lat: number; lon: number };
  if (s.useLatLon) {
    const la = Number(s.lat);
    const lo = Number(s.lon);
    const bad = s.lat.trim() === "" || s.lon.trim() === "" ? "Enter latitude and longitude." : validateLatLon(la, lo);
    if (bad) return { error: bad };
    place = { name: `${la.toFixed(2)}, ${lo.toFixed(2)}`, lat: la, lon: lo };
  } else {
    if (!s.picked) return { error: "Search for a city and pick one, or enter lat/lon." };
    place = s.picked;
  }
  const rangeErr = validateRange(s.start, s.end, today);
  if (rangeErr) return { error: rangeErr };
  return { value: { place, start: s.start, end: s.end, scenarioName: customScenarioName(place.name, s.start, s.end) } };
}

/** The `create_scenario` rpc arguments for a resolved custom location. */
export function createScenarioArgs(r: ResolvedCustomLocation, siteId: string) {
  return {
    p_name: r.scenarioName,
    p_location_name: r.place.name,
    p_lat: r.place.lat,
    p_lon: r.place.lon,
    p_start: r.start,
    p_end: r.end,
    p_site: siteId,
  };
}

/**
 * City search / lat-lon / date-range fields for a custom-location scenario. Shared by StartRunForm and the console
 * Controls drawer. Renders grid children (use inside a grid container); `span-all` spans the full row.
 */
export function CustomLocationFields({
  value,
  onChange,
  today,
  disabled = false,
}: {
  value: CustomLocationState;
  onChange: (next: CustomLocationState) => void;
  today: string;
  disabled?: boolean;
}) {
  const maxEnd = latestEndDate(today);
  const [matches, setMatches] = useState<GeoResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const set = (patch: Partial<CustomLocationState>) => onChange({ ...value, ...patch });

  async function search() {
    setSearchError(null);
    if (value.query.trim().length < 2) {
      setSearchError("Type at least 2 characters of a city name.");
      return;
    }
    setSearching(true);
    try {
      const res = await fetch(geocodeUrl(value.query));
      if (!res.ok) throw new Error(`geocoding failed (${res.status})`);
      const found = parseGeocode(await res.json());
      setMatches(found);
      set({ picked: found[0] ?? null });
      if (found.length === 0) setSearchError("No matching places found.");
    } catch (e) {
      setSearchError(e instanceof Error ? e.message : String(e));
    } finally {
      setSearching(false);
    }
  }

  return (
    <>
      <label className="span-all" style={{ flexDirection: "row", alignItems: "center", gap: ".5rem" }}>
        <input
          type="checkbox"
          checked={value.useLatLon}
          disabled={disabled}
          onChange={(e) => set({ useLatLon: e.target.checked })}
        />
        Enter latitude / longitude instead of a city name
      </label>
      {value.useLatLon ? (
        <>
          <label>
            Latitude
            <input type="number" step="any" value={value.lat} disabled={disabled} onChange={(e) => set({ lat: e.target.value })} />
          </label>
          <label>
            Longitude
            <input type="number" step="any" value={value.lon} disabled={disabled} onChange={(e) => set({ lon: e.target.value })} />
          </label>
        </>
      ) : (
        <>
          <label>
            City
            <input
              value={value.query}
              disabled={disabled}
              onChange={(e) => set({ query: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void search();
                }
              }}
              placeholder="e.g. Oslo"
            />
          </label>
          <button type="button" className="secondary" onClick={() => void search()} disabled={disabled || searching}>
            Search
          </button>
          {matches.length > 0 ? (
            <label className="span-all">
              Pick a place
              <select
                value={value.picked ? `${value.picked.lat},${value.picked.lon}` : ""}
                disabled={disabled}
                onChange={(e) => set({ picked: matches.find((m) => `${m.lat},${m.lon}` === e.target.value) ?? null })}
              >
                {matches.map((m) => (
                  <option key={`${m.lat},${m.lon}`} value={`${m.lat},${m.lon}`}>
                    {m.label} ({m.lat.toFixed(2)}, {m.lon.toFixed(2)})
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {searchError ? <p className="error span-all" role="alert">{searchError}</p> : null}
        </>
      )}
      <label>
        Start date
        <input type="date" max={maxEnd} value={value.start} disabled={disabled} onChange={(e) => set({ start: e.target.value })} />
      </label>
      <label>
        End date (≤ {maxEnd}, at most 14 days)
        <input type="date" max={maxEnd} value={value.end} disabled={disabled} onChange={(e) => set({ end: e.target.value })} />
      </label>
    </>
  );
}
