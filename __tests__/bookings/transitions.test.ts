import { availableActions, transition } from "../../lib/bookings/transitions";
import type { Booking } from "../../types/booking";

const booking: Booking = {
  id: "b", requester: "customer", departure: "trip", party: 2,
  state: "supplier_review", version: 2, deadline: "2030-01-01T00:00Z",
  quote: { id: "00000000-0000-4000-8000-000000000001", party: 2, departure: "trip", currency: "XLM", total: "210", version: "v",
    cancellation: "Terms", selected: [], options: [], lines: [], decimals: 7, issued: "", expires: "" },
};
const approve = { actor: "staff", role: "operator", state: "awaiting_payment", reason: "held", version: 2 } as const;
const cancel = { actor: "customer", role: "traveler", state: "cancelled", reason: "plans changed", version: 2 } as const;
const hold = { supplierReference: "private" };

test("only the first concurrent action wins in either order", () => {
  const approved = transition(booking, approve, 0, hold);
  expect(() => transition(approved, cancel, 0)).toThrow();
  const cancelled = transition(booking, cancel, 0);
  expect(() => transition(cancelled, approve, 0, hold)).toThrow();
  expect(availableActions(cancelled, "operator", "staff", 0)).toEqual([]);
  expect(() => transition(booking, { ...cancel, actor: "other" }, 0)).toThrow();
  expect(() => transition(booking, approve, 0)).toThrow();
  expect(() => transition(booking, approve, Date.parse(booking.deadline), hold)).toThrow();
});

test("confirmation and refund require verified evidence", () => {
  const pending = transition(booking, approve, 0, hold);
  const pay = { ...approve, version: 3, role: "verifier", state: "confirmed" } as const;
  const proof = { verifiedReference: "receipt", currency: "XLM", amount: "210", allocatedSeats: 2 };
  expect(() => transition(booking, { ...pay, version: 2 }, 0, proof)).toThrow();
  expect(() => transition(pending, pay, 0, { ...proof, allocatedSeats: 1 })).toThrow();
  expect(() => transition(pending, pay, 0, { ...proof, amount: "1" })).toThrow();
  const confirmed = transition(pending, pay, 0, proof);
  const refund = transition(confirmed, { ...cancel, state: "refund_pending", version: 4 }, 0);
  expect(transition(refund, { ...pay, state: "refunded", version: 5 }, 0,
    { ...proof, verifiedReference: "refund" }).state).toBe("refunded");
  expect(confirmed.quote).toBe(booking.quote);
});
