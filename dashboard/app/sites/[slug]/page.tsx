import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export default async function SitePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const supabase = await createClient();
  const { data: site } = await supabase.from("sites").select("id, slug, name").eq("slug", slug).maybeSingle();
  if (!site) notFound();
  return (
    <>
      <h1>{site.name}</h1>
      <p className="muted">Runs coming online…</p>
    </>
  );
}
