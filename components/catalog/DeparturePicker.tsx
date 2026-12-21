"use client";

import { useEffect, useState } from "react";
import { QuoteReview } from "./QuoteReview";
import { availability, deadline, nearby, type Departure } from "@/lib/catalog/availability";

export function DeparturePicker({ slug }: { slug: string }) {
  const [rows, setRows] = useState<Departure[]>([]);
  const [selection, select] = useState<Departure>();
  const [size, setSize] = useState("1");
  const [status, setStatus] = useState<"loading" | "failed" | "ready">("loading");
  const [attempt, retry] = useState(0);
  const [now, setNow] = useState(0);

  useEffect(() => {
    let controller: AbortController | undefined;
    let offset = 0;
    async function refresh() {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      setStatus("loading");
      try {
        const response = await fetch(`/api/destinations/${slug}/departures`, { cache: "no-store", signal });
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (signal.aborted) return;
        offset = data.now - Date.now();
        setNow(data.now);
        setRows(data.departures);
        setStatus("ready");
      } catch {
        if (!signal.aborted) setStatus("failed");
      }
    }
    const visible = () => { if (!document.hidden) void refresh(); };
    void refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", visible);
    const timer = setInterval(() => setNow(Date.now() + offset), 1000);
    const poll = setInterval(visible, 60000);
    return () => {
      controller?.abort();
      clearInterval(timer);
      clearInterval(poll);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [slug, attempt]);

  const party = Number(size);
  const ready = status === "ready";
  const current = rows.find(d => d.id === selection?.id);
  const reason = current ? availability(current, party, now, ready) : "No longer listed";
  const alternative = selection && ready && reason !== "Available" && nearby(rows, selection, party, now);

  return <section className="space-y-4">
    <h2 className="text-xl font-semibold">Departures</h2>
    <label>Travelers <input className="w-20 rounded border p-2" type="number" min="1"
      value={size} onChange={event => setSize(event.target.value)} /></label>
    <div role="status">
      {status === "loading" && "Checking places…"}
      {status === "failed" && <>Temporarily unavailable. <button className="underline"
        onClick={() => retry(n => n + 1)}>Retry</button></>}
      {ready && !rows.length && "No upcoming departures."}
      {selection && <p>Selected {selection.package_name} · {selection.starts_on} · {ready ? reason : "Unverified"}</p>}
      {alternative && <button className="underline" onClick={() => select(alternative)}>
        Switch to {alternative.starts_on} for {party} travelers
      </button>}
    </div>
    {rows.map(d => {
      const state = availability(d, party, now, ready);
      return <button key={d.id} aria-pressed={current?.id === d.id} disabled={state !== "Available"}
        className="block w-full rounded-lg border p-4 text-left aria-pressed:border-teal-700 disabled:bg-gray-100"
        onClick={() => select(d)}>
        <strong>{d.package_name} · {d.starts_on} – {d.ends_on} ({d.time_zone})</strong><br />
        Requests close {deadline(d)}<br />
        Party 1–{d.capacity} · {ready && `${d.remaining} places left · `}{state}
      </button>;
    })}
    {current && <QuoteReview key={current.id + size} date={current} party={party} now={now}
      enabled={ready && reason === "Available"} />}
  </section>;
}
