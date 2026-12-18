import { NextRequest, NextResponse } from "next/server";
import { verifyTripInvite } from "@/lib/invitations/claim";
import { createServiceRoleClient } from "@/lib/supabase/server";
import { invitationErrorResponse } from "@/lib/invitations/publicErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("token");
  const tripId = request.nextUrl.searchParams.get("tripId") || undefined;

  if (!token || token.trim() === "") {
    return NextResponse.json({ code: "INVITE_TOKEN_REQUIRED", error: "token parameter is required." }, { status: 400 });
  }

  try {
    const serviceClient = createServiceRoleClient();
    const summary = await verifyTripInvite(token.trim(), serviceClient ?? undefined, tripId);
    return NextResponse.json(summary, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return invitationErrorResponse(err, request);
  }
}
