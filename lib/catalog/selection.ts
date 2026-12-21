import type { PackagePlan } from "../../types/catalog";

export function available(plan: PackagePlan | undefined, party: number, today: string) {
  return plan?.departures.filter(d => d.date > today && d.seats >= party) ?? [];
}

export function quote(plan: PackagePlan, party: number, selected: number[]) {
  const extras = plan.days.flatMap((day, index) =>
    day.optional && selected.includes(index) ? [day.optional] : []);
  const base = plan.priceMinor * party;
  return { extras, base, total: base + extras.reduce((n, item) => n + item.priceMinor * party, 0) };
}

export function money(currency: string, minor: number) {
  const formatter = new Intl.NumberFormat("en-US", { style: "currency", currency });
  const digits = formatter.resolvedOptions().maximumFractionDigits ?? 2;
  return formatter.format(minor / 10 ** digits);
}
