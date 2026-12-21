/**
 * lib/catalog/search.ts
 *
 * Issue #558: Accent/spacing-normalized search indexing, editorial alias matching,
 * deterministic relevance ranking, deduplication, pagination, and suggestions
 * for published destinations.
 */

import type {
  DestinationSearchCard,
  DestinationSearchMatchField,
  DestinationSearchResponse,
  DestinationSuggestion,
} from "@/types/catalog";
import type { Guide } from "./guides";

export const DEFAULT_SEARCH_PAGE_SIZE = 12;
export const MAX_SEARCH_PAGE_SIZE = 50;
export const DEFAULT_SUGGESTIONS_LIMIT = 6;
export const MAX_SUGGESTIONS_LIMIT = 15;

export interface SearchableDestination {
  slug: string;
  name: string;
  region: string;
  summary: string;
  image: string;
  imageAlt?: string;
  aliases: string[];
  highlights: string[];
  itineraryText: string;
  status: "published" | "draft" | "archived";
}

export interface IndexedDestination extends SearchableDestination {
  normalizedName: string;
  normalizedRegion: string;
  normalizedSummary: string;
  normalizedAliases: { display: string; normalized: string }[];
  normalizedHighlights: string;
  normalizedItinerary: string;
}

/**
 * Shared normalization used for BOTH indexing and reading a search term:
 *   1. Unicode NFD decomposition + strip combining diacritical marks (accents)
 *   2. Lowercase
 *   3. Replace non-alphanumeric separators (hyphens, punctuation, extra spaces) with a single space
 *   4. Trim leading/trailing whitespace
 *
 * Original display spelling is always preserved separately in results.
 */
export function normalizeSearchTerm(input: string | null | undefined): string {
  if (!input) return "";
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Cleans and deduplicates editorial aliases while preserving their original display spelling.
 */
export function normalizeAliases(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const display = item.trim().replace(/\s+/g, " ");
    if (!display) continue;
    const key = normalizeSearchTerm(display);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    cleaned.push(display.slice(0, 120));
  }
  return cleaned;
}

/**
 * Builds an indexed document for a published destination.
 */
export function indexDestination(entry: SearchableDestination): IndexedDestination {
  const aliases = normalizeAliases(entry.aliases);
  return {
    ...entry,
    aliases,
    normalizedName: normalizeSearchTerm(entry.name),
    normalizedRegion: normalizeSearchTerm(entry.region),
    normalizedSummary: normalizeSearchTerm(entry.summary),
    normalizedAliases: aliases.map((display) => ({
      display,
      normalized: normalizeSearchTerm(display),
    })),
    normalizedHighlights: normalizeSearchTerm(entry.highlights.join(" ")),
    normalizedItinerary: normalizeSearchTerm(entry.itineraryText),
  };
}

/**
 * Converts a catalog map of published/archived Guide releases into indexed documents.
 * Withdrawn (`null` or non-published) entries are excluded completely.
 */
export function indexCatalogReleases(
  places: Map<string, (Guide & { aliases?: string[] }) | null>,
): IndexedDestination[] {
  const docs: IndexedDestination[] = [];
  for (const [slug, place] of places) {
    if (!place) continue; // Withdrawn/archived destinations disappear from search & suggestions
    const itineraryText = (place.packages ?? [])
      .flatMap((pkg) => [pkg.name, ...(pkg.days ?? [])])
      .join(" ");
    docs.push(
      indexDestination({
        slug,
        name: place.name,
        region: place.location ?? "",
        summary: place.summary ?? "",
        image: place.image,
        imageAlt: place.imageAlt,
        aliases: place.aliases ?? [],
        highlights: place.highlights ?? [],
        itineraryText,
        status: "published",
      }),
    );
  }
  return docs;
}

const MATCH_SCORES: Readonly<Record<DestinationSearchMatchField, number>> = {
  exact_name: 1000,
  prefix_name: 850,
  exact_alias: 800,
  prefix_alias: 680,
  exact_region: 600,
  region: 500,
  name: 450,
  alias: 400,
  summary: 200,
  itinerary: 100,
  all: 1,
};

function matchesAllTokens(haystack: string, tokens: string[]): boolean {
  if (!tokens.length) return false;
  return tokens.every((token) => haystack.includes(token));
}

function evaluateMatch(
  doc: IndexedDestination,
  normalizedQuery: string,
  tokens: string[],
): { score: number; matchField: DestinationSearchMatchField; matchedAlias?: string } | null {
  if (!normalizedQuery) {
    return { score: MATCH_SCORES.all, matchField: "all" };
  }

  if (doc.normalizedName === normalizedQuery) {
    return { score: MATCH_SCORES.exact_name, matchField: "exact_name" };
  }
  if (doc.normalizedName.startsWith(normalizedQuery)) {
    return { score: MATCH_SCORES.prefix_name, matchField: "prefix_name" };
  }

  const exactAlias = doc.normalizedAliases.find((a) => a.normalized === normalizedQuery);
  if (exactAlias) {
    return {
      score: MATCH_SCORES.exact_alias,
      matchField: "exact_alias",
      matchedAlias: exactAlias.display,
    };
  }

  const prefixAlias = doc.normalizedAliases.find((a) => a.normalized.startsWith(normalizedQuery));
  if (prefixAlias) {
    return {
      score: MATCH_SCORES.prefix_alias,
      matchField: "prefix_alias",
      matchedAlias: prefixAlias.display,
    };
  }

  if (doc.normalizedRegion === normalizedQuery) {
    return { score: MATCH_SCORES.exact_region, matchField: "exact_region" };
  }
  if (
    doc.normalizedRegion.includes(normalizedQuery) ||
    matchesAllTokens(doc.normalizedRegion, tokens)
  ) {
    return { score: MATCH_SCORES.region, matchField: "region" };
  }

  if (
    doc.normalizedName.includes(normalizedQuery) ||
    matchesAllTokens(doc.normalizedName, tokens)
  ) {
    return { score: MATCH_SCORES.name, matchField: "name" };
  }

  const partialAlias = doc.normalizedAliases.find(
    (a) => a.normalized.includes(normalizedQuery) || matchesAllTokens(a.normalized, tokens),
  );
  if (partialAlias) {
    return {
      score: MATCH_SCORES.alias,
      matchField: "alias",
      matchedAlias: partialAlias.display,
    };
  }

  const summaryBlob = `${doc.normalizedSummary} ${doc.normalizedHighlights}`.trim();
  if (summaryBlob.includes(normalizedQuery) || matchesAllTokens(summaryBlob, tokens)) {
    return { score: MATCH_SCORES.summary, matchField: "summary" };
  }

  if (
    doc.normalizedItinerary.includes(normalizedQuery) ||
    matchesAllTokens(doc.normalizedItinerary, tokens)
  ) {
    return { score: MATCH_SCORES.itinerary, matchField: "itinerary" };
  }

  return null;
}

/**
 * Searches indexed destinations, strictly filtering to `status === "published"`,
 * deduplicating by `slug`, ranking exact/alias/region matches above summary and
 * itinerary mentions, and paginating consistently across multiple result pages.
 */
export function searchDestinations(
  docs: IndexedDestination[],
  options: {
    q?: string;
    region?: string;
    page?: number;
    pageSize?: number;
  } = {},
): DestinationSearchResponse {
  const rawQuery = options.q ?? "";
  const normalizedQuery = normalizeSearchTerm(rawQuery);
  const tokens = normalizedQuery ? normalizedQuery.split(" ").filter(Boolean) : [];
  const rawRegion = options.region ?? "";
  const normalizedRegionFilter = normalizeSearchTerm(rawRegion);
  const pageSize = Math.min(
    MAX_SEARCH_PAGE_SIZE,
    Math.max(1, Number.isFinite(options.pageSize) ? Math.floor(options.pageSize!) : DEFAULT_SEARCH_PAGE_SIZE),
  );
  const requestedPage = Math.max(
    1,
    Number.isFinite(options.page) ? Math.floor(options.page!) : 1,
  );

  // Deduplicate published documents by slug so an alias or duplicate input never duplicates a card.
  const uniquePublished = new Map<string, IndexedDestination>();
  const regionSet = new Set<string>();
  for (const doc of docs) {
    if (doc.status !== "published") continue;
    if (!uniquePublished.has(doc.slug)) {
      uniquePublished.set(doc.slug, doc);
    }
    if (doc.region.trim()) {
      regionSet.add(doc.region.trim());
    }
  }

  const ranked: DestinationSearchCard[] = [];
  for (const doc of uniquePublished.values()) {
    if (
      normalizedRegionFilter &&
      !doc.normalizedRegion.includes(normalizedRegionFilter)
    ) {
      continue;
    }

    const match = evaluateMatch(doc, normalizedQuery, tokens);
    if (!match) continue;

    ranked.push({
      slug: doc.slug,
      name: doc.name,
      region: doc.region,
      summary: doc.summary,
      image: doc.image,
      imageAlt: doc.imageAlt,
      aliases: doc.aliases,
      matchField: match.matchField,
      ...(match.matchedAlias ? { matchedAlias: match.matchedAlias } : {}),
      score: match.score,
    });
  }

  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.name.localeCompare(b.name);
  });

  const totalCount = ranked.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const start = (page - 1) * pageSize;

  return {
    query: rawQuery,
    normalizedQuery,
    region: rawRegion,
    results: ranked.slice(start, start + pageSize),
    totalCount,
    page,
    pageSize,
    totalPages,
    availableRegions: Array.from(regionSet).sort((a, b) => a.localeCompare(b)),
  };
}

/**
 * Returns ranked autocomplete suggestions strictly from published destinations.
 * Withdrawn destinations never appear in suggestions.
 */
export function suggestDestinations(
  docs: IndexedDestination[],
  query: string,
  limit = DEFAULT_SUGGESTIONS_LIMIT,
): DestinationSuggestion[] {
  const normalizedQuery = normalizeSearchTerm(query);
  if (!normalizedQuery) return [];
  const boundedLimit = Math.min(MAX_SUGGESTIONS_LIMIT, Math.max(1, Math.floor(limit)));
  const response = searchDestinations(docs, { q: query, page: 1, pageSize: boundedLimit });
  return response.results.map((item) => ({
    slug: item.slug,
    name: item.name,
    region: item.region,
    matchedAlias: item.matchedAlias,
    matchField: item.matchField,
  }));
}
