import type { Booking, BookingRole, BookingState, Evidence } from "../../types/booking";

// A paid cancellation always enters refund review. Only the settlement service
// can attest funds. No caller-supplied evidence is accepted from travelers.
const actions: Record<BookingState, Partial<Record<BookingRole, BookingState[]>>> = {
  requested: { traveler: ["cancelled"], operator: ["supplier_review", "declined", "expired"] },
  supplier_review: { traveler: ["cancelled"], operator: ["awaiting_payment", "declined", "expired"] },
  awaiting_payment: { traveler: ["cancelled"], operator: ["cancelled", "expired"], verifier: ["confirmed"] },
  confirmed: { traveler: ["refund_pending"], operator: ["refund_pending"] },
  refund_pending: { verifier: ["refunded"] },
  declined: {}, expired: {}, cancelled: {}, refunded: {},
};

export function availableActions(booking: Booking, role: BookingRole, wallet: string, now: number) {
  if (role === "traveler" && booking.requester !== wallet) return [];
  const expired = now >= Date.parse(booking.deadline);
  return (actions[booking.state][role] ?? []).filter(state => {
    if (state === "expired") return expired;
    return !expired || !["supplier_review", "awaiting_payment", "confirmed"].includes(state);
  });
}

export function transition(booking: Booking, change: {
  role: BookingRole; actor: string; reason: string; version: number; state: BookingState;
}, now: number, evidence: Evidence = {}) {
  if (change.version !== booking.version) throw new Error("Booking changed. Review the latest status.");
  if (!change.actor.trim() || !change.reason.trim() ||
      !availableActions(booking, change.role, change.actor, now).includes(change.state))
    throw new Error("Action not permitted.");
  if (change.state === "awaiting_payment" && !evidence.supplierReference?.trim())
    throw new Error("Supplier reservation required.");
  if (change.state === "confirmed" && evidence.allocatedSeats !== booking.party)
    throw new Error("Seat allocation required.");
  if (["confirmed", "refunded"].includes(change.state) && (!evidence.verifiedReference?.trim() ||
    evidence.currency !== booking.quote.currency || evidence.amount !== booking.quote.total))
    throw new Error("Verified settlement required.");
  return { ...booking, state: change.state, version: booking.version + 1 };
}
