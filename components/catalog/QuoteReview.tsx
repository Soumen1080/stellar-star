"use client";

import { useState } from "react";
import { useAccessToken } from "@/lib/supabase/useSession";
import type { Quote } from "@/lib/bookings/quote";
import type { Departure } from "@/lib/catalog/availability";

export function QuoteReview({ date, party, now, enabled }: {
  date: Departure; party: number; now: number; enabled: boolean;
}) {
  const token = useAccessToken();
  const [offer, setOffer] = useState<Quote>();
  const [previous, setPrevious] = useState<Quote>();
  const [extras, choose] = useState<string[]>([]);
  const [error, report] = useState("");
  const [busy, setBusy] = useState(false);
  if (!token) return <a className="underline" href="/auth">Sign in to get a quote</a>;
  async function refresh() {
    setBusy(true);
    report("");
    try {
      const response = await fetch("/api/bookings/quote", { method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ departure: date.id, party, extras }) });
      const data = await response.json();
      if (!response.ok) return report(data.error || "Retry quote.");
      setPrevious(offer);
      setOffer(data);
    } catch { report("Unable to verify price. Retry."); }
    finally { setBusy(false); }
  }

  return <section className="space-y-3 rounded border p-4">
    {offer && <>
      <h3>Quote {offer.id} · {offer.currency}</h3>
      {offer.options.map(c => <label className="block" key={c.label}>
        <input type="checkbox" disabled={busy} checked={extras.includes(c.label)}
          onChange={e => choose(e.target.checked ? [...extras, c.label] : extras.filter(x => x !== c.label))} />
        {c.label} (+{c.amount} per booking)
      </label>)}
      <p>Selected extras enter the subtotal before the management fee. Percentage fees round half up to
        {" "}{offer.decimals} decimals. Required charges come last.</p>
      {offer.lines.map((line, i) => {
        const old = previous?.lines[i];
        return <p key={i}>{line.label} · {line.amount}
          {old && (old.amount !== line.amount || old.label !== line.label) &&
            <mark> previously {old.label} · {old.amount} {previous?.currency}</mark>}</p>;
      })}
      <strong>Total {offer.total} {offer.currency}</strong>
      {previous && (previous.total !== offer.total || previous.currency !== offer.currency) &&
        <mark> previously {previous.total} {previous.currency}</mark>}
      <p>Cancellation · {offer.cancellation}</p>
      <p>Expires {new Date(offer.expires).toLocaleString("en-GB", { timeZone: date.time_zone })} ({date.time_zone})</p>
      <p role="status">{now >= Date.parse(offer.expires) ? "Expired. Refresh for current prices." :
        JSON.stringify(extras) !== JSON.stringify(offer.selected) ? "Extras changed. Refresh to recalculate." : ""}</p>
    </>}
    <p role="alert">{error}</p>
    <button className="underline" disabled={!enabled || busy} onClick={refresh}>{offer ? "Refresh quote" : "Get quote"}</button>
  </section>;
}
