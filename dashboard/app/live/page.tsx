import { AutoRefresh } from "@/components/AutoRefresh";
import { Header } from "@/components/report/Header";
import { ReportPage } from "@/components/report/ReportPage";
import r from "@/components/report/report.module.css";
import { loadConsoleData } from "@/lib/console-load";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const DEMO_SLUG = "demo-a";

// Landing = the live console for the newest rule|none compare pair (kept alive by scripts/demo-keepalive.sh). Read-only.
export default async function HomePage({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const want = (await searchParams).c === "none" ? "none" : "rule";
  const supabase = await createClient();
  const { data: site } = await supabase.from("sites").select("*").eq("slug", DEMO_SLUG).maybeSingle();
  const { data: live } = site
    ? await supabase
        .from("runs").select("*").eq("site_id", site.id).in("status", ["running", "requested"])
        .in("controller", ["rule", "none"]).not("compare_group", "is", null)
        .order("created_at", { ascending: false }).limit(20)
    : { data: null };
  // Newest group that has both a rule and a none run.
  const pair = (live ?? []).map((r) => r.compare_group).find((g) =>
    ["rule", "none"].every((c) => live!.some((r) => r.compare_group === g && r.controller === c)),
  );
  const run = pair ? live!.find((r) => r.compare_group === pair && r.controller === want) : undefined;

  if (!site || !run) {
    return (
      <div className={`report-root ${r.page}`}>
        <Header live={false} day={null} days={7} location={site?.name ?? "Demo A"} tOutC={null} />
        <p className={r.starting} role="status">starting…</p>
        <AutoRefresh active everyMs={2000} />
      </div>
    );
  }

  const [loaded, scenarioRes] = await Promise.all([
    loadConsoleData(supabase, run),
    supabase.from("scenarios").select("name, location_name, lat, lon").eq("key", run.scenario_key).maybeSingle(),
  ]);
  const scenario = scenarioRes.data;
  const pairRun = (c: string) => live!.find((r) => r.compare_group === pair && r.controller === c)!.id;
  return (
    <ReportPage
      key={run.id}
      data={loaded.data}
      commands={loaded.commands}
      location={scenario?.location_name ?? site.name}
      noneRunId={pairRun("none")}
      ruleRunId={pairRun("rule")}
    />
  );
}
