"use client";

/**
 * Props: { runId: string } - the run (the "rule" / Fix ON run) to break. Mount: <DemoActions runId={ruleRun.id} />
 * Injects / clears the pump_failure fault via the same rpcs as ControlsDrawer. Errors are swallowed (button re-enables).
 * Initial state is read from the faults table so a reload stays in sync.
 */
import { useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import s from "./DemoActions.module.css";

export function DemoActions({ runId }: { runId: string }) {
  const supabase = useMemo(() => createClient(), []);
  const [broken, setBroken] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    supabase
      .from("faults")
      .select("id")
      .eq("run_id", runId)
      .eq("kind", "pump_failure")
      .is("cleared_at", null)
      .then(({ data }) => setBroken(!!data?.length));
  }, [supabase, runId]);

  async function toggle() {
    setBusy(true);
    const { error } = await supabase.rpc(broken ? "clear_fault" : "inject_fault", { p_run: runId, p_kind: "pump_failure" });
    if (!error || error.code === "23505") setBroken(!broken); // 23505: already active, so state is "broken" either way
    setBusy(false);
  }

  return (
    <div className={s.box}>
      <button className={s.btn} onClick={toggle} disabled={busy}>
        {broken ? "🔧 Fix the pump" : "💥 Break the pump"}
      </button>
      <p className={s.note}>
        Pump broken: the controller sends heat to the cooling tower and turns on the gas boiler. Watch the water counter.
      </p>
    </div>
  );
}
