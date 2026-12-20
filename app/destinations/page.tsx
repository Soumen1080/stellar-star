import Link from "next/link";
import { DestinationPreview } from "@/components/catalog/DestinationPreview";
import { createServerAnonClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export default async function DestinationsPage() {
  const { data, error } = await createServerAnonClient()
    .from("published_destinations").select("slug, content").order("slug");
  if (error) throw new Error("Unable to load destinations.");
  return (
    <main className="mx-auto max-w-5xl space-y-6 px-5 py-12">
      <Link href="/" className="text-teal-800 underline">Home</Link>
      <h1 className="text-4xl font-bold">Destinations</h1>
      {!data.length && <p>No destinations published yet.</p>}
      <div className="grid gap-5 sm:grid-cols-2">
        {data.map(({ slug, content }) => (
          <Link key={slug} href={`/destinations/${slug}`} className="rounded-2xl hover:shadow-lg">
            <DestinationPreview compact content={content} />
          </Link>
        ))}
      </div>
    </main>
  );
}
