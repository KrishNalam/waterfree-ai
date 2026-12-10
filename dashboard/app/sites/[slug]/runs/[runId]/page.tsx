import { notFound } from "next/navigation";
import { Console, type ConsoleInitial } from "@/components/console/Console";
import { loadConsoleData } from "@/lib/console-load";
import { isUuid } from "@/lib/live";
import { createClient } from "@/lib/supabase/server";

export default async function ConsolePage({ params }: { params: Promise<{ slug: string; runId: string }> }) {
  const { slug, runId } = await params;
  if (!isUuid(runId)) notFound();
  const supabase = await createClient();
  const { data: site } = await supabase.from("sites").select("*").eq("slug", slug).maybeSingle();
  if (!site) notFound();
  const { data: run } = await supabase.from("runs").select("*").eq("id", runId).eq("site_id", site.id).maybeSingle();
  if (!run) notFound();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  const [loaded, scenarioRes, memberRes] = await Promise.all([
    loadConsoleData(supabase, run),
    supabase.from("scenarios").select("name, location_name, lat, lon").eq("key", run.scenario_key).maybeSingle(),
    user
      ? supabase.from("site_members").select("role").eq("site_id", site.id).eq("user_id", user.id).maybeSingle()
      : Promise.resolve({ data: null }),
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
    isOperator: memberRes.data?.role === "operator",
  };
  return <Console initial={initial} />;
}
