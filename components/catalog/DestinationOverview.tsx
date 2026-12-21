import type { Guide } from "@/lib/catalog/guides";
import DestinationGallery from "./DestinationGallery";

export default function DestinationOverview({ place }: { place: Guide }) {
  return (
    <article className="space-y-6">
      <h1 className="text-4xl font-bold">{place.name}</h1>
      <p className="max-w-2xl text-lg leading-8">{place.summary}</p>
      <nav aria-label="On this page" className="flex gap-6 font-semibold text-teal-800 underline">
        <a href="#itinerary">Itinerary</a>
        <a href="#booking">Booking</a>
      </nav>
      <DestinationGallery photos={[
        { src: place.image, caption: place.imageAlt, credit: place.coverCredit || "Unavailable" },
        ...(place.photos ?? []),
      ]} />
      <dl className="grid gap-6 rounded-3xl bg-white p-6 sm:grid-cols-2">
        {[
          ["Location", place.location ?? place.name],
          ["Highlights", (place.highlights ?? place.packages.map(p => p.name)).join(" · ")],
          ["Travel season", place.season ?? "Confirm seasonal availability with the organizer."],
          ["Before you go", place.practical ?? "Confirm the meeting point and access requirements before traveling."],
        ].map(([label, value]) => (
          <div key={label}><dt className="font-bold">{label}</dt><dd className="mt-1">{value}</dd></div>
        ))}
      </dl>
    </article>
  );
}
