"use client";

/**
 * components/catalog/DestinationSearchFilters.tsx
 *
 * Issue #558: Region filter chips paired with DestinationSearch.
 * Selecting or clearing a search term never wipes active region filters.
 */

import React from "react";

interface DestinationSearchFiltersProps {
  availableRegions: string[];
  selectedRegion: string;
  onRegionChange: (region: string) => void;
}

export function DestinationSearchFilters({
  availableRegions,
  selectedRegion,
  onRegionChange,
}: DestinationSearchFiltersProps) {
  if (!availableRegions.length) return null;

  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by region">
      <button
        type="button"
        aria-pressed={!selectedRegion}
        onClick={() => onRegionChange("")}
        className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
          !selectedRegion
            ? "border-teal-800 bg-teal-800 text-white"
            : "border-gray-300 bg-white text-gray-700 hover:border-teal-600"
        }`}
      >
        All regions
      </button>
      {availableRegions.map((region) => {
        const active = selectedRegion === region;
        return (
          <button
            key={region}
            type="button"
            aria-pressed={active}
            onClick={() => onRegionChange(active ? "" : region)}
            className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
              active
                ? "border-teal-800 bg-teal-800 text-white"
                : "border-gray-300 bg-white text-gray-700 hover:border-teal-600"
            }`}
          >
            {region}
          </button>
        );
      })}
    </div>
  );
}
