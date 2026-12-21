"use client";

/**
 * hooks/useDestinationSearch.ts
 *
 * Issue #558: Live destination search hook with:
 *   - AbortController cancellation of outdated requests when typing rapidly
 *   - Monotonic request sequencing so a slow response to an earlier query
 *     can NEVER overwrite a faster response to the final query
 *   - Autocomplete suggestions synced to the active query
 *   - `clearSearch()` removing only `q` while keeping other filters (region, pageSize)
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  DestinationSearchCard,
  DestinationSearchFilters,
  DestinationSearchResponse,
  DestinationSuggestion,
} from "@/types/catalog";
import { fetchDestinationSearch, fetchDestinationSuggestions } from "@/lib/catalog/searchClient";
import { DEFAULT_SEARCH_PAGE_SIZE } from "@/lib/catalog/search";
import { clearSearchTermKeepFilters } from "@/lib/catalog/searchParams";

export interface UseDestinationSearchOptions {
  initialQuery?: string;
  initialRegion?: string;
  initialPage?: number;
  pageSize?: number;
  initialResponse?: DestinationSearchResponse | null;
  debounceMs?: number;
  fetchImpl?: typeof fetch;
  enableSuggestions?: boolean;
}

export function useDestinationSearch(options: UseDestinationSearchOptions = {}) {
  const {
    initialQuery = "",
    initialRegion = "",
    initialPage = 1,
    pageSize = DEFAULT_SEARCH_PAGE_SIZE,
    initialResponse = null,
    debounceMs = 0,
    fetchImpl,
    enableSuggestions = true,
  } = options;

  const [filters, setFilters] = useState<DestinationSearchFilters>({
    q: initialQuery,
    region: initialRegion,
    page: initialPage,
    pageSize,
  });
  const [results, setResults] = useState<DestinationSearchCard[]>(initialResponse?.results ?? []);
  const [totalCount, setTotalCount] = useState<number>(initialResponse?.totalCount ?? 0);
  const [totalPages, setTotalPages] = useState<number>(initialResponse?.totalPages ?? 1);
  const [availableRegions, setAvailableRegions] = useState<string[]>(
    initialResponse?.availableRegions ?? [],
  );
  const [suggestions, setSuggestions] = useState<DestinationSuggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Monotonic sequence ID + active AbortController ensure final query always wins.
  const requestSeqRef = useRef(0);
  const searchAbortRef = useRef<AbortController | null>(null);
  const suggestionsAbortRef = useRef<AbortController | null>(null);
  const skipInitialFetchRef = useRef(Boolean(initialResponse));

  const runSearch = useCallback(
    async (nextFilters: DestinationSearchFilters) => {
      // Cancel any in-flight earlier search & suggestion fetches immediately
      searchAbortRef.current?.abort();
      suggestionsAbortRef.current?.abort();

      const seq = ++requestSeqRef.current;
      const searchController = new AbortController();
      searchAbortRef.current = searchController;

      setLoading(true);
      setError(null);

      try {
        const searchPromise = fetchDestinationSearch(nextFilters, {
          signal: searchController.signal,
          fetchImpl,
        });

        let suggestionPromise: Promise<DestinationSuggestion[]> | null = null;
        if (enableSuggestions && nextFilters.q.trim()) {
          const suggestController = new AbortController();
          suggestionsAbortRef.current = suggestController;
          suggestionPromise = fetchDestinationSuggestions(nextFilters.q, {
            signal: suggestController.signal,
            fetchImpl,
          }).catch(() => []);
        } else {
          setSuggestions([]);
        }

        const data = await searchPromise;

        // Ignore stale response if a newer query has already been issued
        if (seq !== requestSeqRef.current || searchController.signal.aborted) return;

        setResults(data.results);
        setTotalCount(data.totalCount);
        setTotalPages(data.totalPages);
        setAvailableRegions(data.availableRegions);

        if (suggestionPromise) {
          const nextSuggestions = await suggestionPromise;
          if (seq !== requestSeqRef.current || searchController.signal.aborted) return;
          setSuggestions(nextSuggestions);
        }
      } catch (err) {
        if (
          seq !== requestSeqRef.current ||
          searchController.signal.aborted ||
          (err instanceof Error && err.name === "AbortError")
        ) {
          return;
        }
        setError("Catalog temporarily unavailable.");
      } finally {
        if (seq === requestSeqRef.current && !searchController.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [fetchImpl, enableSuggestions],
  );

  useEffect(() => {
    if (skipInitialFetchRef.current) {
      skipInitialFetchRef.current = false;
      return;
    }

    if (debounceMs <= 0) {
      void runSearch(filters);
      return () => {
        searchAbortRef.current?.abort();
        suggestionsAbortRef.current?.abort();
      };
    }

    const timer = setTimeout(() => {
      void runSearch(filters);
    }, debounceMs);

    return () => {
      clearTimeout(timer);
      searchAbortRef.current?.abort();
      suggestionsAbortRef.current?.abort();
    };
  }, [filters, debounceMs, runSearch]);

  const setQuery = useCallback((q: string) => {
    setFilters((prev) => ({ ...prev, q, page: 1 }));
  }, []);

  const setRegion = useCallback((region: string) => {
    setFilters((prev) => ({ ...prev, region, page: 1 }));
  }, []);

  const setPage = useCallback((page: number) => {
    setFilters((prev) => ({ ...prev, page: Math.max(1, page) }));
  }, []);

  /**
   * Removes ONLY the search text while preserving other selected filters (e.g. region).
   */
  const clearSearch = useCallback(() => {
    setSuggestions([]);
    setFilters((prev) => clearSearchTermKeepFilters(prev));
  }, []);

  const clearAllFilters = useCallback(() => {
    setSuggestions([]);
    setFilters((prev) => ({ ...prev, q: "", region: "", page: 1 }));
  }, []);

  const retry = useCallback(() => {
    void runSearch(filters);
  }, [filters, runSearch]);

  return {
    filters,
    query: filters.q,
    region: filters.region,
    page: filters.page,
    pageSize: filters.pageSize,
    results,
    totalCount,
    totalPages,
    availableRegions,
    suggestions,
    loading,
    error,
    setQuery,
    setRegion,
    setPage,
    clearSearch,
    clearAllFilters,
    retry,
  };
}
