/**
 * app/api/destinations/suggestions/route.ts
 *
 * Issue #558: Public autocomplete suggestions for published destinations only.
 * Withdrawn/archived destinations are excluded immediately.
 */

import { limitedJson } from "@/lib/api/bodyLimits";
import { catalog } from "@/lib/catalog/links";
import {
  DEFAULT_SUGGESTIONS_LIMIT,
  indexCatalogReleases,
  suggestDestinations,
} from "@/lib/catalog/search";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const q = url.searchParams.get("q") ?? "";
  const limitRaw = Number.parseInt(url.searchParams.get("limit") ?? "", 10);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : DEFAULT_SUGGESTIONS_LIMIT;

  try {
    const places = await catalog();
    const docs = indexCatalogReleases(places);
    const suggestions = suggestDestinations(docs, q, limit);
    return limitedJson(
      { query: q, suggestions },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return limitedJson(
      { error: "Destination suggestions are temporarily unavailable." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
