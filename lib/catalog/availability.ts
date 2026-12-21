import type { CatalogDeparture } from "@/types/catalog";

export type Departure = Omit<CatalogDeparture, "reserved_seats"> & {
  slug: string;
  package_name: string;
  remaining: number;
};

export function availability(d: Departure, party: number, now: number, verified = true) {
  const cutoff = Date.parse(d.booking_deadline);
  if (!verified || !Number.isFinite(cutoff) || !Number.isInteger(d.remaining) ||
      d.remaining < 0 || d.remaining > d.capacity) return "Temporarily unavailable";
  if (d.status !== "open" || cutoff <= now) return "Closed";
  if (!d.remaining) return "Sold out";
  if (!Number.isInteger(party) || party < 1) return "Enter a whole number of travelers";
  if (party > d.capacity) return `Maximum party size is ${d.capacity}`;
  if (party > d.remaining) return `Only ${d.remaining} left for your group of ${party}`;
  return "Available";
}

export function nearby(rows: Departure[], selected: Departure, party: number, now: number) {
  const distance = (d: Departure) => Math.abs(Date.parse(d.starts_on) - Date.parse(selected.starts_on));
  return rows.filter(d => d.package_id === selected.package_id && d.id !== selected.id &&
    availability(d, party, now) === "Available").sort((a, b) => distance(a) - distance(b))[0];
}

export function deadline(d: Departure) {
  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium", timeStyle: "long", timeZone: d.time_zone,
  }).format(new Date(d.booking_deadline)) + " (" + d.time_zone + ")";
}
