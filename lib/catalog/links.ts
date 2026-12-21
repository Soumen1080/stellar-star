import { cache } from "react";
import { createServerAnonClient, isServerSupabaseConfigured } from "@/lib/supabase/server";
import { publicationErrors, readDraft, validSlug } from "./publishing";
import { guides, type Guide } from "./guides";

export type Release = { slug: string; content: Guide | null };

export function mergeReleases(rows: Release[]) {
  const places = new Map<string, Guide | null>(guides);
  for (const { slug, content } of rows) {
    const clean = readDraft(content);
    if (!validSlug(slug) || (content !== null && (!clean || publicationErrors(clean).length))) {
      throw new Error("Invalid public release");
    }
    places.set(slug, clean);
  }
  return places;
}

export async function catalog(slug?: string) {
  if (!isServerSupabaseConfigured() || process.env.NEXT_PUBLIC_E2E_TEST_MODE === "true") {
    return mergeReleases([]);
  }
  const query = createServerAnonClient().from("destination_links").select("slug, content");
  const { data, error } = await (slug ? query.eq("slug", slug) : query.order("slug"))
    .abortSignal(AbortSignal.timeout(6000));
  if (error) throw error;
  return mergeReleases(data);
}

export const lookup = cache(async (slug: string) => {
  if (!validSlug(slug)) return "missing" as const;
  try {
    const place = (await catalog(slug)).get(slug);
    if (place === null) return "archived" as const;
    return place ?? ("missing" as const);
  } catch {
    return "offline" as const;
  }
});

export function libraryQuery(q?: string, region?: string) {
  const params = new URLSearchParams();
  if (q && q.trim()) params.set("q", q);
  if (region && region.trim()) params.set("region", region);
  const str = params.toString();
  return str ? `?${str}` : "";
}
