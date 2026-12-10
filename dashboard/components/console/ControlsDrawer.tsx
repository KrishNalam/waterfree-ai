"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  createScenarioArgs,
  CustomLocationFields,
  EMPTY_CUSTOM_LOCATION,
  resolveCustomLocation,
  type CustomLocationState,
} from "@/components/CustomLocationFields";
import type { OverrideParam, OverrideRow, RunRow } from "@/lib/console";
import {
  CONTROLLER_KEYS,
  debounce,
  describeOverrideError,
  OVERRIDE_PARAMS,
  overrideStatusByParam,
  paramLabel,
  PARAM_UNITS,
  parsePresetKey,
  PRESET_LOCATIONS,
  PRESET_SEASONS,
  presetKey,
  restartArgs,
  sliderBounds,
  validateRestartInputs,
  type ControllerKey,
  type SiteSizing,
} from "@/lib/console-controls";
import { activeFaultKinds, describeRpcError, FAULT_KINDS, FAULT_LABELS, formatSimTime, type FaultRow } from "@/lib/live";
import { createClient } from "@/lib/supabase/client";
import styles from "./ControlsDrawer.module.css";

const CUSTOM = "__custom__";
const KEEP = "__keep__"; // the run's current (non-preset) scenario
const COMMIT_DEBOUNCE_MS = 400;

export type ControlsDrawerProps = {
  run: Pick<RunRow, "id" | "status" | "scenario_key" | "controller" | "seed" | "speed" | "constants">;
  site: SiteSizing & { id: string; slug: string; heating_setpoint_c?: number };
  overrides: OverrideRow[];
  faults: FaultRow[];
  isOperator: boolean;
  onClose: () => void;
};

function sliderStart(param: OverrideParam, run: ControlsDrawerProps["run"], site: ControlsDrawerProps["site"], newest: number | undefined, max: number): number {
  if (newest !== undefined) return newest;
  if (param === "heating_setpoint_c") {
    const sp = site.heating_setpoint_c;
    return typeof sp === "number" ? sp : 18;
  }
  return max;
}

function OverrideSlider({
  param,
  bound,
  initial,
  status,
  disabled,
  onCommit,
}: {
  param: OverrideParam;
  bound: { min: number; max: number; step: number };
  initial: number;
  status: { applied: boolean; appliedSimTime: string | null } | undefined;
  disabled: boolean;
  onCommit: (param: OverrideParam, value: number) => Promise<string | null>;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const valueRef = useRef(value);
  valueRef.current = value;
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;
  const commit = useMemo(
    () =>
      debounce(async () => {
        setError(null);
        const err = await commitRef.current(param, valueRef.current);
        if (err) setError(err);
        else setSent(true);
      }, COMMIT_DEBOUNCE_MS),
    [param],
  );
  useEffect(() => () => commit.cancel(), [commit]);

  const unit = PARAM_UNITS[param];
  const pending = status ? !status.applied : sent;
  return (
    <div className={styles["con-drawer-slider"]}>
      <div className={styles["con-drawer-slider-row"]}>
        <label htmlFor={`con-drawer-${param}`}>{paramLabel(param)}</label>
        <span className={styles["con-drawer-value"]}>
          {value} {unit}
        </span>
      </div>
      <input
        id={`con-drawer-${param}`}
        className={styles["con-drawer-range"]}
        type="range"
        min={bound.min}
        max={bound.max}
        step={bound.step}
        value={value}
        disabled={disabled}
        onChange={(e) => {
          setValue(Number(e.target.value));
          setSent(false);
        }}
        onPointerUp={() => commit()}
        onKeyUp={() => commit()}
        onTouchEnd={() => commit()}
        onBlur={() => commit.flush()}
      />
      {status || sent ? (
        <div
          className={`${styles["con-drawer-status"]} ${pending ? styles["con-drawer-status-pending"] : styles["con-drawer-status-applied"]}`}
        >
          {pending ? "pending" : `applied at ${formatSimTime(status?.appliedSimTime ?? "")}`}
        </div>
      ) : null}
      {error ? (
        <div className={styles["con-drawer-error"]} role="alert">
          {error}
        </div>
      ) : null}
    </div>
  );
}

export function ControlsDrawer({ run, site, overrides, faults, isOperator, onClose }: ControlsDrawerProps) {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);
  const active = run.status === "requested" || run.status === "running";

  // Esc closes.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  // --- start-of-run settings (restart) ---
  const preset = parsePresetKey(run.scenario_key);
  const [location, setLocation] = useState(preset ? preset.location : KEEP);
  const [season, setSeason] = useState<"winter" | "summer">(preset ? preset.season : "winter");
  const [controller, setController] = useState<ControllerKey>(
    (CONTROLLER_KEYS as readonly string[]).includes(run.controller) ? (run.controller as ControllerKey) : "rule",
  );
  const [seed, setSeed] = useState(String(run.seed));
  const [speed, setSpeed] = useState(String(run.speed));
  const today = useMemo(() => new Date().toISOString().slice(0, 10), []);
  const [custom, setCustom] = useState<CustomLocationState>(EMPTY_CUSTOM_LOCATION);
  const [restartError, setRestartError] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);

  async function restart() {
    setRestartError(null);
    const bad = validateRestartInputs(seed, speed);
    if (bad) return setRestartError(bad);
    setRestarting(true);
    try {
      let scenarioKey = run.scenario_key;
      if (location === CUSTOM) {
        const resolved = resolveCustomLocation(custom, today);
        if ("error" in resolved) return setRestartError(resolved.error);
        const { data, error } = await supabase.rpc("create_scenario", createScenarioArgs(resolved.value, site.id));
        if (error) return setRestartError(describeRpcError(error));
        scenarioKey = data;
      } else if (location !== KEEP) {
        scenarioKey = presetKey(location, season);
      }
      if (active) {
        const { error } = await supabase.rpc("stop_run", { p_run: run.id });
        if (error) return setRestartError(`Stop failed: ${describeRpcError(error)}`);
      }
      const { data: ids, error } = await supabase.rpc(
        "request_run",
        restartArgs({ siteId: site.id, scenarioKey, controller, seed: Number(seed), speed: Number(speed) }),
      );
      if (error) return setRestartError(describeRpcError(error));
      if (!ids || ids.length === 0) return setRestartError("The new run was not created.");
      onClose();
      router.push(`/sites/${site.slug}/runs/${ids[0]}`);
    } finally {
      setRestarting(false);
    }
  }

  // --- live sliders ---
  const bounds = useMemo(() => sliderBounds(site, run.constants), [site, run.constants]);
  const statuses = useMemo(() => overrideStatusByParam(overrides), [overrides]);
  const slidersDisabled = !isOperator || !active;

  async function commitOverride(param: OverrideParam, value: number): Promise<string | null> {
    const { error } = await supabase.rpc("set_override", { p_run: run.id, p_param: param, p_value: value });
    return error ? describeOverrideError(error) : null;
  }

  // --- faults / stop ---
  const activeKinds = useMemo(() => activeFaultKinds(faults), [faults]);
  const [busy, setBusy] = useState<string | null>(null);
  const [ctlError, setCtlError] = useState<string | null>(null);

  async function toggleFault(kind: string, isActive: boolean) {
    setBusy(kind);
    setCtlError(null);
    const { error } = isActive
      ? await supabase.rpc("clear_fault", { p_run: run.id, p_kind: kind })
      : await supabase.rpc("inject_fault", { p_run: run.id, p_kind: kind });
    if (error) setCtlError(`${isActive ? "Clear" : "Inject"} ${kind} failed: ${describeRpcError(error)}`);
    setBusy(null);
  }

  async function stop() {
    setBusy("stop");
    setCtlError(null);
    const { error } = await supabase.rpc("stop_run", { p_run: run.id });
    if (error) setCtlError(`Stop failed: ${describeRpcError(error)}`);
    setBusy(null);
  }

  return (
    <div className={styles["con-drawer-root"]}>
      <div className={styles["con-drawer-scrim"]} onClick={onClose} aria-hidden="true" />
      <aside className={styles["con-drawer"]} role="dialog" aria-modal="true" aria-label="Controls">
        <div className={styles["con-drawer-head"]}>
          <h2 className={styles["con-drawer-title"]}>Controls</h2>
          <button type="button" className="secondary" onClick={onClose} aria-label="Close controls">
            Close
          </button>
        </div>

        <section className={styles["con-drawer-section"]}>
          <h3 className={styles["con-drawer-h"]}>Live settings</h3>
          {!isOperator ? (
            <p className={styles["con-drawer-warn"]}>
              Viewer access: only operators of this site can change settings or restart the run. Fault buttons below still work.
            </p>
          ) : !active ? (
            <p className={styles["con-drawer-note"]}>The run is {run.status}; live settings are only available while it is running.</p>
          ) : null}
          {OVERRIDE_PARAMS.map((p) => (
            <OverrideSlider
              key={p}
              param={p}
              bound={bounds[p]}
              initial={sliderStart(p, run, site, statuses[p]?.value, bounds[p].max)}
              status={statuses[p]}
              disabled={slidersDisabled}
              onCommit={commitOverride}
            />
          ))}
          <p className={styles["con-drawer-note"]}>
            Sliders apply on release. Overrides cannot be cleared — to undo one, set the value back.
          </p>
        </section>

        <section className={styles["con-drawer-section"]}>
          <h3 className={styles["con-drawer-h"]}>Faults</h3>
          <div className={styles["con-drawer-faults"]}>
            {FAULT_KINDS.map((k) => {
              const on = activeKinds.has(k);
              return (
                <button key={k} type="button" className="secondary" disabled={busy !== null || !active} onClick={() => toggleFault(k, on)}>
                  {busy === k ? "Working…" : `${on ? "Clear" : "Inject"}: ${FAULT_LABELS[k]}`}
                </button>
              );
            })}
            {active ? (
              <button type="button" className="secondary" disabled={busy !== null} onClick={stop}>
                {busy === "stop" ? "Stopping…" : "Stop run"}
              </button>
            ) : null}
          </div>
          {ctlError ? (
            <p className={styles["con-drawer-error"]} role="alert">
              {ctlError}
            </p>
          ) : null}
        </section>

        <section className={styles["con-drawer-section"]}>
          <h3 className={styles["con-drawer-h"]}>Start-of-run settings</h3>
          <p className={styles["con-drawer-note"]}>These restart the run: the current run is stopped and a new one starts.</p>
          <div className={styles["con-drawer-grid"]}>
            <label>
              Climate
              <select value={location} disabled={!isOperator || restarting} onChange={(e) => setLocation(e.target.value)}>
                {preset ? null : <option value={KEEP}>{run.scenario_key} (current)</option>}
                {PRESET_LOCATIONS.map((l) => (
                  <option key={l.key} value={l.key}>
                    {l.label}
                  </option>
                ))}
                <option value={CUSTOM}>Custom location…</option>
              </select>
            </label>
            <label>
              Season
              <select
                value={season}
                disabled={!isOperator || restarting || location === CUSTOM || location === KEEP}
                onChange={(e) => setSeason(e.target.value as "winter" | "summer")}
              >
                {PRESET_SEASONS.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
            {location === CUSTOM ? (
              <CustomLocationFields value={custom} onChange={setCustom} today={today} disabled={!isOperator || restarting} />
            ) : null}
            <label>
              Controller
              <select value={controller} disabled={!isOperator || restarting} onChange={(e) => setController(e.target.value as ControllerKey)}>
                {CONTROLLER_KEYS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Speed (sim-min per second)
              <input type="number" step="any" min={0} value={speed} disabled={!isOperator || restarting} onChange={(e) => setSpeed(e.target.value)} />
            </label>
            <label>
              Seed
              <input type="number" step={1} value={seed} disabled={!isOperator || restarting} onChange={(e) => setSeed(e.target.value)} />
            </label>
            <button type="button" className={styles["con-drawer-span"]} disabled={!isOperator || restarting} onClick={() => void restart()}>
              {restarting ? "Restarting…" : "Restart run"}
            </button>
          </div>
          {restartError ? (
            <p className={styles["con-drawer-error"]} role="alert">
              {restartError}
            </p>
          ) : null}
        </section>
      </aside>
    </div>
  );
}
