/**
 * app/api/destinations/search/route.ts
 *
 * Issue #558: Public destination search endpoint.
 * Indexes published names, editorial aliases, regions, summaries, and itineraries.
 * Normalizes accents/spacing, deduplicates by slug, and excludes withdrawn places.
 */

import { limitedJson } from "@/lib/api/bodyLimits";
import { catalog } from "@/lib/catalog/links";
import { indexCatalogReleases, searchDestinations } from "@/lib/catalog/search";
import { parseSearchParams } from "@/lib/catalog/searchParams";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const filters = parseSearchParams(url.searchParams);

  try {
    const places = await catalog();
    const docs = indexCatalogReleases(places);
    const result = searchDestinations(docs, filters);
    return limitedJson(result, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return limitedJson(
      { error: "Destination search is temporarily unavailable." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
