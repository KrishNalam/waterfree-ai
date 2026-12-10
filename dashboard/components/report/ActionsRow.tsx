"use client";
/** Buttons row. ruleRunId = live rule run (fault injection only applies there). */
import { useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import s from "./exhibitBC.module.css";

export type ActionsRowProps = { ruleRunId: string | null };
export function ActionsRow({ ruleRunId }: ActionsRowProps) {
  const supabase = useMemo(() => createClient(), []);
  const [broken, setBroken] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!ruleRunId) return;
    supabase.from("faults").select("id").eq("run_id", ruleRunId).eq("kind", "pump_failure").is("cleared_at", null)
      .then(({ data }) => setBroken(!!data?.length));
  }, [supabase, ruleRunId]);

  if (!ruleRunId) return null;
  const run: string = ruleRunId;

  async function toggle() {
    setBusy(true);
    const { error } = await supabase.rpc(broken ? "clear_fault" : "inject_fault", { p_run: run, p_kind: "pump_failure" });
    if (!error || error.code === "23505") setBroken(!broken);
    setBusy(false);
  }

  return (
    <div>
      <div className={s.row}>
        <button className={s.btn} onClick={toggle} disabled={busy}>{broken ? "🔧 FIX THE PUMP" : "💥 BREAK THE PUMP"}</button>
      </div>
      {broken && <p className={s.note}>PUMP BROKEN: HEAT GOES TO THE COOLING TOWER AND THE GAS BOILER TURNS ON. WATCH THE COUNTER.</p>}
    </div>
  );
}
