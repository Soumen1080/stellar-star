"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, ArrowRight, Landmark, Trees, Waves } from "lucide-react";
import Header from "@/components/layout/Header";
import { useLocale } from "@/context/LocaleContext";

const destinations = [
  { id: "kyoto", icon: Trees, color: "bg-teal-100 text-teal-900" },
  { id: "lisbon", icon: Waves, color: "bg-sky-100 text-sky-900" },
  { id: "jaipur", icon: Landmark, color: "bg-orange-100 text-orange-900" },
];

export default function TripsViewPage() {
  const { t } = useLocale();
  const params = useSearchParams();
  const selected = destinations.find(({ id }) => id === params.get("destination"));

  return (
    <>
      <Header />
      <main className="mx-auto max-w-5xl px-5 pb-32 pt-28 sm:pt-36">
        {selected ? (
          <article className="mx-auto max-w-xl">
            <Link href="/trips-view" replace className="inline-flex items-center gap-2 font-semibold text-teal-800 hover:underline">
              <ArrowLeft size={16} className="rtl:rotate-180" />
              {t("nav.tripsView")}
            </Link>
            <div className="mt-6 rounded-3xl border bg-white p-7">
              <selected.icon className={`mb-6 rounded-2xl p-3 ${selected.color}`} size={56} />
              <h1 className="text-3xl font-bold">{t(`guide.${selected.id}`)}</h1>
              <p className="mt-4 leading-8 text-[#555]">{t(`guide.${selected.id}.day`)}</p>
            </div>
          </article>
        ) : (
          <>
            <h1 className="text-4xl font-bold tracking-tight">{t("nav.tripsView")}</h1>
            <p className="mt-3 text-[#555]">{t("guide.browse")}</p>
            <ul className="my-8 grid gap-4 sm:grid-cols-3">
              {destinations.map(({ id, icon: Icon, color }) => (
                <li key={id}>
                  <Link href={`/trips-view?destination=${id}`}
                    className="group block rounded-3xl border bg-white p-6 transition hover:border-teal-500 hover:shadow-md">
                    <Icon className={`mb-8 rounded-2xl p-3 ${color}`} size={56} />
                    <span className="flex items-center justify-between gap-2 text-xl font-bold">
                      {t(`guide.${id}`)}
                      <ArrowRight className="shrink-0 text-teal-700 rtl:rotate-180" size={20} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
            <p className="text-sm text-[#555]">
              <Link href="/trips" className="font-bold text-teal-800 underline">{t("trips.myTrips")}</Link>
              {" · "}{t("guide.organize")}
            </p>
          </>
        )}
      </main>
    </>
  );
}
