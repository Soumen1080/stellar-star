import { NextRequest } from "next/server";
import { GET as verifyRoute } from "@/app/api/invitations/verify/route";
import { POST as claimRoute } from "@/app/api/invitations/claim/route";
import { __resetRateLimitsForTests } from "@/lib/auth/rateLimiter";
import { __resetIdempotencyForTests } from "@/lib/idempotency/store";
import { hashToken } from "@/lib/invitations/tokens";
import { signWalletSession } from "@/lib/supabase/serverAuth";
import * as supabase from "@/lib/supabase/server";

const WALLET = "GAYP4BR4UCI2OT6T7OMVZWWDGCFXHCB7NH64UNGPUHSND3F5SJKBS7AU";
const OTHER_WALLET = "GA4ZPR3FCSUCTM4NK4SKNMBXV4IS7CUDISAX7PWK3PWFBWIQH2OW2O6I";
const TRIP = "trip-tokyo";
const TOKEN = "tokyo-invitation";
const ORIGIN = "http://localhost:3000";
const NOW = Date.parse("2026-12-18T00:00:00Z");

function requestClaim(wallet: string, key: string, body: object = { token: TOKEN }) {
  return new NextRequest(`${ORIGIN}/api/invitations/claim`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${signWalletSession(wallet)}`,
      "Idempotency-Key": key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

function verify(token = TOKEN, trip = TRIP) {
  return verifyRoute(new NextRequest(`${ORIGIN}/api/invitations/verify?token=${token}&tripId=${trip}`));
}

/** Stand-in for the database RPC boundary, with independent ledger and membership rows. */
function database() {
  const invite = { tokenHash: hashToken(TOKEN), expiresAt: NOW + 1, revoked: false, uses: 0, maxUses: 1 };
  const members = new Map<string, string>();
  const ledger = new Map<string, Record<string, unknown>>();
  let temporaryError = false;

  const rpc = jest.fn(async (name: string, args: Record<string, string>) => {
    const key = `${args.p_wallet_address}:${args.p_key}`;
    const row = ledger.get(key);
    if (name === "claim_idempotency_key") {
      if (row) return { data: row, error: null };
      ledger.set(key, { outcome: "temporarily_locked", retry_after_seconds: 1 });
      return { data: { outcome: "new_claim" }, error: null };
    }
    if (name === "complete_idempotency_key") {
      ledger.set(key, {
        outcome: "completed_replay",
        response_status: args.p_response_status,
        response_body: args.p_response_body,
      });
      return { data: null, error: null };
    }
    if (name === "release_idempotency_key") {
      ledger.delete(key);
      return { data: null, error: null };
    }

    const failure = (message: string, code = "P0001") => ({ data: null, error: { code, message } });
    if (name !== "verify_trip_invite" && name !== "claim_trip_invite") throw new Error(name);
    if (temporaryError) return failure("connection refused in private_membership_table", "08006");
    if (args.p_token_hash !== invite.tokenHash) return failure("INVITE_NOT_FOUND: unknown token");
    if (invite.revoked) return failure("INVITE_REVOKED: revoked");
    if (invite.expiresAt <= NOW) return failure("INVITE_EXPIRED: expired");
    if (invite.uses >= invite.maxUses) return failure("INVITE_EXHAUSTED: maximum uses");

    if (name === "verify_trip_invite") {
      return { data: { trip_id: TRIP, trip_name: "Tokyo", unclaimed_members: [] }, error: null };
    }
    if (args.p_expected_trip_id && args.p_expected_trip_id !== TRIP) return failure("TRIP_MISMATCH: wrong trip");
    if (args.p_selected_member_id && args.p_selected_member_id !== "m-bob") {
      return failure("MEMBER_NOT_FOUND: private slot identifier");
    }

    invite.uses += 1;
    members.set(args.p_claiming_wallet, "m-bob");
    return { data: { success: true, trip_id: TRIP, trip_name: "Tokyo", member_id: "m-bob", member_name: "Bob" }, error: null };
  });
  const client = { rpc } as unknown as supabase.ServerClient;
  jest.spyOn(supabase, "createServerClientForToken").mockReturnValue(client);
  jest.spyOn(supabase, "createServiceRoleClient").mockReturnValue(client);
  return { invite, members, rpc, setTemporaryError: (value: boolean) => { temporaryError = value; } };
}

beforeEach(() => {
  __resetIdempotencyForTests();
  __resetRateLimitsForTests();
});

afterEach(() => jest.restoreAllMocks());

it("requires a token and enforces trip binding on verification and claim", async () => {
  const db = database();
  const missing = await claimRoute(requestClaim(WALLET, "claim-missing", {}));
  expect(missing.status).toBe(400);
  expect((await missing.json()).code).toBe("INVITE_TOKEN_REQUIRED");
  expect(db.rpc).not.toHaveBeenCalled();

  for (const response of [
    await verify(TOKEN, "different-trip"),
    await claimRoute(requestClaim(WALLET, "claim-mismatch", { token: TOKEN, tripId: "different-trip" })),
  ]) {
    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("TRIP_MISMATCH");
  }
  expect(db.invite.uses).toBe(0);
  expect(db.members.size).toBe(0);
});

it("requires a wallet session to claim", async () => {
  const response = await claimRoute(new NextRequest(`${ORIGIN}/api/invitations/claim`, { method: "POST" }));
  expect(response.status).toBe(401);
});

it.each([
  { code: "INVITE_NOT_FOUND", status: 404, token: "unknown", fields: {} },
  { code: "INVITE_EXPIRED", status: 410, token: TOKEN, fields: { expiresAt: NOW } },
  { code: "INVITE_REVOKED", status: 410, token: TOKEN, fields: { revoked: true } },
  { code: "INVITE_EXHAUSTED", status: 410, token: TOKEN, fields: { uses: 1 } },
])("returns $code from verification and claim", async ({ code, status, token, fields }) => {
  const db = database();
  Object.assign(db.invite, fields);
  for (const response of [
    await verify(token),
    await claimRoute(requestClaim(WALLET, "claim-invalid", { token })),
  ]) {
    expect(response.status).toBe(status);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ code, error: expect.stringContaining("organizer") });
  }
  expect(db.members.size).toBe(0);
  expect(db.invite.uses).toBe(fields.uses ?? 0);
});

it("retries the same key after validation and transient failures", async () => {
  const db = database();
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  const key = "claim-recover";
  const invalid = await claimRoute(requestClaim(WALLET, key, { token: TOKEN, selectedMemberId: "missing-slot" }));
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toEqual({ code: "MEMBER_NOT_FOUND", error: expect.any(String) });

  db.setTemporaryError(true);
  const transient = await claimRoute(requestClaim(WALLET, key));
  expect(transient.status).toBe(503);
  const publicError = await transient.json();
  expect(publicError).toEqual(expect.objectContaining({ code: "INVITATION_SERVICE_ERROR", requestId: expect.any(String) }));
  expect(JSON.stringify(publicError)).not.toContain("private_membership_table");
  expect(log.mock.calls.flat().join(" ")).toContain(publicError.requestId);
  expect(db.invite.uses).toBe(0);
  expect(db.members.size).toBe(0);

  db.setTemporaryError(false);
  const success = await claimRoute(requestClaim(WALLET, key));
  expect(success.status).toBe(200);
  expect(await success.json()).toEqual(expect.objectContaining({ tripId: TRIP, memberId: "m-bob" }));
  expect(db.invite.uses).toBe(1);
  expect([...db.members]).toEqual([[WALLET, "m-bob"]]);
});

it("gives the final use to one wallet and replays the winning claim after a lost response", async () => {
  const db = database();
  const claim = (wallet: string) => claimRoute(requestClaim(wallet, "claim-last-use"));
  const wallets = [WALLET, OTHER_WALLET];
  const responses = await Promise.all(wallets.map(claim));
  expect(responses.map((response) => response.status).sort()).toEqual([200, 410]);
  const winnerIndex = responses.findIndex((response) => response.status === 200);
  const winner = wallets[winnerIndex];
  expect((await responses[1 - winnerIndex].json()).code).toBe("INVITE_EXHAUSTED");
  expect(db.invite.maxUses - db.invite.uses).toBe(0);
  expect([...db.members]).toEqual([[winner, "m-bob"]]);

  // The first success never reached the client. Drop process-local state too.
  __resetIdempotencyForTests();
  const replay = await claim(winner);
  expect(replay.status).toBe(200);
  expect(replay.headers.get("Idempotent-Replayed")).toBe("true");
  expect(await replay.json()).toEqual(expect.objectContaining({ tripId: TRIP, memberId: db.members.get(winner) }));
  expect(db.rpc.mock.calls.filter(([name]) => name === "claim_trip_invite")).toHaveLength(2);
  expect(db.members.size).toBe(1);
  expect(db.invite.uses).toBe(1);
});
