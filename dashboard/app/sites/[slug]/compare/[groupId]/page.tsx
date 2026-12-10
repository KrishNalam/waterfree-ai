import Link from "next/link";
import { notFound } from "next/navigation";
import { CompareView } from "@/components/CompareView";
import { loadGroupSummaries, pickGroupRuns, type GroupRun } from "@/lib/compare";
import { createClient } from "@/lib/supabase/server";

export default async function ComparePage({ params }: { params: Promise<{ slug: string; groupId: string }> }) {
  const { slug, groupId } = await params;
  const supabase = await createClient();
  const { data: site } = await supabase.from("sites").select("id, slug, name").eq("slug", slug).maybeSingle();
  if (!site) notFound();

  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuid.test(groupId)) notFound();

  const { data: runs } = await supabase
    .from("runs")
    .select("id, controller, status, scenario_key, seed, created_at")
    .eq("site_id", site.id)
    .eq("compare_group", groupId)
    .order("created_at", { ascending: true });
  if (!runs || runs.length === 0) notFound();

  const pick = pickGroupRuns(runs);
  const load = await loadGroupSummaries(
    pick,
    async (id) => {
      const { data } = await supabase
        .from("readings")
        .select("minutes_cum")
        .eq("run_id", id)
        .order("sim_time", { ascending: false })
        .limit(1);
      return data && data.length > 0 ? data[0].minutes_cum : null;
    },
    async (id, until) => {
      const { data, error } = await supabase.rpc("run_summary", {
        p_run: id,
        ...(until === null ? {} : { p_until_minute: until }),
      });
      return { data, error };
    },
  );
  const slim = (r: GroupRun | null): GroupRun | null => (r ? { id: r.id, controller: r.controller, status: r.status } : null);
  const { data: scenario } = await supabase
    .from("scenarios")
    .select("name")
    .eq("key", runs[0].scenario_key)
    .maybeSingle();

  return (
    <>
      <p>
        <Link href={`/sites/${site.slug}/runs`}>← {site.name}</Link>
      </p>
      <h1>Compare: {[pick.none, pick.rule, pick.mpc].filter(Boolean).map((r) => r?.controller).join(" vs ")}</h1>
      <CompareView
        runs={{ none: slim(pick.none), rule: slim(pick.rule), mpc: slim(pick.mpc) }}
        initial={load.summaries}
        initialMinute={load.atMinute}
        scenarioName={scenario?.name ?? runs[0].scenario_key}
        seed={runs[0].seed}
      />
    </>
  );
}
