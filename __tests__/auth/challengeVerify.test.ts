/** @jest-environment node */

import crypto from "crypto";
import { NextRequest } from "next/server";
import { Keypair, TransactionBuilder, Account, Memo, Operation } from "@stellar/stellar-sdk";
import { NETWORK_PASSPHRASE, TX_BASE_FEE } from "@/lib/utils/constants";
import {
  generateChallengeSignature,
  signSupabaseJwt,
  signWalletSession,
  verifyWalletSession,
  refreshWalletSession,
  SESSION_REFRESH_WINDOW_SECONDS,
} from "@/lib/supabase/serverAuth";
import { GET as challengeGET } from "@/app/api/auth/challenge/route";
import { POST as verifyPOST } from "@/app/api/auth/verify/route";
import { POST as refreshPOST } from "@/app/api/auth/refresh/route";

// The verify route provisions the user profile through the server-side client.
// Stub it so these tests exercise the signature-verification path without a
// live database: `maybeSingle` resolving to no row is a wallet that has not
// signed up yet.
jest.mock("@/lib/supabase/server", () => {
  const builder: any = {
    from: jest.fn(() => builder),
    select: jest.fn(() => builder),
    eq: jest.fn(() => builder),
    update: jest.fn(() => builder),
    upsert: jest.fn(() => builder),
    maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
    single: jest.fn().mockResolvedValue({
      data: {
        id: "00000000-0000-4000-8000-000000000000",
        wallet_address: "GTEST",
        display_name: "Test User",
        created_at: "2024-01-01T00:00:00.000Z",
        updated_at: "2024-01-01T00:00:00.000Z",
        last_login_at: "2024-01-01T00:00:00.000Z",
      },
      error: null,
    }),
  };
  return {
    isServerSupabaseConfigured: () => true,
    createServerClientForToken: () => builder,
    createServerAnonClient: () => builder,
    // Auth abuse protection uses the same durable limiter as production.
    // Return an explicit successful limiter response rather than accidentally
    // testing a database-outage (503) path in signature tests.
    createServiceRoleClient: () => ({
      ...builder,
      rpc: jest.fn().mockResolvedValue({
        data: { allowed: true, remaining: 99, reset_ms: 60_000, count: 1 },
        error: null,
      }),
    }),
  };
});

function decodeJwt(token: string) {
  const [headerB64, payloadB64] = token.split(".");
  const pad = (s: string) => s + "=".repeat((4 - (s.length % 4)) % 4);
  const b64 = (s: string) => Buffer.from(pad(s).replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  return {
    header: JSON.parse(b64(headerB64)),
    payload: JSON.parse(b64(payloadB64)),
  };
}

function mockRequest(url: string) {
  return { url } as any;
}

function mockBody(body: unknown) {
  return new NextRequest("http://localhost/api/auth/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function getChallenge(address: string) {
  const res = await challengeGET(mockRequest(`http://localhost/api/auth/challenge?address=${address}`));
  const data = await res.json();
  return { status: res.status, ...data };
}

function buildChallengeTx(address: string, nonce: string) {
  const account = new Account(address, "-1");
  return new TransactionBuilder(account, {
    fee: String(TX_BASE_FEE),
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addMemo(Memo.text(`Auth ${nonce.slice(0, 8)}`))
    .setTimeout(300)
    .addOperation(
      Operation.manageData({
        name: "StellarStar Auth",
        value: Buffer.from(nonce),
        source: address,
      })
    )
    .build();
}

describe("wallet challenge issuance (GET /api/auth/challenge)", () => {
  it("rejects a malformed address before minting a challenge", async () => {
    const res = await challengeGET(mockRequest("http://localhost/api/auth/challenge?address=not-a-real-key"));
    expect(res.status).toBe(400);
  });

  it("returns a fresh nonce, a 5 minute expiration, and an HMAC signature over them", async () => {
    const keypair = Keypair.random();
    const challenge = await getChallenge(keypair.publicKey());

    expect(challenge.status).toBe(200);
    expect(typeof challenge.nonce).toBe("string");
    expect(challenge.expiration).toBeGreaterThan(Date.now());
    expect(challenge.expiration).toBeLessThanOrEqual(Date.now() + 5 * 60 * 1000 + 1000);
    expect(challenge.signature).toBe(
      generateChallengeSignature(keypair.publicKey(), challenge.nonce, challenge.expiration)
    );
  });
});

describe("wallet challenge verification (POST /api/auth/verify)", () => {
  it("issues a session JWT tied to the wallet address for a correctly signed challenge", async () => {
    const keypair = Keypair.random();
    const challenge = await getChallenge(keypair.publicKey());

    const tx = TransactionBuilder.fromXDR(challenge.xdr, NETWORK_PASSPHRASE);
    tx.sign(keypair);

    const res = await verifyPOST(
      mockBody({
        address: keypair.publicKey(),
        signedXdr: tx.toXDR(),
        nonce: challenge.nonce,
        expiration: challenge.expiration,
        signature: challenge.signature,
        displayName: "Test User",
      })
    );
    const data = await res.json();

    expect(res.status).toBe(200);
    const { header, payload } = decodeJwt(data.token);
    expect(header.alg).toBe("HS256");
    expect(payload.wallet_address).toBe(keypair.publicKey());
    expect(payload.aud).toBe("authenticated");
    expect(payload.role).toBe("authenticated");
    expect(payload.exp - payload.iat).toBe(24 * 60 * 60);
  });

  it("rejects a challenge whose HMAC signature was tampered with", async () => {
    const keypair = Keypair.random();
    const challenge = await getChallenge(keypair.publicKey());
    const tx = TransactionBuilder.fromXDR(challenge.xdr, NETWORK_PASSPHRASE);
    tx.sign(keypair);

    const res = await verifyPOST(
      mockBody({
        address: keypair.publicKey(),
        signedXdr: tx.toXDR(),
        nonce: challenge.nonce,
        expiration: challenge.expiration,
        signature: "0".repeat(challenge.signature.length),
      })
    );

    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/signature mismatch/i);
  });

  it("rejects an expired challenge even with a valid HMAC and a valid wallet signature", async () => {
    const keypair = Keypair.random();
    const nonce = "expired-nonce-1234";
    const expiration = Date.now() - 1000; // already expired
    const signature = generateChallengeSignature(keypair.publicKey(), nonce, expiration);

    const tx = buildChallengeTx(keypair.publicKey(), nonce);
    tx.sign(keypair);

    const res = await verifyPOST(
      mockBody({
        address: keypair.publicKey(),
        signedXdr: tx.toXDR(),
        nonce,
        expiration,
        signature,
      })
    );

    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/expired/i);
  });

  it("rejects a transaction signed by a different keypair than the claimed address", async () => {
    const ownerKeypair = Keypair.random();
    const attackerKeypair = Keypair.random();
    const challenge = await getChallenge(ownerKeypair.publicKey());

    // Attacker signs the owner's challenge with their own key, but still claims to be the owner.
    const tx = TransactionBuilder.fromXDR(challenge.xdr, NETWORK_PASSPHRASE);
    tx.sign(attackerKeypair);

    const res = await verifyPOST(
      mockBody({
        address: ownerKeypair.publicKey(),
        signedXdr: tx.toXDR(),
        nonce: challenge.nonce,
        expiration: challenge.expiration,
        signature: challenge.signature,
      })
    );

    expect(res.status).toBe(401);
    expect((await res.json()).error).toMatch(/signature verification failed/i);
  });

  it("rejects a transaction whose operation nonce does not match the issued challenge", async () => {
    const keypair = Keypair.random();
    const challenge = await getChallenge(keypair.publicKey());

    // Build a differently-noticed transaction but present the original challenge's
    // nonce/expiration/signature alongside it.
    const swappedTx = buildChallengeTx(keypair.publicKey(), "a-different-nonce-value");
    swappedTx.sign(keypair);

    const res = await verifyPOST(
      mockBody({
        address: keypair.publicKey(),
        signedXdr: swappedTx.toXDR(),
        nonce: challenge.nonce,
        expiration: challenge.expiration,
        signature: challenge.signature,
      })
    );

    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/invalid challenge operation/i);
  });

  it("rejects a transaction whose source account does not match the claimed address", async () => {
    const claimedKeypair = Keypair.random();
    const actualSigner = Keypair.random();
    const challenge = await getChallenge(claimedKeypair.publicKey());

    const tx = buildChallengeTx(actualSigner.publicKey(), challenge.nonce);
    tx.sign(actualSigner);

    const res = await verifyPOST(
      mockBody({
        address: claimedKeypair.publicKey(),
        signedXdr: tx.toXDR(),
        nonce: challenge.nonce,
        expiration: challenge.expiration,
        signature: challenge.signature,
      })
    );

    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/source account mismatch/i);
  });

  it("rejects requests missing required fields", async () => {
    const res = await verifyPOST(mockBody({ address: "GABC" }));
    expect(res.status).toBe(400);
  });
});

describe("serverAuth secret handling", () => {
  const originalSupabaseSecret = process.env.SUPABASE_JWT_SECRET;
  const originalJwtSecret = process.env.JWT_SECRET;

  afterEach(() => {
    process.env.SUPABASE_JWT_SECRET = originalSupabaseSecret;
    process.env.JWT_SECRET = originalJwtSecret;
  });

  it("throws instead of silently signing with a hardcoded fallback secret when unset", () => {
    delete process.env.SUPABASE_JWT_SECRET;
    delete process.env.JWT_SECRET;

    expect(() => generateChallengeSignature("GADDRESS", "nonce", Date.now())).toThrow(/SUPABASE_JWT_SECRET/);
    expect(() => signSupabaseJwt({ wallet_address: "GADDRESS" })).toThrow(/SUPABASE_JWT_SECRET/);
  });

  it("produces a JWT whose HMAC signature is invalidated by tampering with the payload", () => {
    const secret = process.env.SUPABASE_JWT_SECRET || process.env.JWT_SECRET || "";
    const base64url = (buf: Buffer) =>
      buf.toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
    const verify = (encodedHeader: string, encodedPayload: string, encodedSignature: string) => {
      const expected = base64url(
        crypto.createHmac("sha256", secret).update(`${encodedHeader}.${encodedPayload}`).digest()
      );
      return expected === encodedSignature;
    };

    const token = signSupabaseJwt({ wallet_address: "GADDRESS" }, 3600);
    const [encodedHeader, encodedPayload, encodedSignature] = token.split(".");

    expect(verify(encodedHeader, encodedPayload, encodedSignature)).toBe(true);

    const { payload: decoded } = decodeJwt(token);
    const tamperedPayload = base64url(
      Buffer.from(JSON.stringify({ ...decoded, wallet_address: "GATTACKER" }))
    );

    // Same signature, attacker-modified payload: must no longer verify.
    expect(verify(encodedHeader, tamperedPayload, encodedSignature)).toBe(false);
  });
});

describe("wallet JWT key rotation by key ID (#459)", () => {
  const previous = {
    active: process.env.JWT_ACTIVE_KEY_ID,
    keys: process.env.JWT_SIGNING_KEYS,
    overlap: process.env.JWT_PREVIOUS_KEYS_UNTIL,
  };
  afterEach(() => {
    if (previous.active === undefined) delete process.env.JWT_ACTIVE_KEY_ID;
    else process.env.JWT_ACTIVE_KEY_ID = previous.active;
    if (previous.keys === undefined) delete process.env.JWT_SIGNING_KEYS;
    else process.env.JWT_SIGNING_KEYS = previous.keys;
    if (previous.overlap === undefined) delete process.env.JWT_PREVIOUS_KEYS_UNTIL;
    else process.env.JWT_PREVIOUS_KEYS_UNTIL = previous.overlap;
  });

  function token(kid: string, secret: string) {
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const input = `${encode({ alg: "HS256", typ: "JWT", kid })}.${encode({ wallet_address: "GROTATION", exp: Math.floor(Date.now() / 1000) + 3600 })}`;
    const signature = crypto.createHmac("sha256", secret).update(input).digest("base64url");
    return `${input}.${signature}`;
  }

  it("accepts active and previous keys only during the configured overlap", () => {
    const keys = { current: "current-signing-secret-with-32-chars", previous: "previous-signing-secret-with-32chars" };
    process.env.JWT_ACTIVE_KEY_ID = "current";
    process.env.JWT_SIGNING_KEYS = JSON.stringify(keys);
    process.env.JWT_PREVIOUS_KEYS_UNTIL = String(Date.now() + 60_000);

    const active = signSupabaseJwt({ wallet_address: "GROTATION" });
    expect(JSON.parse(Buffer.from(active.split(".")[0], "base64url").toString()).kid).toBe("current");
    expect(verifyWalletSession(active)?.wallet_address).toBe("GROTATION");
    expect(verifyWalletSession(token("previous", keys.previous))?.wallet_address).toBe("GROTATION");
    expect(verifyWalletSession(token("unknown", "unknown-signing-secret-with-32chars"))).toBeNull();

    process.env.JWT_PREVIOUS_KEYS_UNTIL = String(Date.now() - 1);
    expect(verifyWalletSession(token("previous", keys.previous))).toBeNull();
    expect(verifyWalletSession(active)?.wallet_address).toBe("GROTATION");
  });
});

describe("silent session renewal & refresh endpoint (Issue #230)", () => {
  const TEST_WALLET = "GBTESTWALLETADDRESS000000000000000000000000000000000000";

  it("rejects renewal when token has more than the expiry skew window remaining", () => {
    // 2 hours remaining (> 1 hour window)
    const token = signWalletSession(TEST_WALLET, "test-user-id", 7200);
    const result = refreshWalletSession(token);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.status).toBe(400);
      expect(result.code).toBe("NOT_IN_REFRESH_WINDOW");
      expect(result.remainingSeconds).toBeGreaterThan(SESSION_REFRESH_WINDOW_SECONDS);
    }
  });

  it("renews token when within the expiry skew window (e.g. 30 minutes left)", () => {
    // 30 minutes remaining (< 1 hour window)
    const token = signWalletSession(TEST_WALLET, "test-user-id", 1800);
    const result = refreshWalletSession(token);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(typeof result.token).toBe("string");
      expect(result.claims.wallet_address).toBe(TEST_WALLET);
      expect(result.claims.sub).toBe("test-user-id");
      expect(result.expiresIn).toBe(24 * 60 * 60);

      // Verify the new token is valid
      const { payload } = decodeJwt(result.token);
      expect(payload.wallet_address).toBe(TEST_WALLET);
      expect(payload.sub).toBe("test-user-id");
      expect(payload.exp - payload.iat).toBe(24 * 60 * 60);
    }
  });

  it("rejects expired tokens from being renewed", () => {
    const expiredToken = signWalletSession(TEST_WALLET, "test-user-id", -60);
    const result = refreshWalletSession(expiredToken);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.status).toBe(401);
      expect(result.code).toBe("SESSION_EXPIRED");
    }
  });

  it("POST /api/auth/refresh returns 401 when token is missing", async () => {
    const req = {
      headers: { get: () => null },
      json: async () => ({}),
    } as any;

    const res = await refreshPOST(req);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.code).toBe("UNAUTHORIZED");
  });

  it("POST /api/auth/refresh returns 400 when session is not in refresh window", async () => {
    const token = signWalletSession(TEST_WALLET, "test-user-id", 7200);
    const req = {
      headers: { get: (name: string) => (name.toLowerCase() === "authorization" ? `Bearer ${token}` : null) },
      json: async () => ({}),
    } as any;

    const res = await refreshPOST(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("NOT_IN_REFRESH_WINDOW");
  });

  it("POST /api/auth/refresh succeeds and returns extended session when inside skew window", async () => {
    const token = signWalletSession(TEST_WALLET, "test-user-id", 1800);
    const req = {
      headers: { get: (name: string) => (name.toLowerCase() === "authorization" ? `Bearer ${token}` : null) },
      json: async () => ({}),
    } as any;

    const res = await refreshPOST(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(typeof body.token).toBe("string");
    expect(body.expiresIn).toBe(24 * 60 * 60);
    expect(body.claims.walletAddress).toBe(TEST_WALLET);
  });
});

describe("wallet challenge error classification (#519)", () => {
  const prevSecret = process.env.SUPABASE_JWT_SECRET;
  const prevJwtSecret = process.env.JWT_SECRET;
  const prevActiveId = process.env.JWT_ACTIVE_KEY_ID;
  const prevKeys = process.env.JWT_SIGNING_KEYS;

  afterEach(() => {
    if (prevSecret === undefined) delete process.env.SUPABASE_JWT_SECRET;
    else process.env.SUPABASE_JWT_SECRET = prevSecret;
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
    if (prevActiveId === undefined) delete process.env.JWT_ACTIVE_KEY_ID;
    else process.env.JWT_ACTIVE_KEY_ID = prevActiveId;
    if (prevKeys === undefined) delete process.env.JWT_SIGNING_KEYS;
    else process.env.JWT_SIGNING_KEYS = prevKeys;
  });

  it("returns INVALID_WALLET_ADDRESS without leaking diagnostics for bad addresses", async () => {
    const res = await challengeGET(mockRequest("http://localhost/api/auth/challenge?address=invalid"));
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(body.code).toBe("INVALID_WALLET_ADDRESS");
  });

  it("returns AUTH_NOT_CONFIGURED without exposing secret names or config values", async () => {
    delete process.env.SUPABASE_JWT_SECRET;
    delete process.env.JWT_SECRET;
    delete process.env.JWT_ACTIVE_KEY_ID;
    delete process.env.JWT_SIGNING_KEYS;

    const keypair = Keypair.random();
    const res = await challengeGET(
      mockRequest(`http://localhost/api/auth/challenge?address=${keypair.publicKey()}`),
    );
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body.code).toBe("AUTH_NOT_CONFIGURED");
    expect(body.error).not.toMatch(/JWT_ACTIVE_KEY_ID|JWT_SIGNING_KEYS|SUPABASE_JWT_SECRET|JWT_SECRET/i);
    expect(body.xdr).toBeUndefined();
    expect(body.nonce).toBeUndefined();
  });
});
