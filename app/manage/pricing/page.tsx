"use client";

import { useEffect, useState } from "react";
import { useAccessToken } from "@/lib/supabase/useSession";
import { calculate, display, precision, type Terms, type Rule } from "@/lib/bookings/feeRules";
import type { Departure } from "@/lib/catalog/availability";

type Schedule = { rules: Rule[]; dates: Departure[]; publisher: boolean };
const endpoint = "/api/manage/pricing";

function preview(terms: Terms) {
  try {
    return [1, 4].map(n => {
      const { fee, total } = calculate(terms, n);
      return `${n} × ${terms.base} + ${display(fee, terms.currency)} fee = ${display(total, terms.currency)} ${terms.currency}`;
    }).join(" · ");
  } catch { return "Enter a positive base price and a valid fee (percentage up to 100 with two decimals)."; }
}

export default function Pricing() {
  const token = useAccessToken();
  const [schedule, setSchedule] = useState<Schedule>();
  const [message, setMessage] = useState("");
  const [version, refresh] = useState(0);
  const [reason, setReason] = useState("");
  const [pkg, setPackage] = useState("");
  const [terms, setTerms] = useState<Terms>({ currency: "XLM", base: "", kind: "flat", fee: "0" });
  useEffect(() => {
    let live = true;
    setSchedule(undefined);
    if (token) fetch(endpoint, { headers: { Authorization: "Bearer " + token } })
      .then(r => r.json()).then(data => {
        if (live) data.error ? setMessage(data.error) : setSchedule(data);
      }).catch(() => { if (live) setMessage("Unable to load pricing."); });
    return () => { live = false; };
  }, [token, version]);

  async function change(input: object) {
    try {
      const response = await fetch(endpoint, { method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ ...input, reason }) });
      if (!response.ok) return setMessage((await response.json()).error);
      setMessage("Price history updated.");
      setReason("");
      refresh(v => v + 1);
    } catch { setMessage("Check your connection and reload."); }
  }

  if (!token) return <a href="/auth">Sign in with a staff wallet</a>;
  const dates = schedule?.dates.filter(d => d.package_id === pkg) ?? [];
  return <main className="mx-auto max-w-3xl space-y-5 p-6 [&_input]:border [&_select]:border [&_button]:underline">
    <h1 className="text-2xl font-semibold">Package pricing</h1>
    <p role="status">{message}</p>
    <label>Package <select value={pkg} onChange={e => setPackage(e.target.value)}>
      <option value="">Choose package</option>
      {Array.from(new Map<string, Departure>(schedule?.dates.map(d => [d.package_id, d])).values()).map(d =>
        <option key={d.id} value={d.package_id}>{d.slug} / {d.package_name}</option>)}
    </select></label>
    {pkg && <>
      <p>Prices apply at quote time from local midnight on the first date until midnight starting the end date.
        All selected extras count toward the percentage. Mandatory charges come last.</p>
      <label>Reason for next change <input value={reason} onChange={e => setReason(e.target.value)} /></label>
      <form className="grid gap-3" onSubmit={e => {
        e.preventDefault();
        void change({ ...Object.fromEntries(new FormData(e.currentTarget)), package: pkg, action: "draft", terms });
      }}>
        <label>From <input name="start" required type="date" /></label>
        <label>Until (exclusive) <input name="end" required type="date" /></label>
        <label>Time zone <input name="zone" required key={pkg} defaultValue={dates[0]?.time_zone} /></label>
        <label>Currency <select value={terms.currency} onChange={e => setTerms({ ...terms, currency: e.target.value as Terms["currency"] })}>
          {Object.keys(precision).map(c => <option key={c}>{c}</option>)}</select></label>
        <label>Per person <input required value={terms.base} onChange={e => setTerms({ ...terms, base: e.target.value })} /></label>
        <label>Management fee <select value={terms.kind} onChange={e => setTerms({ ...terms, kind: e.target.value as Terms["kind"] })}>
          <option value="flat">Flat per booking</option><option value="percent">% of subtotal</option>
        </select> <input aria-label="Fee amount" required value={terms.fee} onChange={e => setTerms({ ...terms, fee: e.target.value })} /></label>
        <label>Cancellation terms <input required value={terms.cancellation ?? ""}
          onChange={e => setTerms({ ...terms, cancellation: e.target.value })} /></label>
        {terms.charges?.map((c, i) => {
          const edit = (patch: Partial<typeof c>) => setTerms({ ...terms,
            charges: terms.charges?.map((item, j) => i === j ? { ...item, ...patch } : item) });
          return <div key={i}>
            <input required aria-label="Charge name" value={c.label} onChange={e => edit({ label: e.target.value })} />
            <input required aria-label="Amount per booking" value={c.amount} onChange={e => edit({ amount: e.target.value })} />
            <label><input type="checkbox" checked={c.mandatory} onChange={e => edit({ mandatory: e.target.checked })} /> Mandatory</label>
            <button type="button" onClick={() => setTerms({ ...terms, charges: terms.charges?.filter((_, j) => i !== j) })}>Remove</button>
          </div>;
        })}
        <button type="button" onClick={() => setTerms({ ...terms, charges: [...terms.charges ?? [],
          { label: "", amount: "", mandatory: false }] })}>Add charge per booking</button>
        <output>Before extras and charges · {preview(terms)}</output>
        <button disabled={!reason.trim()}>Save draft</button>
      </form>
      {schedule?.rules.filter(r => r.package_id === pkg).map(r => <article className="border-t py-3" key={r.id}>
        <strong>{r.state} · {r.terms.kind} {r.terms.fee} · {r.zone}</strong>
        <p>{r.starts_at} – {r.ends_at}</p><p>{preview(r.terms)}</p>
        <p>Open dates with booking windows extending past the start · {dates.filter(d =>
          d.status === "open" && d.remaining && Date.parse(d.booking_deadline) > Math.max(Date.now(), Date.parse(r.starts_at))
          && Date.parse(r.ends_at) > Date.now()).map(d => d.starts_on).join(", ") || "None"}</p>
        {schedule.publisher && r.state !== "retired" && <button disabled={!reason.trim()}
          onClick={() => change({ action: r.state === "draft" ? "activate" : "retire", id: r.id })}>
          {r.state === "draft" ? "Activate" : "Retire"}</button>}
      </article>)}
    </>}
  </main>;
}
