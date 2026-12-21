import type { Quote } from "../lib/bookings/quote";

export type BookingState = "requested" | "supplier_review" | "awaiting_payment" | "confirmed" |
  "declined" | "expired" | "cancelled" | "refund_pending" | "refunded";
export type BookingRole = "traveler" | "operator" | "verifier";
export type Booking = {
  id: string;
  requester: string;
  departure: string;
  party: number;
  quote: Quote;
  state: BookingState;
  version: number;
  deadline: string;
};
export type BookingEvent = {
  version: number;
  previous: number | null;
  state: BookingState;
  at: string;
  role: BookingRole;
};
export type BookingView = Booking & { history: BookingEvent[] };
export type Evidence = {
  supplierReference?: string;
  allocatedSeats?: number;
  verifiedReference?: string;
  currency?: string;
  amount?: string;
};
