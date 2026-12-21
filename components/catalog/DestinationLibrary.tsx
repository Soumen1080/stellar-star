"use client";

import Link from "next/link";
import Image from "next/image";
import Header from "@/components/layout/Header";
import { useLocale } from "@/context/LocaleContext";

export default function DestinationLibrary({ cards, search, query }: {
  cards: { slug: string; name: string; image: string }[] | null;
  search: string;
  query: string;
}) {
  const { t } = useLocale();
  return (
    <>
      <Header />
      <main className="mx-auto max-w-5xl space-y-6 px-5 pb-32 pt-32">
        <h1 className="text-4xl font-bold">{t("nav.tripsView")}</h1>
        <p>{t("guide.browse")}</p>
        <form action="/trips-view" className="flex gap-2">
          <input key={search} className="min-w-0 rounded-xl border p-3" name="q" aria-label="Search destinations"
            placeholder="Search destinations" defaultValue={search} />
          <button className="rounded-xl bg-teal-800 px-4 text-white">Search</button>
        </form>
        {search && <Link className="underline" href="/trips-view">Clear search</Link>}
        {!cards ? <p>Catalog temporarily unavailable. <a className="underline" href={"/trips-view" + query}>Try again</a></p>
          : !cards.length ? <p>No matching destinations.</p> : (
            <ul className="grid gap-5 sm:grid-cols-3">
              {cards.map(({ slug, name, image }) => (
                <li key={slug}>
                  <Link href={"/trips-view/" + slug + query}
                    className="block overflow-hidden rounded-3xl border bg-white hover:shadow-md">
                    <Image alt="" src={image} width={420} height={260} className="h-48 w-full object-cover" />
                    <span className="block break-words p-5 text-xl font-bold">{name}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        <p><Link href="/trips" className="font-bold text-teal-800 underline">{t("trips.myTrips")}</Link>
          {" · "}{t("guide.organize")}</p>
      </main>
    </>
  );
}
