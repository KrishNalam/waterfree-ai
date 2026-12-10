/**
 * Pure helpers for the console Controls drawer (ARCH "Live operator overrides" + "Console" row Controls drawer).
 * No React, no Supabase calls. Mid-run: heating setpoint / max heat to greenhouse / dry-cooler limit via set_override.
 * Start-of-run (restart): climate preset, controller, speed, seed.
 */
import { describeRpcError } from "@/lib/live";
import type { OverrideParam, OverrideRow } from "@/lib/console";

export const OVERRIDE_PARAMS: readonly OverrideParam[] = ["heating_setpoint_c", "gh_max_kw", "dry_max_kw"];

export const PARAM_LABELS: Record<OverrideParam, string> = {
  heating_setpoint_c: "Heating setpoint",
  gh_max_kw: "Max heat to greenhouse",
  dry_max_kw: "Dry-cooler limit",
};

export const PARAM_UNITS: Record<OverrideParam, string> = {
  heating_setpoint_c: "°C",
  gh_max_kw: "kW",
  dry_max_kw: "kW",
};

export function paramLabel(param: OverrideParam): string {
  return PARAM_LABELS[param];
}

// dccore OVERRIDE_SETPOINT_MIN_C / _MAX_C (defaults when runs.constants lacks them).
export const DEFAULT_SETPOINT_MIN_C = 14;
export const DEFAULT_SETPOINT_MAX_C = 22;

export type SliderBound = { min: number; max: number; step: number };
export type SliderBounds = Record<OverrideParam, SliderBound>;

/** The site columns the sliders need (sizing). */
export type SiteSizing = { gh_loop_capacity_kw: number; dry_max_kw: number };

function constNum(constants: unknown, key: string): number | null {
  if (!constants || typeof constants !== "object") return null;
  const v = (constants as Record<string, unknown>)[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/**
 * Slider ranges = `override_bounds` (ARCH): setpoint -> [OVERRIDE_SETPOINT_MIN_C, OVERRIDE_SETPOINT_MAX_C] from `runs.constants`
 * (dccore defaults when absent); gh_max_kw -> [0, gh_loop_capacity_kw]; dry_max_kw -> [0, dry_max_kw].
 */
export function sliderBounds(site: SiteSizing, constants: unknown): SliderBounds {
  return {
    heating_setpoint_c: {
      min: constNum(constants, "OVERRIDE_SETPOINT_MIN_C") ?? DEFAULT_SETPOINT_MIN_C,
      max: constNum(constants, "OVERRIDE_SETPOINT_MAX_C") ?? DEFAULT_SETPOINT_MAX_C,
      step: 0.5,
    },
    gh_max_kw: { min: 0, max: site.gh_loop_capacity_kw, step: 10 },
    dry_max_kw: { min: 0, max: site.dry_max_kw, step: 10 },
  };
}

export type OverrideStatus = {
  id: number;
  value: number;
  /** false until `applied_sim_time` is set by dcctl.live. */
  applied: boolean;
  appliedSimTime: string | null;
};

/** Newest row (highest id) per param, with its pending/applied state. Params without rows are absent. */
export function overrideStatusByParam(
  overrides: readonly Pick<OverrideRow, "id" | "param" | "value" | "applied_sim_time">[],
): Partial<Record<OverrideParam, OverrideStatus>> {
  const out: Partial<Record<OverrideParam, OverrideStatus>> = {};
  for (const o of overrides) {
    const cur = out[o.param];
    if (cur && cur.id >= o.id) continue;
    out[o.param] = {
      id: o.id,
      value: o.value,
      applied: o.applied_sim_time !== null && o.applied_sim_time !== undefined,
      appliedSimTime: o.applied_sim_time ?? null,
    };
  }
  return out;
}

export type ControllerKey = "none" | "rule" | "mpc";
export const CONTROLLER_KEYS: readonly ControllerKey[] = ["none", "rule", "mpc"];

export type RestartSettings = {
  siteId: string;
  scenarioKey: string;
  controller: ControllerKey;
  seed: number;
  speed: number;
};

/** `request_run` payload for a restart: exactly one controller, same site (StartRunForm uses the same argument names). */
export function restartArgs(s: RestartSettings): {
  p_site: string;
  p_scenario_key: string;
  p_controllers: string[];
  p_seed: number;
  p_speed: number;
} {
  return {
    p_site: s.siteId,
    p_scenario_key: s.scenarioKey,
    p_controllers: [s.controller],
    p_seed: s.seed,
    p_speed: s.speed,
  };
}

/** Error message for seed / speed text inputs, or null when both are valid. */
export function validateRestartInputs(seed: string, speed: string): string | null {
  if (seed.trim() === "" || !Number.isInteger(Number(seed))) return "Seed must be an integer.";
  if (speed.trim() === "" || !(Number(speed) > 0)) return "Speed must be greater than 0.";
  return null;
}

export const PRESET_LOCATIONS: readonly { key: string; label: string }[] = [
  { key: "stockholm", label: "Stockholm" },
  { key: "madrid", label: "Madrid" },
  { key: "phoenix", label: "Phoenix" },
  { key: "singapore", label: "Singapore" },
];
export const PRESET_SEASONS: readonly { key: "winter" | "summer"; label: string }[] = [
  { key: "winter", label: "Winter" },
  { key: "summer", label: "Summer" },
];

/** `madrid` + `summer` -> `madrid-summer` (ARCH climate presets). */
export function presetKey(location: string, season: string): string {
  return `${location}-${season}`;
}

/** Splits a preset scenario key back to its location / season, or null for custom scenarios. */
export function parsePresetKey(key: string): { location: string; season: "winter" | "summer" } | null {
  const m = /^([a-z]+)-(winter|summer)$/.exec(key);
  if (!m || !PRESET_LOCATIONS.some((l) => l.key === m[1])) return null;
  return { location: m[1], season: m[2] as "winter" | "summer" };
}

/** Message for a set_override RPC error: 42501 operators only, 55000 run not running, 22023 out of range. */
export function describeOverrideError(err: { message?: string; code?: string } | null | undefined): string {
  switch (err?.code) {
    case "42501":
      return "Operators only: you are not an operator for this site.";
    case "55000":
      return "The run is not running.";
    case "22023":
      return "Value out of range.";
    default:
      return describeRpcError(err);
  }
}

export type Debounced<A extends unknown[]> = ((...args: A) => void) & { cancel: () => void; flush: () => void };

/** Trailing-edge debounce; `cancel` drops a pending call, `flush` runs it now. */
export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number): Debounced<A> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: A | null = null;
  const run = () => {
    timer = null;
    const a = pending;
    pending = null;
    if (a) fn(...a);
  };
  const d = ((...args: A) => {
    pending = args;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(run, ms);
  }) as Debounced<A>;
  d.cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    pending = null;
  };
  d.flush = () => {
    if (timer !== null) clearTimeout(timer);
    if (pending) run();
  };
  return d;
}
