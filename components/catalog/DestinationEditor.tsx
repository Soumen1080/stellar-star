"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useAccessToken } from "@/lib/supabase/useSession";
import {
  emptyDestination, emptyPackage, publicationErrors, validSlug,
  type Action, type DayPackage, type Destination, type Edition,
} from "@/lib/catalog/publishing";
import { DestinationPreview } from "./DestinationPreview";

const endpoint = "/api/manage/destinations";
const button = "rounded-xl border bg-white px-3 py-2 text-sm font-semibold hover:border-teal-600 disabled:opacity-50";
const input = "mt-1 block w-full scroll-mt-6 rounded-lg border border-gray-300 bg-white px-3 py-2 font-normal focus:outline-teal-700";
const blank = (): Edition => ({
  slug: "", revision: 0, draft: emptyDestination(), published: null, published_revision: null,
});

export function DestinationEditor() {
  const token = useAccessToken();
  if (!token) return <Link href="/auth" className="underline">Sign in with a staff wallet</Link>;
  return <Workspace key={token} token={token} />;
}

function Workspace({ token }: { token: string }) {
  const [access, setAccess] = useState<{ slugs: string[]; canPublish: boolean }>();
  const [saved, setSaved] = useState<Edition>(blank);
  const [draft, setDraft] = useState<Destination>(emptyDestination);
  const [slug, setSlug] = useState("");
  const [tab, setTab] = useState<"Preview" | "Saved draft" | "Public">("Preview");
  const [conflict, setConflict] = useState<Edition>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const dirty = saved.slug !== slug || JSON.stringify(saved.draft) !== JSON.stringify(draft);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(endpoint, {
          headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal: controller.signal,
        });
        const data = await response.json();
        if (response.ok) setAccess(data);
        else setNotice(data.error);
      } catch {
        if (!controller.signal.aborted) setNotice("Cannot load destinations. Reload to retry.");
      }
    }
    void load();
    return () => controller.abort();
  }, [token]);

  function show(edition: Edition) {
    setSaved(edition);
    setDraft(edition.draft);
    setSlug(edition.slug);
    setConflict(undefined);
    setTab("Preview");
  }

  async function request(action: Action | "open", target = slug) {
    if (action === "open" && dirty && !window.confirm("Discard your unsaved changes?")) return;
    if (action === "archive" && !window.confirm("Remove this destination from public pages? Your draft will remain.")) return;
    setNotice("");
    if (action === "open" && !target) return show(blank());
    setBusy(true);
    try {
      const opening = action === "open";
      const response = await fetch(opening ? `${endpoint}?slug=${encodeURIComponent(target)}` : endpoint, {
        method: opening ? "GET" : "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        cache: "no-store",
        body: opening ? undefined : JSON.stringify({
          action, slug, revision: saved.revision, draft: action === "save" ? draft : undefined,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        if (response.status === 409 && data.edition) setConflict(data.edition);
        setNotice(data.error || "Unable to complete this request.");
        return;
      }
      show(data.edition);
      setAccess(previous => previous && !previous.slugs.includes(target)
        ? { ...previous, slugs: [...previous.slugs, target].sort() } : previous);
      setNotice({ open: "", save: "Draft saved.", publish: "Published.", archive: "Archived." }[action]);
    } catch {
      setNotice("Connection interrupted. Your changes are still here. Retry to check the latest version.");
    } finally {
      setBusy(false);
    }
  }

  if (!access) return <p role="status">{notice || "Checking staff access…"}</p>;
  const issues = publicationErrors(draft);
  if (!validSlug(slug)) issues.unshift({ field: "slug", message: "Use lowercase words separated by hyphens for the slug." });
  const preview = tab === "Preview" ? draft : tab === "Public" ? saved.published : saved.revision ? saved.draft : null;
  function updatePackage(index: number, patch: Partial<DayPackage>) {
    setDraft({ ...draft, packages: draft.packages.map((pkg, i) => i === index ? { ...pkg, ...patch } : pkg) });
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <select aria-label="Open destination" className={button} disabled={busy} value={saved.slug}
          onChange={e => void request("open", e.target.value)}>
          <option value="">New destination</option>
          {access.slugs.map(value => <option key={value}>{value}</option>)}
        </select>
        <span className="text-sm">{access.canPublish ? "Publisher" : "Editor"} · Revision {saved.revision}
          {dirty && " · Unsaved changes"}</span>
        <Link href="/destinations" target="_blank" className="text-sm text-teal-800 underline">Public listing</Link>
      </div>
      <p role="status" className="font-medium text-teal-900">{busy ? "Working…" : notice}</p>
      {conflict && (
        <section role="alert" className="space-y-4 rounded-2xl border border-amber-400 bg-amber-50 p-5">
          <h2 className="font-bold">Compare changes before saving</h2>
          <p>Another editor saved revision {conflict.revision}. Your text is still in the form.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Comparison title="Your changes" content={draft} />
            <Comparison title="Latest draft" content={conflict.draft} />
          </div>
          <div className="flex flex-wrap gap-3">
            <button className={button} onClick={() => {
              setSaved(conflict);
              setConflict(undefined);
              setNotice("Review your text, then save a new revision to replace the latest draft.");
            }}>Keep my text for review</button>
            <button className={button} onClick={() => { show(conflict); setNotice("Latest draft loaded."); }}>
              Discard my changes and load latest
            </button>
          </div>
        </section>
      )}
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <fieldset disabled={busy} className="min-w-0 space-y-4 rounded-2xl border bg-white p-5 text-sm font-semibold">
          <label className="block">URL slug
            <input id="slug" className={input} readOnly={saved.revision > 0} maxLength={80} value={slug}
              onChange={e => setSlug(e.target.value)} />
          </label>
          <label className="block">Destination name
            <input id="name" className={input} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} />
          </label>
          <label className="block">Summary
            <textarea id="summary" rows={4} className={input} value={draft.summary} onChange={e => setDraft({ ...draft, summary: e.target.value })} />
          </label>
          {(["location", "season", "practical"] as const).map(key => (
            <label key={key} className="block">
              {{ location: "Location", season: "Travel season", practical: "Practical information" }[key]}
              <input className={input} value={draft[key] ?? ""} maxLength={5000}
                onChange={e => setDraft({ ...draft, [key]: e.target.value })} />
            </label>
          ))}
          <label className="block">Highlights (one per line)
            <textarea className={input} value={draft.highlights?.join("\n") ?? ""}
              onChange={e => setDraft({ ...draft, highlights: e.target.value.split("\n") })} />
          </label>
          <label className="block">Alternate spellings &amp; local names (one per line)
            <textarea className={input} value={draft.aliases?.join("\n") ?? ""}
              placeholder="e.g. Lisboa, Kyōto, Pink City"
              onChange={e => setDraft({ ...draft, aliases: e.target.value.split("\n") })} />
          </label>
          <label className="block">Cover path
            <input id="image" placeholder="/coast.jpg" className={input} value={draft.image} onChange={e => setDraft({ ...draft, image: e.target.value })} />
          </label>
          <label className="block">Image description
            <input id="imageAlt" className={input} value={draft.imageAlt} onChange={e => setDraft({ ...draft, imageAlt: e.target.value })} />
          </label>
          <label className="block">Cover credit
            <input className={input} maxLength={100} value={draft.coverCredit ?? ""}
              onChange={e => setDraft({ ...draft, coverCredit: e.target.value })} />
          </label>
          {draft.photos?.map((photo, i) => (
            <fieldset key={i} className="space-y-2 border-t py-3">
              <legend>Gallery photo {i + 1}</legend>
              {(["src", "caption", "credit"] as const).map(field => (
                <label key={field} className="block">{field === "src" ? "Local path" : field}
                  <input className={input} id={field === "src" ? `photo-${i}` : undefined}
                    value={photo[field]} maxLength={field === "credit" ? 100 : 5000}
                    onChange={e => setDraft({ ...draft, photos: draft.photos?.map((item, j) =>
                      j === i ? { ...item, [field]: e.target.value } : item) })} />
                </label>
              ))}
              <button className={button} onClick={() => setDraft({ ...draft,
                photos: draft.photos?.filter((_, j) => j !== i) })}>Remove photo</button>
            </fieldset>
          ))}
          <button className={button} disabled={(draft.photos?.length ?? 0) >= 20}
            onClick={() => setDraft({ ...draft, photos: [...(draft.photos ?? []),
              { src: "", caption: "", credit: "" }] })}>Add gallery photo</button>
          {draft.packages.map((pkg, i) => (
            <section key={i} className="space-y-3 border-t pt-4">
              <label className="block">Package {i + 1} name
                <input id={`package-${i}`} className={input} value={pkg.name} onChange={e => updatePackage(i, { name: e.target.value })} />
              </label>
              <label className="block">Inventory package slug (optional)
                <input className={input} value={pkg.inventorySlug ?? ""} maxLength={80}
                  onChange={e => updatePackage(i, { inventorySlug: e.target.value })} />
              </label>
              <label className="block">Duration in days
                <input id={`duration-${i}`} inputMode="numeric" className={input} value={pkg.duration}
                  onChange={e => updatePackage(i, { duration: e.target.value })} />
              </label>
              {pkg.days.map((day, j) => (
                <label key={j} className="block">Day {j + 1} plan
                  <textarea id={`day-${i}-${j}`} className={input} value={day}
                    onChange={e => updatePackage(i, { days: pkg.days.map((value, k) => k === j ? e.target.value : value) })} />
                </label>
              ))}
              <div className="flex flex-wrap gap-2">
                <button className={button} disabled={pkg.days.length >= 90}
                  onClick={() => updatePackage(i, { days: [...pkg.days, ""] })}>Add day</button>
                <button className={button} disabled={pkg.days.length <= 1}
                  onClick={() => updatePackage(i, { days: pkg.days.slice(0, -1) })}>Remove last day</button>
                <button className={button} onClick={() => setDraft({ ...draft, packages: draft.packages.filter((_, k) => k !== i) })}>
                  Remove package
                </button>
              </div>
            </section>
          ))}
          <button id="add-package" className={button} disabled={draft.packages.length >= 20}
            onClick={() => setDraft({ ...draft, packages: [...draft.packages, emptyPackage()] })}>Add package</button>
        </fieldset>
        <aside className="min-w-0 space-y-4">
          <div className="flex flex-wrap gap-2">
            {(["Preview", "Saved draft", "Public"] as const).map(label => (
              <button key={label} aria-pressed={tab === label} onClick={() => setTab(label)}
                className={button + " aria-pressed:border-teal-700 aria-pressed:text-teal-800"}>{label}</button>
            ))}
          </div>
          {tab === "Public" && saved.published && (
            <Link href={`/destinations/${saved.slug}`} target="_blank" className="block text-teal-800 underline">
              Open published revision {saved.published_revision}
            </Link>
          )}
          {preview ? <DestinationPreview content={preview} /> : <p>No {tab.toLowerCase()} version yet.</p>}
          {issues.length > 0 && (
            <section className="rounded-xl bg-amber-50 p-4 text-sm text-amber-950">
              <h2 className="font-bold">Before publishing</h2>
              <ul>{issues.map(({ field, message }) => (
                <li key={field}><a className="underline" href={`#${field}`}>{message}</a></li>
              ))}</ul>
            </section>
          )}
          <div className="flex flex-wrap gap-2">
            <button disabled={busy || !!conflict || !dirty || !validSlug(slug)} className={button}
              onClick={() => void request("save")}>Save draft</button>
            {access.canPublish && <>
              <button disabled={busy || !!conflict || dirty || !saved.revision || !!issues.length}
                className="rounded-xl bg-teal-800 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
                onClick={() => void request("publish")}>Publish saved draft</button>
              <button disabled={busy || !!conflict || dirty || !saved.published} className={button}
                onClick={() => void request("archive")}>Archive</button>
            </>}
          </div>
        </aside>
      </div>
    </div>
  );
}

function Comparison({ title, content }: { title: string; content: Destination }) {
  return (
    <div className="min-w-0 space-y-2 whitespace-pre-wrap rounded-xl bg-white p-4 text-sm [overflow-wrap:anywhere]">
      <h3 className="font-bold">{title}</h3>
      <p>{content.name}</p><p>{content.summary}</p>
      <p>{content.location} {content.season}</p>
      <p>{content.highlights?.join(" · ")}</p><p>{content.practical}</p>
      <p>Cover · {content.image}</p><p>Description · {content.imageAlt}</p>
      {content.packages.map((pkg, i) => (
        <div key={i}>
          <strong>{pkg.name} · {pkg.duration} {pkg.duration === "1" ? "day" : "days"}</strong>
          {pkg.inventorySlug && <p>Inventory · {pkg.inventorySlug}</p>}
          {pkg.days.map((day, j) => <p key={j}>Day {j + 1} · {day}</p>)}
        </div>
      ))}
    </div>
  );
}
