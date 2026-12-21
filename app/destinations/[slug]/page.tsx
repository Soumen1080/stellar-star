import Link from "next/link";
import { DeparturePicker } from "@/components/catalog/DeparturePicker";
import { notFound } from "next/navigation";
import { DestinationPreview } from "@/components/catalog/DestinationPreview";
import { validSlug } from "@/lib/catalog/publishing";
import { createServerAnonClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export default async function DestinationPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!validSlug(slug)) notFound();
  const { data, error } = await createServerAnonClient()
    .from("published_destinations").select("content").eq("slug", slug).maybeSingle();
  if (error) throw new Error("Unable to load destination.");
  if (!data) notFound();
  return (
    <main className="mx-auto max-w-2xl space-y-6 px-5 py-12">
      <Link href="/destinations" className="text-teal-800 underline">All destinations</Link>
      <h1 className="sr-only">{data.content.name}</h1>
      <DestinationPreview content={data.content} />
      <DeparturePicker key={slug} slug={slug} />
    </main>
  );
}
