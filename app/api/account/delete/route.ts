import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { authenticateWalletRequest } from "@/lib/api/routeGuard";
import { requireIdempotencyKey, runIdempotentMutation } from "@/lib/idempotency/route";
import { createServiceRoleClient, isServerSupabaseConfigured } from "@/lib/supabase/server";
import { executeAccountDeletionStateMachine } from "@/lib/privacy/accountDeletionStateMachine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const auth = authenticateWalletRequest(request, { message: "Unauthorized: Sign in with your wallet to delete your account." });
  if (!auth.ok) return auth.response;
  const session = auth.ctx.claims;

  // Issue #412: a valid key is required before any work.
  const idempotency = requireIdempotencyKey(request);
  if (!idempotency.ok) return idempotency.response;

  if (!isServerSupabaseConfigured()) {
    return NextResponse.json(
      { error: "Database service is not configured on the server." },
      { status: 503 }
    );
  }

  try {
    const client = createServiceRoleClient();
    if (!client) return NextResponse.json({ error: "Account deletion service is not configured." }, { status: 503 });
    // Deletion purges the wallet's general-purpose ledger rows. Keep this
    // workflow's receipt under a separate, pseudonymous principal.
    const wallet = session.wallet_address.trim().toUpperCase();
    const principal = createHash("sha256").update(`account-deletion:${wallet}`).digest("hex");
    return await runIdempotentMutation({
      request,
      key: idempotency.key,
      client,
      endpoint: "account-deletion",
      replayFields: ["success", "state", "requestId", "deletedAt", "summary", "notice"],
      principal,
      payload: {},
      execute: async () => {
        const result = await executeAccountDeletionStateMachine(wallet, client);
        return NextResponse.json(result, { status: result.state === "held" ? 202 : 200, headers: { "Cache-Control": "no-store" } });
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to execute account deletion.";
    console.error("[account/delete] Failed to delete account:", err);
    return NextResponse.json(
      { error: message },
      { status: 500 }
    );
  }
}

export const DELETE = POST;
