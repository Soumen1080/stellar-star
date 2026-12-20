import { revalidatePath } from "next/cache";
import { limitedJson, parseJsonBody } from "@/lib/api/bodyLimits";
import { auditDestinationRelease } from "@/lib/audit/privilegedAudit";
import { destinationStaff } from "@/lib/catalog/staff";
import { publicationErrors, readDraft, validSlug } from "@/lib/catalog/publishing";
import { createServiceRoleClient, type ServerClient } from "@/lib/supabase/server";

const json = (body: unknown, status = 200) =>
  limitedJson(body, { status, headers: { "Cache-Control": "private, no-store" } });
const unavailable = () => json({ error: "Destination storage is unavailable. Try again." }, 503);
const head = (db: ServerClient, slug: string) =>
  db.from("destination_heads").select("*").eq("slug", slug).maybeSingle();

export async function GET(request: Request) {
  const staff = destinationStaff(request);
  if (!staff.ok) return staff.response;
  const db = createServiceRoleClient();
  if (!db) return unavailable();
  const slug = new URL(request.url).searchParams.get("slug");
  if (slug === null) {
    const { data, error } = await db.from("destination_heads").select("slug").order("slug");
    return error ? unavailable() : json({ slugs: data.map(row => row.slug), canPublish: staff.canPublish });
  }
  if (!validSlug(slug)) return json({ error: "Invalid destination slug." }, 400);
  const { data, error } = await head(db, slug);
  if (error) return unavailable();
  return data ? json({ edition: data }) : json({ error: "Destination not found." }, 404);
}

export async function POST(request: Request) {
  const staff = destinationStaff(request);
  if (!staff.ok) return staff.response;
  const parsed = await parseJsonBody<Record<string, unknown>>(request, { route: "/api/manage/destinations" });
  if (!parsed.ok) return parsed.response;
  const { action, slug, revision, draft } = parsed.value;
  if (action !== "save" && action !== "publish" && action !== "archive") return json({ error: "Invalid action." }, 400);
  if (action !== "save" && !staff.canPublish) return json({ error: "Publisher permission required." }, 403);
  if (!validSlug(slug) || typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) {
    return json({ error: "Invalid destination or revision." }, 400);
  }

  const db = createServiceRoleClient();
  if (!db) return unavailable();
  const { data: current, error } = await head(db, slug);
  if (error) return unavailable();
  const conflict = (latest: typeof current) => json({ error: "A newer revision was saved.", edition: latest }, 409);
  if ((current?.revision ?? 0) !== revision) return conflict(current);
  if (action === "archive" && !current?.published) return json({ error: "This destination is not public." }, 422);

  // Publish only the reviewed, persisted draft. Ignore any replacement in the request.
  const content = action === "save" ? readDraft(draft) : current?.draft;
  if (!content) return json({ error: "A saved destination draft is required." }, 400);
  if (action === "publish") {
    const issues = publicationErrors(content);
    if (issues.length) return json({ error: "Complete the required fields.", issues }, 422);
  }

  const next = revision + 1;
  const result = await db.from("destination_revisions").insert({
    slug, revision: next, action, content, actor_wallet: staff.wallet,
  });
  // Another editor can commit between the read and insert. The composite
  // primary key is the final check even on a different server instance.
  if (result.error?.code === "23505") {
    const latest = await head(db, slug);
    return latest.error ? unavailable() : conflict(latest.data);
  }
  if (result.error) return unavailable();

  if (action !== "save") {
    revalidatePath("/destinations");
    revalidatePath(`/destinations/${slug}`);
    await auditDestinationRelease(db, { ...staff, action, slug, revision: next });
  }
  return json({ edition: {
    slug, revision: next, draft: content,
    published: action === "save" ? current?.published ?? null : action === "publish" ? content : null,
    published_revision: action === "save" ? current?.published_revision ?? null : action === "publish" ? next : null,
  } });
}
