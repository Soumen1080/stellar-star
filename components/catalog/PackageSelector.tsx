"use client";

import { useState } from "react";
import type { GuidePackage } from "@/lib/catalog/guides";
import { available, money, quote } from "@/lib/catalog/selection";
import DayItinerary from "./DayItinerary";

export default function PackageSelector({ packages, today }: { packages: GuidePackage[]; today: string }) {
  const [index, setIndex] = useState(0);
  const [party, setParty] = useState(1);
  const [date, setDate] = useState("");
  const [notice, setNotice] = useState("");
  const [extras, setExtras] = useState<number[]>([]);
  const [review, setReview] = useState(false);
  const trip = packages[index];
  const plan = trip?.plan;
  const dates = available(plan, party, today);
  const price = plan && quote(plan, party, extras);
  const validDate = dates.some(d => d.date === date);

  function changeSelection(next: number, size: number) {
    const choices = available(packages[next].plan, size, today);
    if (date && !choices.some(d => d.date === date)) {
      setNotice(`${date} is unavailable for ${packages[next].name} with a party of ${size}. Choose another departure.`);
      setDate("");
    } else {
      setNotice("");
    }
    if (next !== index) setExtras([]);
    setIndex(next);
    setParty(size);
    setReview(false);
  }

  if (!trip) return <p>No packages are currently available.</p>;

  return (
    <>
      <section id="itinerary" className="scroll-mt-28 space-y-5">
        <fieldset>
          <legend className="mb-4 text-2xl font-bold">Package itineraries</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {packages.map((pkg, i) => (
              <label key={i} className={`flex cursor-pointer items-center gap-3 rounded-2xl border-2 p-4 font-semibold
                ${index === i ? "border-teal-700 bg-teal-50" : "border-gray-200 bg-white"}`}>
                <input name="package" type="radio" className="h-5 w-5 shrink-0 accent-teal-800"
                  checked={index === i} onChange={() => changeSelection(i, party)} />
                {pkg.name} · {pkg.days.length} {pkg.days.length === 1 ? "day" : "days"}
              </label>
            ))}
          </div>
        </fieldset>
        {plan && (
          <div aria-live="polite">
            <p><strong>Included transport</strong> · {plan.transport}</p>
            <p><strong>Meal plan</strong> · {plan.mealPlan}</p>
            <p className="mt-2 text-sm">{plan.live ? "Availability may change before booking." : "Sample itinerary, prices and departures for planning only."}</p>
          </div>
        )}
        <p role="status" className="font-medium text-amber-900">{notice}</p>
        <DayItinerary trip={trip} extras={extras} toggle={i => {
          setReview(false);
          setExtras(current => current.includes(i) ? current.filter(id => id !== i) : [...current, i]);
        }} />
        <a href="#booking" className="inline-block font-semibold text-teal-800 underline">Go to booking</a>
      </section>
      <section id="booking" className="scroll-mt-28 space-y-4 rounded-3xl bg-white p-5">
        <h2 className="text-2xl font-bold">Booking · {trip.name}</h2>
        {plan && price ? (
          <>
            <p>{money(plan.currency, plan.priceMinor)} per person</p>
            <div className="grid gap-4 sm:grid-cols-2">
              <label>Party size
                <select className="mt-1 block w-full rounded-xl border p-3" value={party}
                  onChange={e => changeSelection(index, Number(e.target.value))}>
                  {Array.from({ length: 8 }, (_, i) => <option key={i}>{i + 1}</option>)}
                </select>
              </label>
              <label>Departure
                <select className="mt-1 block w-full rounded-xl border p-3" value={date}
                  aria-describedby="departure-help" disabled={!dates.length}
                  onChange={e => { setDate(e.target.value); setNotice(""); setReview(false); }}>
                  <option value="">Choose a date</option>
                  {dates.map(d => <option key={d.date} value={d.date}>{d.date} · {d.seats} seats</option>)}
                </select>
              </label>
            </div>
            <p id="departure-help">{dates.length ? notice : "No available dates for this party. Try another package or party size."}</p>
            <p aria-live="polite" className="text-xl font-bold">Total · {money(plan.currency, price.total)}</p>
            <button type="button" disabled={!validDate} aria-expanded={review} onClick={() => setReview(!review)}
              className="rounded-xl bg-teal-800 px-5 py-3 font-semibold text-white disabled:opacity-50">
              {review ? "Hide review" : "Review booking"}
            </button>
            {review && validDate && (
              <section aria-label="Booking review" className="space-y-2 rounded-xl bg-teal-50 p-4">
                <h3 className="text-xl font-bold">Booking review</h3>
                <p>{trip.name} · {date} · Party of {party}</p>
                <p>Base price · {money(plan.currency, price.base)}</p>
                {price.extras.map(extra => (
                  <p key={extra.name}>{extra.name} · {money(plan.currency, extra.priceMinor * party)}</p>
                ))}
                <strong>Total · {money(plan.currency, price.total)}</strong>
                <p>No seats have been reserved or payments taken. Confirm your booking with the organizer.</p>
              </section>
            )}
          </>
        ) : <p>Contact the organizer to confirm dates, prices and availability.</p>}
      </section>
    </>
  );
}
