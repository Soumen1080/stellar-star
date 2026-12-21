import { redirect } from "next/navigation";
import DestinationLibrary from "@/components/catalog/DestinationLibrary";
import { catalog, libraryQuery } from "@/lib/catalog/links";
import { validSlug } from "@/lib/catalog/publishing";
import { indexCatalogReleases, searchDestinations } from "@/lib/catalog/search";
import { parseSearchParams } from "@/lib/catalog/searchParams";

export const dynamic = "force-dynamic";

export default async function TripsViewPage({ searchParams }: {
  searchParams: Promise<{ destination?: string; q?: string; region?: string; page?: string; pageSize?: string }>;
}) {
  const raw = await searchParams;
  const filters = parseSearchParams(raw);
  if (validSlug(raw.destination)) {
    redirect("/trips-view/" + raw.destination + libraryQuery(filters.q, filters.region));
  }

  const places = await catalog().catch(() => null);
  const initialSearch = places
    ? searchDestinations(indexCatalogReleases(places), filters)
    : null;

  return (
    <DestinationLibrary
      cards={
        initialSearch
          ? initialSearch.results.map((r) => ({
              slug: r.slug,
              name: r.name,
              region: r.region,
              image: r.image,
              aliases: r.aliases,
              matchedAlias: r.matchedAlias,
              matchField: r.matchField,
            }))
          : null
      }
      search={filters.q}
      region={filters.region}
      query={libraryQuery(filters.q, filters.region)}
      initialResponse={initialSearch}
    />
  );
}
