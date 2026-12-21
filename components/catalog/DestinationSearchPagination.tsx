"use client";

/**
 * components/catalog/DestinationSearchPagination.tsx
 *
 * Issue #558: Multi-page pagination controls for ranked destination search results.
 */

import React from "react";

interface DestinationSearchPaginationProps {
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
}

export function DestinationSearchPagination({
  page,
  totalPages,
  onPageChange,
}: DestinationSearchPaginationProps) {
  if (totalPages <= 1) return null;

  return (
    <nav aria-label="Search results pagination" className="flex items-center justify-between gap-4 pt-2">
      <button
        type="button"
        disabled={page <= 1}
        onClick={() => onPageChange(page - 1)}
        className="rounded-xl border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-800 hover:border-teal-600 disabled:opacity-40"
      >
        Previous
      </button>
      <span className="text-sm text-gray-600">
        Page {page} of {totalPages}
      </span>
      <button
        type="button"
        disabled={page >= totalPages}
        onClick={() => onPageChange(page + 1)}
        className="rounded-xl border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-800 hover:border-teal-600 disabled:opacity-40"
      >
        Next
      </button>
    </nav>
  );
}
