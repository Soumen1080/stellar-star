import { applies, calculate, type Rule } from "../../lib/bookings/feeRules";

const rule: Rule = { id: "a", package_id: "p", zone: "UTC", starts_at: "2029-01-01T00:00Z",
  ends_at: "2030-01-01T00:00Z", state: "active", terms: { currency: "USD", base: "10", kind: "flat", fee: "5" } };

test("adjacent versions and flat fees", () => {
  const next = { ...rule, starts_at: rule.ends_at, ends_at: "2031-01-01T00:00Z" };
  const at = Date.parse(rule.ends_at);
  expect(applies(rule, at - 1)).toBe(true);
  expect(applies(rule, at)).toBe(false);
  expect(applies(next, at)).toBe(true);
  expect(calculate(rule.terms, 4).total).toBe(4500n);
  expect(() => calculate({ ...rule.terms, kind: "percent", fee: "101" }, 4)).toThrow();
});
