import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

// Landing = the live console: newest running run, else queue a demo run.
export default async function SitePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const supabase = await createClient();
  const { data: site } = await supabase.from("sites").select("id, slug").eq("slug", slug).maybeSingle();
  if (!site) notFound();
  const { data: running } = await supabase
    .from("runs").select("id").eq("site_id", site.id).in("status", ["running", "requested"])
    .order("created_at", { ascending: false }).limit(1);
  let id = running?.[0]?.id;
  if (!id) {
    const { data: ids, error } = await supabase.rpc("request_run", {
      p_site: site.id, p_scenario_key: "stockholm-winter", p_controllers: ["rule"], p_seed: 1, p_speed: 12,
    });
    if (error || !ids?.[0]) redirect(`/sites/${site.slug}/runs`);
    id = ids[0];
  }
  redirect(`/sites/${site.slug}/runs/${id}`);
}
