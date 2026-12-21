import Image from "next/image";
import { validImage, type Destination } from "@/lib/catalog/publishing";

export function DestinationPreview({ content, compact = false }: { content: Destination; compact?: boolean }) {
  return (
    <article className="overflow-hidden rounded-2xl border bg-white [overflow-wrap:anywhere]">
      {validImage(content.image) && (
        <Image unoptimized src={content.image} alt={content.imageAlt} width={960} height={540}
          className="aspect-video w-full object-cover" />
      )}
      <div className="space-y-4 p-6">
        <h2 className="text-2xl font-bold">{content.name || "Untitled destination"}</h2>
        <p className="whitespace-pre-line text-gray-600">{content.summary}</p>
        {!compact && (
          <div>
            <p>{content.location} {content.season}</p>
            <p>{content.highlights?.join(" · ")}</p>
            <p>{content.practical}</p>
          </div>
        )}
        {!compact && content.packages.map((pkg, i) => (
          <section key={i} className="border-t pt-4">
            <h3 className="font-bold">{pkg.name || "Untitled package"} · {pkg.duration} {pkg.duration === "1" ? "day" : "days"}</h3>
            <ol className="mt-2 space-y-3">
              {pkg.days.map((day, j) => (
                <li key={j} className="whitespace-pre-line"><strong>Day {j + 1}</strong> · {day}</li>
              ))}
            </ol>
          </section>
        ))}
      </div>
    </article>
  );
}
