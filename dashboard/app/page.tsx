import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export default async function HomePage() {
  const supabase = await createClient();
  // RLS returns only the signed-in user's sites.
  const { data: sites, error } = await supabase.from("sites").select("id, slug, name").order("name");
  if (error) return <p className="error">Could not load sites: {error.message}</p>;
  if (sites.length === 1) redirect(`/sites/${sites[0].slug}`);
  return (
    <>
      <h1>Your sites</h1>
      {sites.length === 0 ? <p className="muted">You are not a member of any site.</p> : null}
      <ul>
        {sites.map((s) => (
          <li key={s.id}>
            <Link href={`/sites/${s.slug}`}>{s.name}</Link>
          </li>
        ))}
      </ul>
    </>
  );
}
