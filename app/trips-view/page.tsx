import { redirect } from "next/navigation";
import DestinationLibrary from "@/components/catalog/DestinationLibrary";
import { catalog, libraryQuery } from "@/lib/catalog/links";
import { validSlug } from "@/lib/catalog/publishing";

export const dynamic = "force-dynamic";

export default async function TripsViewPage({ searchParams }: {
  searchParams: Promise<{ destination?: string; q?: string }>;
}) {
  const { destination, q } = await searchParams;
  const search = typeof q === "string" ? q : "";
  if (validSlug(destination)) redirect("/trips-view/" + destination + libraryQuery(search));

  const places = await catalog().catch(() => null);
  const cards = places && Array.from(places).flatMap(([slug, place]) =>
    place && [place.name, place.summary, place.location].join(" ").toLowerCase().includes(search.trim().toLowerCase())
      ? [{ slug, name: place.name, image: place.image }] : []);
  return <DestinationLibrary cards={cards} search={search} query={libraryQuery(search)} />;
}
