import { AutoRefresh } from "@/components/AutoRefresh";
import { Console, type ConsoleInitial } from "@/components/console/Console";
import s from "@/components/console/ConsolePage.module.css";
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
      <div className={`console-root ${s["con-page"]}`}>
        <header className={s["con-header"]}>
          <h1 className={s["con-brand"]}>
            Heat Reuse Console <span>· {site?.name ?? "Demo A"}</span>
          </h1>
        </header>
        <p className={s["con-banner"]} role="status">starting…</p>
        <AutoRefresh active everyMs={2000} />
      </div>
    );
  }

  const [loaded, scenarioRes] = await Promise.all([
    loadConsoleData(supabase, run),
    supabase.from("scenarios").select("name, location_name, lat, lon").eq("key", run.scenario_key).maybeSingle(),
  ]);
  const scenario = scenarioRes.data;
  const initial: ConsoleInitial = {
    data: loaded.data,
    commands: loaded.commands,
    site: {
      id: site.id,
      slug: site.slug,
      name: site.name,
      it_capacity_kw: site.it_capacity_kw,
      gh_loop_capacity_kw: site.gh_loop_capacity_kw,
      dry_max_kw: site.dry_max_kw,
      heating_setpoint_c: site.heating_setpoint_c,
    },
    scenario: {
      name: scenario?.name ?? run.scenario_key,
      location_name: scenario?.location_name ?? site.name,
      lat: scenario?.lat ?? site.lat,
      lon: scenario?.lon ?? site.lon,
    },
    isOperator: false,
  };
  return <Console key={run.id} initial={initial} />;
}
