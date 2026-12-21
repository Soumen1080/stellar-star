/**
 * lib/catalog/searchClient.ts
 *
 * Issue #558: Typed browser client for destination search and suggestions.
 * Always forwards `AbortSignal` so outdated requests cancel cleanly when typing fast.
 */

import type {
  DestinationSearchFilters,
  DestinationSearchResponse,
  DestinationSuggestion,
} from "@/types/catalog";
import { buildSearchQueryString } from "./searchParams";

export async function fetchDestinationSearch(
  filters: Partial<DestinationSearchFilters>,
  options: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<DestinationSearchResponse> {
  const fetchFn = options.fetchImpl ?? fetch;
  const query = buildSearchQueryString(filters);
  const response = await fetchFn(`/api/destinations/search${query}`, {
    method: "GET",
    cache: "no-store",
    signal: options.signal,
  });
  if (!response.ok) {
    throw new Error(`Destination search failed (${response.status})`);
  }
  return (await response.json()) as DestinationSearchResponse;
}

export async function fetchDestinationSuggestions(
  q: string,
  options: { limit?: number; signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<DestinationSuggestion[]> {
  const fetchFn = options.fetchImpl ?? fetch;
  const params = new URLSearchParams({ q });
  if (options.limit) params.set("limit", String(options.limit));
  const response = await fetchFn(`/api/destinations/suggestions?${params.toString()}`, {
    method: "GET",
    cache: "no-store",
    signal: options.signal,
  });
  if (!response.ok) {
    throw new Error(`Destination suggestions failed (${response.status})`);
  }
  const data = (await response.json()) as { suggestions?: DestinationSuggestion[] };
  return Array.isArray(data.suggestions) ? data.suggestions : [];
}
