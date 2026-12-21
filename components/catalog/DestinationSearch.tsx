"use client";

/**
 * components/catalog/DestinationSearch.tsx
 *
 * Issue #558: Accessible destination search box with:
 *   - Accent/spacing-normalized search submission
 *   - Published-only autocomplete suggestions preserving original display spelling
 *   - Clear search button that keeps other selected filters (region, pageSize)
 *   - Live result count announcement
 */

import React, { useState } from "react";
import type { DestinationSuggestion } from "@/types/catalog";

interface DestinationSearchProps {
  query: string;
  onQueryChange: (q: string) => void;
  onClearSearch: () => void;
  onSelectSuggestion?: (suggestion: DestinationSuggestion) => void;
  suggestions?: DestinationSuggestion[];
  totalCount?: number;
  loading?: boolean;
  region?: string;
  formAction?: string;
}

export function DestinationSearch({
  query,
  onQueryChange,
  onClearSearch,
  onSelectSuggestion,
  suggestions = [],
  totalCount,
  loading = false,
  region = "",
  formAction = "/trips-view",
}: DestinationSearchProps) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const showSuggestions = open && query.trim().length > 0 && suggestions.length > 0;

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (!showSuggestions) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % suggestions.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
    } else if (event.key === "Escape") {
      setOpen(false);
      setActiveIndex(-1);
    } else if (event.key === "Enter" && activeIndex >= 0 && suggestions[activeIndex]) {
      event.preventDefault();
      const chosen = suggestions[activeIndex];
      onSelectSuggestion?.(chosen);
      onQueryChange(chosen.name);
      setOpen(false);
      setActiveIndex(-1);
    }
  }

  return (
    <div className="relative space-y-2">
      <form
        action={formAction}
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setOpen(false);
        }}
        className="flex flex-wrap items-center gap-2"
      >
        {region && <input type="hidden" name="region" value={region} />}
        <div className="relative min-w-0 flex-1">
          <input
            type="search"
            name="q"
            role="combobox"
            aria-label="Search destinations"
            aria-expanded={showSuggestions}
            aria-controls="destination-search-suggestions"
            aria-autocomplete="list"
            placeholder="Search by place name, alternate spelling, or region"
            value={query}
            onFocus={() => setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 120)}
            onChange={(e) => {
              onQueryChange(e.target.value);
              setOpen(true);
              setActiveIndex(-1);
            }}
            onKeyDown={handleKeyDown}
            className="w-full min-w-0 rounded-xl border border-gray-300 bg-white px-4 py-3 text-sm focus:border-teal-700 focus:outline-none"
          />
          {showSuggestions && (
            <ul
              id="destination-search-suggestions"
              role="listbox"
              aria-label="Destination suggestions"
              className="absolute left-0 right-0 top-full z-20 mt-1 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-lg"
            >
              {suggestions.map((suggestion, index) => (
                <li
                  key={suggestion.slug}
                  role="option"
                  aria-selected={index === activeIndex}
                  className={`cursor-pointer px-4 py-2.5 text-sm ${
                    index === activeIndex ? "bg-teal-50 text-teal-950" : "hover:bg-gray-50"
                  }`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onSelectSuggestion?.(suggestion);
                    onQueryChange(suggestion.name);
                    setOpen(false);
                    setActiveIndex(-1);
                  }}
                >
                  <span className="font-semibold">{suggestion.name}</span>
                  {suggestion.matchedAlias && (
                    <span className="ml-2 rounded bg-teal-100 px-1.5 py-0.5 text-xs font-medium text-teal-900">
                      also known as {suggestion.matchedAlias}
                    </span>
                  )}
                  {suggestion.region && (
                    <span className="block text-xs text-gray-500">{suggestion.region}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        <button
          type="submit"
          className="rounded-xl bg-teal-800 px-4 py-3 text-sm font-semibold text-white hover:bg-teal-900"
        >
          Search
        </button>

        {query && (
          <button
            type="button"
            onClick={() => {
              onClearSearch();
              setOpen(false);
              setActiveIndex(-1);
            }}
            className="rounded-xl border border-gray-300 bg-white px-4 py-3 text-sm font-semibold text-gray-800 hover:border-teal-600"
          >
            Clear search
          </button>
        )}
      </form>

      <p role="status" aria-live="polite" className="text-sm text-gray-600">
        {loading
          ? "Searching destinations…"
          : typeof totalCount === "number"
            ? `${totalCount} ${totalCount === 1 ? "destination" : "destinations"} found${
                region ? ` in ${region}` : ""
              }`
            : null}
      </p>
    </div>
  );
}
