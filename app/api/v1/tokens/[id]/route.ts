import { NextRequest, NextResponse } from "next/server";
import { revokeToken } from "@/lib/api/tokens";
import { authenticateWalletRequest } from "@/lib/api/routeGuard";
import { enforceTokenManagementLimit } from "@/lib/api/tokenRoute";
import { requireIdempotencyKey, runIdempotentMutation } from "@/lib/idempotency/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";


export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = authenticateWalletRequest(request);
  const wallet = auth.ok ? auth.ctx.actor.wallet.toUpperCase() : null;
  if (!wallet) {
    return NextResponse.json(
      { code: "AUTH_REQUIRED", error: { code: "UNAUTHORIZED", message: "Wallet authentication required.", status: 401 } },
      { status: 401 }
    );
  }

  const limited = await enforceTokenManagementLimit(request, wallet);
  if (limited) return limited;

  const idempotency = requireIdempotencyKey(request, { format: "v1" });
  if (!idempotency.ok) return idempotency.response;

  const { id } = await params;
  return runIdempotentMutation({
    request,
    key: idempotency.key,
    replayFields: ["success", "message"],
    principal: wallet,
    payload: { tokenId: id },
    // The token store is process-local; so is the replay.
    persist: false,
    format: "v1",
    execute: async () => {
      const revoked = revokeToken(id, wallet);

      if (!revoked) {
        return NextResponse.json(
          {
            error: {
              code: "NOT_FOUND",
              message: "Token not found or not owned by authenticated wallet.",
              status: 404,
            },
          },
          { status: 404 }
        );
      }

      return NextResponse.json({ success: true, message: "Token successfully revoked." });
    },
  });
}
