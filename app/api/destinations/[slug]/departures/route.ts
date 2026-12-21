import { validSlug } from "@/lib/catalog/publishing";
import { createServerAnonClient } from "@/lib/supabase/server";

export async function GET(_: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const headers = { "Cache-Control": "no-store" };
  if (!validSlug(slug)) return Response.json({ error: "Invalid destination" }, { status: 400, headers });
  try {
    const { data, error } = await createServerAnonClient().from("live_departures")
      .select("*").eq("slug", slug).order("starts_on");
    if (!error && data) return Response.json({ departures: data, now: Date.now() }, { headers });
  } catch { /* Fail closed on configuration and transport errors. */ }
  return Response.json({ error: "Inventory unavailable. Retry." }, { status: 503, headers });
}
