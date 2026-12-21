import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import Header from "@/components/layout/Header";
import DestinationOverview from "@/components/catalog/DestinationOverview";
import { libraryQuery, lookup } from "@/lib/catalog/links";

export const dynamic = "force-dynamic";
type Props = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ q?: string }>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const place = await lookup(slug);
  if (typeof place === "string") {
    return { title: "Destination unavailable", robots: { index: false }, openGraph: null, twitter: null };
  }
  const url = "/trips-view/" + slug;
  const title = place.name;
  const description = place.summary;
  const images = [{ url: place.image, alt: place.imageAlt }];
  return {
    title, description, alternates: { canonical: url },
    openGraph: { type: "website", url, title, description, images },
    twitter: { card: "summary_large_image", title, description, images },
  };
}

export default async function DestinationPage({ params, searchParams }: Props) {
  const { slug } = await params;
  const place = await lookup(slug);
  if (place === "missing") notFound();
  const query = libraryQuery((await searchParams).q);
  return (
    <>
      <Header />
      <main className="mx-auto max-w-4xl space-y-8 break-words px-5 pb-32 pt-32">
        <Link className="font-semibold text-teal-800 underline" href={"/trips-view" + query}>
          ← Destination library
        </Link>
        {place === "archived" ? (
          <h1 className="text-3xl font-bold">This destination has been archived. Explore other places in the library.</h1>
        ) : place === "offline" ? (
          <>
            <h1 className="text-3xl font-bold">The catalog is temporarily unavailable</h1>
            <a className="inline-block underline" href={"/trips-view/" + slug + query}>Try again</a>
          </>
        ) : (
          <>
            <DestinationOverview place={place} />
            <section id="itinerary" className="scroll-mt-28 space-y-4">
              <h2 className="text-2xl font-bold">Package itineraries</h2>
              {place.packages.map((pkg, i) => (
                <article key={i} className="rounded-2xl bg-white p-5">
                  <h3 className="font-bold">{pkg.name} · {pkg.duration} {pkg.duration === "1" ? "day" : "days"}</h3>
                  {pkg.days.map((day, j) => <p key={j}>Day {j + 1} · {day}</p>)}
                </article>
              ))}
            </section>
            <section id="booking" className="scroll-mt-28">
              <h2 className="text-2xl font-bold">Booking</h2>
              <p>Contact the organizer to confirm dates and availability before making plans.</p>
            </section>
          </>
        )}
      </main>
    </>
  );
}
