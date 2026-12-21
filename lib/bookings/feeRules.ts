import { divideBigInt } from "../money/rounding";

export const precision = { XLM: 7, USD: 2, EUR: 2, INR: 2 } as const;
export type Currency = keyof typeof precision;
export type Charge = { label: string; amount: string; mandatory: boolean };
export type Terms = {
  currency: Currency; base: string; kind: "flat" | "percent"; fee: string;
  charges?: Charge[]; cancellation?: string;
};
export type Rule = {
  id: string; package_id: string; starts_at: string; ends_at: string; zone: string;
  terms: Terms; state: "draft" | "active" | "retired";
};

export function units(value: string, currency: Currency) {
  if (!Object.hasOwn(precision, currency) || typeof value !== "string" ||
      !/^\d{1,9}(\.\d+)?$/.test(value) || value.length > 17) throw new Error("Invalid amount or currency.");
  const [whole, fraction = ""] = value.split(".");
  if (fraction.length > precision[currency]) throw new Error("Too many decimal places.");
  return BigInt(whole + fraction.padEnd(precision[currency], "0"));
}

export function display(value: bigint, currency: Currency) {
  const places = precision[currency];
  const digits = value.toString().padStart(places + 1, "0");
  return digits.slice(0, -places) + "." + digits.slice(-places);
}

// All selected extras are per booking and fee-bearing. Mandatory charges are excluded.
export function calculate(t: Terms, party: number, extras = 0n, mandatory = 0n) {
  if (!Number.isSafeInteger(party) || party < 1 || extras < 0n || mandatory < 0n ||
      !["flat", "percent"].includes(t.kind)) throw new Error("Invalid party or fee.");
  const base = units(t.base, t.currency) * BigInt(party);
  const rate = units(t.fee, t.kind === "flat" ? t.currency : "USD");
  if (!base || (t.kind === "percent" && rate > 10000n)) throw new Error("Check price and percentage.");
  const subtotal = base + extras;
  const fee = t.kind === "flat" ? rate : divideBigInt(subtotal * rate, 10000n, "half_up");
  return { base, subtotal, fee, total: subtotal + fee + mandatory };
}

export function applies(rule: Rule, now: number) {
  return rule.state === "active" && Date.parse(rule.starts_at) <= now && now < Date.parse(rule.ends_at);
}
