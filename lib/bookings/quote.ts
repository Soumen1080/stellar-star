import { availability, type Departure } from "../catalog/availability";
import { applies, calculate, display, precision, units, type Rule } from "./feeRules";

export function quote(date: Departure, rule: Rule, party: number, selected: string[], now: number) {
  const state = availability(date, party, now);
  if (state !== "Available") throw new Error(state + ". Choose another departure or group size.");
  if (rule.package_id !== date.package_id || !applies(rule, now)) throw new Error("Price changed. Refresh the quote.");
  const { currency, base, kind, fee, charges = [], cancellation } = rule.terms;
  if (!cancellation) throw new Error("Terms unavailable. Choose another package.");
  const options = charges.filter(c => !c.mandatory);
  if (!Array.isArray(selected) || new Set(selected).size !== selected.length ||
    selected.some(label => !options.some(c => c.label === label))) throw new Error("Extras changed. Review your choices.");
  const extras = options.filter(c => selected.includes(c.label));
  const required = charges.filter(c => c.mandatory);
  const sum = (items: typeof charges) => items.reduce((s, c) => s + units(c.amount, currency), 0n);
  const amounts = calculate(rule.terms, party, sum(extras), sum(required));
  const fmt = (n: bigint) => display(n, currency);
  const lines = [
    { label: `${party} × ${base}`, amount: fmt(amounts.base) },
    ...extras.map(c => ({ label: "Extra · " + c.label, amount: c.amount })),
    { label: kind === "flat" ? "Flat management fee" : `${fee}% of ${fmt(amounts.subtotal)}`, amount: fmt(amounts.fee) },
    ...required.map(c => ({ label: "Required · " + c.label, amount: c.amount })),
  ];
  return {
    id: crypto.randomUUID(), departure: date.id, party, selected: [...selected], version: rule.id,
    currency, cancellation, options, lines, total: fmt(amounts.total), decimals: precision[currency],
    issued: new Date(now).toISOString(),
    expires: new Date(Math.min(now + 900000, Date.parse(date.booking_deadline), Date.parse(rule.ends_at))).toISOString(),
  };
}
export type Quote = ReturnType<typeof quote>;

export function matches(q: Quote, departure: string, party: number, now: number) {
  return departure === q.departure && party === q.party && now < Date.parse(q.expires);
}
