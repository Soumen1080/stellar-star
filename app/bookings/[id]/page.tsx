"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { useAccessToken } from "@/lib/supabase/useSession";
import type { BookingState, BookingView } from "@/types/booking";

type Result = { booking: BookingView; actions: BookingState[] };
const label = (value: string) => value.replaceAll("_", " ");

export default function BookingPage() {
  const token = useAccessToken();
  const { id } = useParams<{ id: string }>();
  if (!token) return <a href="/auth">Sign in to view the booking</a>;
  return <Status key={token + id} token={token} id={id} />;
}

function Status({ token, id }: { token: string; id: string }) {
  const [operator, setOperator] = useState(false);
  const [result, setResult] = useState<Result>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, refresh] = useState(0);
  const endpoint = "/api/bookings?id=" + encodeURIComponent(id) + (operator ? "&as=operator" : "");
  useEffect(() => {
    const controller = new AbortController();
    setResult(undefined);
    setMessage("");
    fetch(endpoint, { signal: controller.signal, cache: "no-store", headers: { Authorization: "Bearer " + token } })
      .then(r => r.json()).then(data => {
        if (!controller.signal.aborted) data.booking ? setResult(data) : setMessage(data.error);
      }).catch(() => { if (!controller.signal.aborted) setMessage("Unable to load booking."); });
    return () => controller.abort();
  }, [endpoint, reload, token]);

  async function change(form: FormData) {
    setBusy(true);
    try {
      const response = await fetch(endpoint, { method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ ...Object.fromEntries(form), id, version: result?.booking.version }) });
      const data = await response.json();
      if (data.booking) setResult(data);
      setMessage(data.error || "Booking updated.");
    } catch { setMessage("Reload to verify the latest status."); }
    finally { setBusy(false); }
  }
  const b = result?.booking;
  return <main className="mx-auto max-w-2xl space-y-4 p-6">
    <h1 className="text-2xl font-semibold">Booking {id}</h1>
    <button className="underline" disabled={busy} onClick={() => refresh(n => n + 1)}>Reload</button>
    <button className="ml-4 underline" disabled={busy} onClick={() => setOperator(!operator)}>
      {operator ? "Traveler view" : "Operator view"}
    </button>
    <p role="status">{message}</p>
    {b && result && <>
      <h2 className="text-xl capitalize">{label(b.state)}</h2>
      <p>{b.party} travelers · {b.quote.total} {b.quote.currency} · {b.quote.cancellation}</p>
      <ol>{b.history.map(event => <li key={event.version}>{event.at} · {label(event.state)} ({event.role})</li>)}</ol>
      {!!result.actions.length && <form key={b.version} className="grid gap-3" onSubmit={e => {
        e.preventDefault();
        void change(new FormData(e.currentTarget));
      }}>
        <label>Move to <select name="state">{result.actions.map(s => <option key={s} value={s}>{label(s)}</option>)}</select></label>
        {result.actions.includes("awaiting_payment") &&
          <label>Supplier reservation required to request payment <input className="border" name="supplierReference" /></label>}
        <label>Reason <input className="border" required name="reason" /></label>
        <button disabled={busy} className="rounded bg-teal-800 p-2 text-white">Update booking</button>
      </form>}
    </>}
  </main>;
}
