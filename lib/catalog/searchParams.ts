/**
 * lib/catalog/searchParams.ts
 *
 * Issue #558: Shared query-string serialization for destination search.
 * Ensures clearing the search query preserves other selected filters (e.g. region).
 */

import type { DestinationSearchFilters } from "@/types/catalog";
import { DEFAULT_SEARCH_PAGE_SIZE } from "./search";

export function parseSearchParams(
  raw: Record<string, string | string[] | undefined> | URLSearchParams,
): DestinationSearchFilters {
  const get = (key: string): string => {
    if (raw instanceof URLSearchParams) return raw.get(key) ?? "";
    const val = raw[key];
    return typeof val === "string" ? val : Array.isArray(val) ? val[0] ?? "" : "";
  };

  const pageNum = Number.parseInt(get("page"), 10);
  const sizeNum = Number.parseInt(get("pageSize"), 10);

  return {
    q: get("q"),
    region: get("region"),
    page: Number.isFinite(pageNum) && pageNum > 0 ? pageNum : 1,
    pageSize:
      Number.isFinite(sizeNum) && sizeNum > 0 && sizeNum <= 50
        ? sizeNum
        : DEFAULT_SEARCH_PAGE_SIZE,
  };
}

export function buildSearchQueryString(filters: Partial<DestinationSearchFilters>): string {
  const params = new URLSearchParams();
  if (filters.q && filters.q.trim()) params.set("q", filters.q.trim());
  if (filters.region && filters.region.trim()) params.set("region", filters.region.trim());
  if (filters.page && filters.page > 1) params.set("page", String(filters.page));
  if (filters.pageSize && filters.pageSize !== DEFAULT_SEARCH_PAGE_SIZE) {
    params.set("pageSize", String(filters.pageSize));
  }
  const str = params.toString();
  return str ? `?${str}` : "";
}

/**
 * Removes ONLY the search term (`q`) and resets to page 1 while keeping every
 * other selected filter (such as `region` or `pageSize`) intact.
 */
export function clearSearchTermKeepFilters(
  filters: DestinationSearchFilters,
): DestinationSearchFilters {
  return {
    ...filters,
    q: "",
    page: 1,
  };
}
