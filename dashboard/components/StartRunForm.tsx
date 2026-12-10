"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { controllersFor, speedHintFor, type ControllerChoice } from "@/lib/custom-location";
import {
  createScenarioArgs,
  CustomLocationFields,
  EMPTY_CUSTOM_LOCATION,
  resolveCustomLocation,
  type CustomLocationState,
} from "@/components/CustomLocationFields";
import { createClient } from "@/lib/supabase/client";

const CUSTOM = "__custom__";

export function StartRunForm({ siteId, siteSlug, scenarios }: { siteId: string; siteSlug: string; scenarios: { key: string; name: string }[] }) {
  const router = useRouter();
  const [scenario, setScenario] = useState(scenarios[0]?.key ?? CUSTOM);
  const [controller, setController] = useState<ControllerChoice>("all");
  const [seed, setSeed] = useState("1");
  const [speed, setSpeed] = useState("24");

  // custom location (fields shared with the console Controls drawer)
  const today = new Date().toISOString().slice(0, 10);
  const [custom, setCustom] = useState<CustomLocationState>(EMPTY_CUSTOM_LOCATION);

  const speedHint = speedHintFor(controller);

  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setInfo(null);
    const seedN = Number(seed);
    const speedN = Number(speed);
    if (!Number.isInteger(seedN)) return setError("Seed must be an integer.");
    if (!(speedN > 0)) return setError("Speed must be greater than 0.");

    setBusy(true);
    try {
      const supabase = createClient();
      let key = scenario;
      if (scenario === CUSTOM) {
        const resolved = resolveCustomLocation(custom, today);
        if ("error" in resolved) return setError(resolved.error);
        const { data, error: e1 } = await supabase.rpc("create_scenario", createScenarioArgs(resolved.value, siteId));
        if (e1) return setError(e1.message);
        key = data;
      }
      const { data: ids, error: e2 } = await supabase.rpc("request_run", {
        p_site: siteId,
        p_scenario_key: key,
        p_controllers: controllersFor(controller),
        p_seed: seedN,
        p_speed: speedN,
      });
      if (e2) return setError(e2.message);
      setInfo(`Requested ${ids.length} run${ids.length === 1 ? "" : "s"}.`);
      if (ids.length > 1) {
        const { data: g } = await supabase.from("runs").select("compare_group").eq("id", ids[0]).single();
        if (g?.compare_group) return router.push(`/sites/${siteSlug}/compare/${g.compare_group}`);
      }
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card grid" onSubmit={onSubmit}>
      <h2 className="span-all" style={{ margin: 0 }}>Start run</h2>
      <label>
        Scenario
        <select value={scenario} onChange={(e) => setScenario(e.target.value)}>
          {scenarios.map((s) => (
            <option key={s.key} value={s.key}>
              {s.name}
            </option>
          ))}
          <option value={CUSTOM}>Custom location…</option>
        </select>
      </label>
      <label>
        Controller
        <select value={controller} onChange={(e) => setController(e.target.value as ControllerChoice)}>
          <option value="none">none (baseline)</option>
          <option value="rule">rule</option>
          <option value="mpc">mpc</option>
          <option value="all">all three (compare)</option>
        </select>
      </label>
      <label>
        Seed
        <input type="number" step={1} value={seed} onChange={(e) => setSeed(e.target.value)} />
      </label>
      <label>
        Speed (sim-min per second)
        <input type="number" step="any" min={0} value={speed} onChange={(e) => setSpeed(e.target.value)} />
        {speedHint ? <span className="muted">{speedHint}</span> : null}
      </label>

      {scenario === CUSTOM ? (
        <>
          <CustomLocationFields value={custom} onChange={setCustom} today={today} />
        </>
      ) : null}

      <button type="submit" disabled={busy} className="span-all">
        {busy ? "Working…" : "Start run"}
      </button>
      {error ? <p className="error span-all" role="alert">{error}</p> : null}
      {info ? <p className="span-all">{info}</p> : null}
    </form>
  );
}
