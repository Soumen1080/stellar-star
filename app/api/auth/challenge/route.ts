import { NextRequest, NextResponse } from "next/server";
import { toPublicErrorResponse, PublicApiError } from "@/lib/api/errors";
import { Account, TransactionBuilder, Memo, Operation, Keypair } from "@stellar/stellar-sdk";
import { NETWORK_PASSPHRASE, TX_BASE_FEE } from "@/lib/utils/constants";
import { generateChallengeSignature, CHALLENGE_TTL_MS } from "@/lib/supabase/serverAuth";
import { issueChallenge, AuthStoreError } from "@/lib/auth/challengeStore";
import { enforceAbuseProtection } from "@/lib/security/abuseProtection";
import crypto from "crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const AUTH_NOT_CONFIGURED_CODE = "AUTH_NOT_CONFIGURED";
export const CHALLENGE_UNAVAILABLE_CODE = "CHALLENGE_UNAVAILABLE";
export const INVALID_WALLET_ADDRESS_CODE = "INVALID_WALLET_ADDRESS";

function isServerConfigError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /JWT_ACTIVE_KEY_ID|JWT_SIGNING_KEYS|SUPABASE_JWT_SECRET|JWT_SECRET|must be configured|signing secrets|active JWT key/i.test(
    error.message,
  );
}

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const address = searchParams.get("address");

    if (!address) {
      return NextResponse.json(
        { error: "Wallet address is required.", code: INVALID_WALLET_ADDRESS_CODE },
        { status: 400 },
      );
    }

    // Verify it is a valid Stellar public key
    try {
      Keypair.fromPublicKey(address);
    } catch {
      return NextResponse.json(
        { error: "Invalid Stellar public key.", code: INVALID_WALLET_ADDRESS_CODE },
        { status: 400 },
      );
    }

    const abuse = await enforceAbuseProtection(request, "auth.challenge", address);
    if (!abuse.ok) return abuse.response;

    const nonce = crypto.randomUUID();
    const expiration = Date.now() + CHALLENGE_TTL_MS;
    const signature = generateChallengeSignature(address, nonce, expiration);

    await issueChallenge(address, nonce, expiration);
    // Build challenge transaction
    // Sequence number -1 so it gets incremented to 0 when building.
    const account = new Account(address, "-1");
    const tx = new TransactionBuilder(account, {
      fee: String(TX_BASE_FEE),
      networkPassphrase: NETWORK_PASSPHRASE,
    })
      .addMemo(Memo.text(`Auth ${nonce.slice(0, 8)}`))
      .setTimeout(Math.floor(CHALLENGE_TTL_MS / 1000))
      .addOperation(
        Operation.manageData({
          name: "StellarStar Auth",
          value: Buffer.from(nonce),
          source: address,
        })
      )
      .build();

    const xdr = tx.toXDR();

    return NextResponse.json(
      { xdr, nonce, expiration, signature },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (error: unknown) {
    console.error("Challenge generation error:", error);
    const publicError = isServerConfigError(error)
      ? new PublicApiError(
          "Wallet authentication is not configured on this server.",
          AUTH_NOT_CONFIGURED_CODE,
          503,
        )
      : error instanceof AuthStoreError
        ? new PublicApiError(
            "Verification service is temporarily unavailable. Please try again shortly.",
            CHALLENGE_UNAVAILABLE_CODE,
            503,
          )
        : error;

    return toPublicErrorResponse(publicError, {
      fallbackMessage: "Failed to generate challenge",
      route: "/api/auth/challenge",
      method: "GET",
    });
  }
}
