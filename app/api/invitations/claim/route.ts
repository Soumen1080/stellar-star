import { NextRequest, NextResponse } from "next/server";
import { claimTripInvite } from "@/lib/invitations/claim";
import { requireIdempotencyKey, runIdempotentMutation } from "@/lib/idempotency/route";
import { enforceAbuseProtection, enforceIdempotencyKeyLimit } from "@/lib/security/abuseProtection";
import { authenticateWalletRequest } from "@/lib/api/routeGuard";
import { parseJsonBody } from "@/lib/api/bodyLimits";
import { invitationErrorResponse } from "@/lib/invitations/publicErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const auth = authenticateWalletRequest(request, { message: "Unauthorized: Sign in with your wallet before claiming a slot." });
  if (!auth.ok) return auth.response;
  const session = auth.ctx.claims;
  const abuse = await enforceAbuseProtection(request, "invitation.claim", session.wallet_address);
  if (!abuse.ok) return abuse.response;

  type ClaimBody = {
    token?: string;
    selectedMemberId?: string;
    tripId?: string;
    idempotencyKey?: string;
  };

  const parsedBody = await parseJsonBody<ClaimBody>(request, { route: "/api/invitations/claim" });
  if (!parsedBody.ok) return parsedBody.response;
  const body = parsedBody.value;

  // Issue #412: a valid key is required before any work.
  const idempotency = requireIdempotencyKey(request, { body });
  if (!idempotency.ok) return idempotency.response;

  const token = body?.token;
  if (typeof token !== "string" || !token.trim()) {
    return NextResponse.json({ code: "INVITE_TOKEN_REQUIRED", error: "Invitation token is required." }, { status: 400 });
  }
  if ([body.tripId, body.selectedMemberId].some((value) => value !== undefined && typeof value !== "string")) {
    return NextResponse.json({ code: "INVALID_INVITE_CLAIM", error: "Trip and member identifiers must be strings." }, { status: 400 });
  }

  try {
    const serverClient = auth.ctx.db();
    const keyLimit = await enforceIdempotencyKeyLimit(request, session.wallet_address, idempotency.key);
    if (!keyLimit.ok) return keyLimit.response;

    return await runIdempotentMutation({
      request,
      client: serverClient,
      key: idempotency.key,
      replayFields: ["success", "tripId", "tripName", "memberId", "memberName"],
      principal: session.wallet_address,
      // Kept from the pre-#412 wrapper so keys stored before the change still match.
      endpoint: "/api/invitations/claim",
      payload: body,
      execute: async () => {
        const claimed = await claimTripInvite(
          token,
          session.wallet_address,
          body.selectedMemberId,
          serverClient,
          body.tripId,
        );
        return NextResponse.json(claimed, { headers: { "Cache-Control": "no-store" } });
      },
    });
  } catch (err) {
    return invitationErrorResponse(err, request);
  }
}
