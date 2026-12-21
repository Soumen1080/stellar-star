import { matches, quote } from "../../lib/bookings/quote";
import type { Departure } from "../../lib/catalog/availability";
import type { Rule } from "../../lib/bookings/feeRules";

const date: Departure = { id: "d", slug: "trip", package_id: "p", package_name: "Trip", capacity: 5,
  remaining: 4, status: "open", starts_on: "2030-01-01", ends_on: "2030-01-02",
  time_zone: "UTC", booking_deadline: "2029-12-31T00:00Z" };
const rule: Rule = { id: "v1", package_id: "p", state: "active", zone: "UTC",
  starts_at: "2028-01-01T00:00Z", ends_at: "2030-01-01T00:00Z",
  terms: { base: "100", kind: "percent", fee: "5", currency: "XLM", cancellation: "Refund before cutoff" } };
const now = Date.parse(rule.starts_at);

test("server prices 210 XLM, ignores client total and binds party and expiry", () => {
  const client = { party: 2, total: "1" };
  const first = quote(date, rule, client.party, [], now);
  const second = quote(date, rule, 3, [], now);
  expect(first.total).toBe("210.0000000");
  expect(second.total).toBe("315.0000000");
  expect(matches(first, date.id, 3, now)).toBe(false);
  expect(matches(first, date.id, 2, now + 900000)).toBe(false);
});

test("fee rounds once, extras included, mandatory excluded", () => {
  const terms = { ...rule.terms, currency: "USD" as const, base: "0.09", charges: [
    { label: "Meal", amount: "0.01", mandatory: false },
    { label: "Tax", amount: "1", mandatory: true },
  ] };
  expect(quote(date, { ...rule, terms }, 1, [], now).total).toBe("1.09");
  expect(quote(date, { ...rule, terms }, 1, ["Meal"], now).total).toBe("1.11");
  expect(() => quote(date, { ...rule, state: "retired" }, 2, [], now)).toThrow();
  expect(() => quote({ ...date, remaining: 0 }, rule, 2, [], now)).toThrow();
});

test("rule transition preserves old snapshot", () => {
  const at = now + 1000;
  const first = quote(date, { ...rule, ends_at: new Date(at).toISOString() }, 2, [], at - 1);
  const next = quote(date, { ...rule, id: "v2", starts_at: new Date(at).toISOString() }, 2, [], at);
  expect(first.version).toBe("v1");
  expect(next.version).toBe("v2");
  expect(matches(first, date.id, 2, at)).toBe(false);
});
