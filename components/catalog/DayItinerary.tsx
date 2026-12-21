import type { GuidePackage } from "@/lib/catalog/guides";
import { money } from "@/lib/catalog/selection";

export default function DayItinerary({ trip, extras, toggle }: {
  trip: GuidePackage;
  extras: number[];
  toggle: (index: number) => void;
}) {
  return (
    <ol className="space-y-4">
      {trip.days.map((summary, index) => {
        const day = trip.plan?.days[index];
        return (
          <li key={index} className="space-y-4 rounded-3xl bg-white p-5">
            <h3 className="text-xl font-bold">Day {index + 1} · {summary}</h3>
            {day && (
              <>
                {day.alerts?.length ? (
                  <ul className="flex flex-wrap gap-2">
                    {day.alerts.map(alert => <li key={alert} className="rounded-lg bg-amber-100 px-3 py-1 font-medium text-amber-950">{alert}</li>)}
                  </ul>
                ) : null}
                <dl className="grid gap-3 sm:grid-cols-2">
                  {[
                    ["Approximate travel", day.travel], ["Accommodation", day.accommodation],
                    ["Meals", day.meals], ["Activity level", day.intensity], ["Accessibility", day.access],
                  ].map(([label, value]) => (
                    <div key={label}><dt className="font-semibold text-teal-900">{label}</dt><dd>{value}</dd></div>
                  ))}
                </dl>
                {day.optional && trip.plan && (
                  <label className="flex cursor-pointer items-start gap-3 rounded-xl border p-4">
                    <input type="checkbox" checked={extras.includes(index)} onChange={() => toggle(index)}
                      className="mt-1 h-5 w-5 shrink-0 accent-teal-800" />
                    Optional · {day.optional.name} (+{money(trip.plan.currency, day.optional.priceMinor)} per person)
                  </label>
                )}
              </>
            )}
          </li>
        );
      })}
    </ol>
  );
}
