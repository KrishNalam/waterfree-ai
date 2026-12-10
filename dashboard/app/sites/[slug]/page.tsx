import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/AutoRefresh";
import { StartRunForm } from "@/components/StartRunForm";
import { createClient } from "@/lib/supabase/server";

export default async function SitePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const supabase = await createClient();
  const { data: site } = await supabase.from("sites").select("id, slug, name").eq("slug", slug).maybeSingle();
  if (!site) notFound();

  const [{ data: runs, error: runsError }, { data: scenarios }] = await Promise.all([
    supabase
      .from("runs")
      .select("id, scenario_key, controller, seed, speed, status, compare_group, created_at, error")
      .eq("site_id", site.id)
      .order("created_at", { ascending: false })
      .limit(100),
    supabase.from("scenarios").select("key, name, location_name").order("key"),
  ]);
  const names = new Map((scenarios ?? []).map((s) => [s.key, s.name]));
  // runs per compare group: a compare page is only worth linking for 2 or 3 runs
  const groupSize = new Map<string, number>();
  for (const r of runs ?? []) if (r.compare_group) groupSize.set(r.compare_group, (groupSize.get(r.compare_group) ?? 0) + 1);
  const active = (runs ?? []).some((r) => r.status === "requested" || r.status === "running");

  return (
    <>
      <h1>{site.name}</h1>
      <StartRunForm
        siteId={site.id}
        siteSlug={site.slug}
        scenarios={(scenarios ?? []).map((s) => ({ key: s.key, name: s.name }))}
      />
      <AutoRefresh active={active} />
      <div className="card">
        <h2 style={{ marginTop: 0 }}>Runs</h2>
        {runsError ? <p className="error">Could not load runs: {runsError.message}</p> : null}
        {(runs ?? []).length === 0 ? <p className="muted">No runs yet.</p> : null}
        {(runs ?? []).length > 0 ? (
          <table>
            <thead>
              <tr>
                <th>Created</th>
                <th>Scenario</th>
                <th>Controller</th>
                <th>Seed</th>
                <th>Speed</th>
                <th>Status</th>
                <th>Links</th>
              </tr>
            </thead>
            <tbody>
              {(runs ?? []).map((r) => (
                <tr key={r.id}>
                  <td>{new Date(r.created_at).toISOString().replace("T", " ").slice(0, 19)}Z</td>
                  <td>{names.get(r.scenario_key) ?? r.scenario_key}</td>
                  <td>
                    <span className={`badge ctl-${r.controller}`}>{r.controller}</span>
                  </td>
                  <td>{r.seed}</td>
                  <td>×{r.speed}</td>
                  <td>
                    <span className={`badge ${r.status}`}>{r.status}</span>
                    {r.status === "failed" && r.error ? <div className="error">{r.error}</div> : null}
                  </td>
                  <td>
                    <Link href={`/sites/${site.slug}/runs/${r.id}`}>console</Link>
                    {r.compare_group && (groupSize.get(r.compare_group) ?? 0) >= 2 ? (
                      <>
                        {" · "}
                        <Link href={`/sites/${site.slug}/compare/${r.compare_group}`}>compare</Link>
                      </>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </div>
    </>
  );
}
