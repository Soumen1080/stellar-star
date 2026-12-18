import { NextResponse } from "next/server";
import { classifyApiError, toPublicErrorResponse } from "@/lib/api/errors";

const failures = {
  INVITE_NOT_FOUND: [404, "This invitation link is invalid. Check the link or ask the organizer for a new one."],
  INVITE_EXPIRED: [410, "This invitation has expired. Ask the organizer for a new link."],
  INVITE_REVOKED: [410, "This invitation was revoked. Ask the organizer for a new link."],
  INVITE_EXHAUSTED: [410, "This invitation has no uses left. Ask the organizer for a new link."],
  TRIP_NOT_FOUND: [410, "This invitation is no longer available. Contact the organizer."],
  TRIP_MISMATCH: [403, "This invitation belongs to a different trip. Check the link with the organizer."],
  INVITE_MEMBER_MISMATCH: [403, "This invitation is for a different slot. Check the link with the organizer."],
  MEMBER_NOT_FOUND: [400, "This slot is unavailable. Choose another slot or ask the organizer for a new link."],
  SLOT_ALREADY_CLAIMED: [409, "This slot was already claimed. Choose another available slot or ask the organizer for a new link."],
  WALLET_ALREADY_MEMBER: [409, "This wallet has already joined. Open Trips or switch wallets to join with another account."],
  INVALID_CLAIM_WALLET: [400, "Connect a valid Stellar wallet to join this trip."],
} as const;

export function invitationErrorResponse(error: unknown, request: Request) {
  const code = error instanceof Error ? error.message.split(":", 1)[0] : "";
  if (Object.prototype.hasOwnProperty.call(failures, code)) {
    const [status, message] = failures[code as keyof typeof failures];
    return NextResponse.json({ code, error: message }, {
      status,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const classified = classifyApiError(error);
  return toPublicErrorResponse(error, {
    requestId: request.headers.get("x-request-id"),
    fallbackMessage: "Unable to process this invitation. Please try again.",
    route: new URL(request.url).pathname,
    method: request.method,
    status: classified.status >= 500 ? classified.status : 500,
    code: "INVITATION_SERVICE_ERROR",
  });
}
