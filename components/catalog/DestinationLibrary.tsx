"use client";

import Link from "next/link";
import Image from "next/image";
import Header from "@/components/layout/Header";
import { useLocale } from "@/context/LocaleContext";
import { useDestinationSearch } from "@/hooks/useDestinationSearch";
import { buildSearchQueryString } from "@/lib/catalog/searchParams";
import type { DestinationSearchResponse } from "@/types/catalog";
import { DestinationSearch } from "./DestinationSearch";
import { DestinationSearchFilters } from "./DestinationSearchFilters";
import { DestinationSearchPagination } from "./DestinationSearchPagination";

export type LibraryCard = {
  slug: string;
  name: string;
  region?: string;
  image: string;
  aliases?: string[];
  matchedAlias?: string;
  matchField?: string;
};

export default function DestinationLibrary({
  cards,
  search,
  region = "",
  query,
  initialResponse = null,
}: {
  cards: LibraryCard[] | null;
  search: string;
  region?: string;
  query: string;
  initialResponse?: DestinationSearchResponse | null;
}) {
  const { t } = useLocale();
  const state = useDestinationSearch({
    initialQuery: search,
    initialRegion: region,
    initialResponse,
    debounceMs: 120,
  });

  const activeCards: LibraryCard[] | null =
    !cards && !state.results.length
      ? null
      : state.results.length > 0 || state.query || state.region
        ? state.results
        : cards;

  const currentQuery = buildSearchQueryString({
    q: state.query,
    region: state.region,
  }) || query;

  return (
    <>
      <Header />
      <main className="mx-auto max-w-5xl space-y-6 px-5 pb-32 pt-32">
        <h1 className="text-4xl font-bold">{t("nav.tripsView")}</h1>
        <p>{t("guide.browse")}</p>

        <DestinationSearch
          query={state.query}
          region={state.region}
          onQueryChange={state.setQuery}
          onClearSearch={state.clearSearch}
          suggestions={state.suggestions}
          totalCount={activeCards ? state.totalCount : undefined}
          loading={state.loading}
        />

        <DestinationSearchFilters
          availableRegions={state.availableRegions}
          selectedRegion={state.region}
          onRegionChange={state.setRegion}
        />

        {state.error || !activeCards ? (
          <p>
            Catalog temporarily unavailable.{" "}
            <button type="button" className="underline" onClick={state.retry}>
              Try again
            </button>
          </p>
        ) : !activeCards.length ? (
          <p>No matching destinations.</p>
        ) : (
          <ul className="grid gap-5 sm:grid-cols-3">
            {activeCards.map(({ slug, name, region: cardRegion, image, matchedAlias }) => (
              <li key={slug}>
                <Link
                  href={"/trips-view/" + slug + currentQuery}
                  className="block overflow-hidden rounded-3xl border bg-white hover:shadow-md"
                >
                  <Image alt="" src={image} width={420} height={260} className="h-48 w-full object-cover" />
                  <span className="block break-words p-5">
                    <span className="block text-xl font-bold">{name}</span>
                    {cardRegion && <span className="mt-1 block text-xs text-gray-500">{cardRegion}</span>}
                    {matchedAlias && (
                      <span className="mt-2 inline-block rounded bg-teal-50 px-2 py-0.5 text-xs font-medium text-teal-900">
                        Matched alias: {matchedAlias}
                      </span>
                    )}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}

        <DestinationSearchPagination
          page={state.page}
          totalPages={state.totalPages}
          onPageChange={state.setPage}
        />

        <p>
          <Link href="/trips" className="font-bold text-teal-800 underline">
            {t("trips.myTrips")}
          </Link>
          {" · "}
          {t("guide.organize")}
        </p>
      </main>
    </>
  );
}
