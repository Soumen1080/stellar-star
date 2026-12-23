/**
 * __tests__/security/atomicIdempotency.test.ts
 *
 * Test suite for Issue #411: Atomically claim idempotency keys.
 *
 * Verifies:
 * 1. Atomic claim in a single transaction returning four deliberate outcomes:
 *    - new_claim
 *    - completed_replay
 *    - incompatible_key_conflict
 *    - temporarily_locked
 * 2. Parallel tests proving exactly one execution under concurrent retries.
 * 3. 409 Conflict rejection for key reuse with a different request payload.
 * 4. Storing completion only after the business operation finishes.
 * 5. Lease expiration and safe recovery for crashed workers.
 */

import { NextRequest } from "next/server";
import { POST as createExpense } from "@/app/api/v1/expenses/route";
import { POST as createToken } from "@/app/api/v1/tokens/route";
import { DELETE as deleteToken } from "@/app/api/v1/tokens/[id]/route";
import { POST as deleteAccount } from "@/app/api/account/delete/route";
import { clearSandboxData, fetchExpensesForTrip, insertTrip } from "@/lib/api/data";
import { __resetRateLimitsForTests } from "@/lib/auth/rateLimiter";
import { signWalletSession } from "@/lib/supabase/serverAuth";
import * as supabase from "@/lib/supabase/server";
import type { ServerClient } from "@/lib/supabase/server";
import * as tokens from "@/lib/api/tokens";
import * as webhooks from "@/lib/api/webhooks";
import * as deletion from "@/lib/privacy/accountDeletionStateMachine";

const { clearTokenStore, generateScopedToken, listTokensForWallet } = tokens;

import {
  withIdempotency,
  claimIdempotencyKey,
  completeIdempotencyClaim,
  releaseIdempotencyClaim,
  atomicClaimInMemory,
  IdempotencyConflictError,
  IdempotencyLockedError,
  computeRequestFingerprint,
  __resetIdempotencyForTests,
} from "@/lib/idempotency/store";

describe("Atomic Idempotency Claims (Issue #411)", () => {
  const TEST_WALLET = "GBZXN7PIRZGNMHGA728RGRTDGBLRYSPI7IRNVAXQIUI46G2XST4KSDUP";
  const ENDPOINT = "/api/expenses";

  beforeEach(() => {
    __resetIdempotencyForTests();
  });

  // --------------------------------------------------------------------------
  // 1. Four Deliberate Outcomes Evaluation
  // --------------------------------------------------------------------------
  describe("Deliberate Four-Outcome Claim Evaluation", () => {
    it("returns 'new_claim' on fresh unobserved key", async () => {
      const key = "fresh-claim-1";
      const fp = computeRequestFingerprint(TEST_WALLET, ENDPOINT, { amount: 100 });

      const claim = await claimIdempotencyKey({
        walletAddress: TEST_WALLET,
        key,
        endpoint: ENDPOINT,
        fingerprint: fp,
      });

      expect(claim.outcome).toBe("new_claim");
      expect(claim.lockedUntil).toBeDefined();
    });

    it("returns 'temporarily_locked' when claim is currently in progress within lease", async () => {
      const key = "in-flight-key-2";
      const fp = computeRequestFingerprint(TEST_WALLET, ENDPOINT, { amount: 100 });

      // First claim succeeds
      const claim1 = await claimIdempotencyKey({
        walletAddress: TEST_WALLET,
        key,
        endpoint: ENDPOINT,
        fingerprint: fp,
        leaseSeconds: 60,
      });
      expect(claim1.outcome).toBe("new_claim");

      // Immediate second claim with same fingerprint is locked
      const claim2 = await claimIdempotencyKey({
        walletAddress: TEST_WALLET,
        key,
        endpoint: ENDPOINT,
        fingerprint: fp,
      });
      expect(claim2.outcome).toBe("temporarily_locked");
      expect(claim2.retryAfterSeconds).toBeGreaterThan(0);
    });

    it("returns 'completed_replay' with cached status and body when mutation finished", async () => {
      const key = "completed-key-3";
      const fp = computeRequestFingerprint(TEST_WALLET, ENDPOINT, { amount: 100 });

      await claimIdempotencyKey({
        walletAddress: TEST_WALLET,
        key,
        endpoint: ENDPOINT,
        fingerprint: fp,
      });

      await completeIdempotencyClaim({
        walletAddress: TEST_WALLET,
        key,
        fingerprint: fp,
        responseStatus: 201,
        responseBody: { id: "expense-123", amount: 100 },
      });

      // Claim on completed record returns replay outcome
      const claim = await claimIdempotencyKey({
        walletAddress: TEST_WALLET,
        key,
        endpoint: ENDPOINT,
        fingerprint: fp,
      });

      expect(claim.outcome).toBe("completed_replay");
      expect(claim.responseStatus).toBe(201);
      expect(claim.responseBody).toEqual({ id: "expense-123", amount: 100 });
    });

    it("returns 'incompatible_key_conflict' when key is reused with mismatched payload", async () => {
      const key = "conflict-key-4";
      const fpOriginal = computeRequestFingerprint(TEST_WALLET, ENDPOINT, { amount: 100 });
      const fpTampered = computeRequestFingerprint(TEST_WALLET, ENDPOINT, { amount: 999 });

      await claimIdempotencyKey({
        walletAddress: TEST_WALLET,
        key,
        endpoint: ENDPOINT,
        fingerprint: fpOriginal,
      });

      const conflictClaim = await claimIdempotencyKey({
        walletAddress: TEST_WALLET,
        key,
        endpoint: ENDPOINT,
        fingerprint: fpTampered,
      });

      expect(conflictClaim.outcome).toBe("incompatible_key_conflict");
    });
  });

  // --------------------------------------------------------------------------
  // 2. Parallel Tests: Exactly One Execution & Race Prevention
  // --------------------------------------------------------------------------
  describe("Parallel Execution & Race Serialization", () => {
    it("demonstrates exactly one execution under simultaneous parallel retries", async () => {
      let executionCount = 0;
      const key = `parallel-test-${Date.now()}`;
      const payload = { tripId: "trip-paris", amount: "500.00" };

      const businessOperation = async () => {
        executionCount++;
        // Simulate real work duration
        await new Promise((r) => setTimeout(r, 20));
        return { data: { paymentId: "pay-abc-123", executionCount }, status: 201 };
      };

      // Launch 5 simultaneous requests with the same key and payload
      const parallelCalls = Array(5)
        .fill(null)
        .map(() =>
          withIdempotency({
            key,
            walletAddress: TEST_WALLET,
            endpoint: ENDPOINT,
            payload,
            execute: businessOperation,
          })
            .then((res) => ({ success: true, res }))
            .catch((err) => ({ success: false, err })),
        );

      const results = await Promise.all(parallelCalls);

      // Exactly ONE execution must occur
      expect(executionCount).toBe(1);

      // One call must have succeeded as a new claim
      const succeeded = results.filter((r) => r.success);
      expect(succeeded.length).toBeGreaterThanOrEqual(1);

      // In-flight parallel calls were serialized with IdempotencyLockedError
      const failed = results.filter((r): r is { success: false; err: any } => !r.success);
      const lockedCalls = failed.filter((r) => r.err instanceof IdempotencyLockedError);
      expect(lockedCalls.length + succeeded.length).toBe(5);

      // Subsequent sequential retry replayed the cached result
      const replayResult = await withIdempotency({
        key,
        walletAddress: TEST_WALLET,
        endpoint: ENDPOINT,
        payload,
        execute: businessOperation,
      });

      expect(executionCount).toBe(1); // Still exactly 1
      expect(replayResult.replayed).toBe(true);
      expect(replayResult.data.paymentId).toBe("pay-abc-123");
    });

    it("throws 409 IdempotencyConflictError for reuse with a different request payload", async () => {
      const key = `key-conflict-${Date.now()}`;
      const payloadA = { amount: 100, recipient: "Alice" };
      const payloadB = { amount: 200, recipient: "Bob" };

      // First request completes
      await withIdempotency({
        key,
        walletAddress: TEST_WALLET,
        endpoint: ENDPOINT,
        payload: payloadA,
        execute: async () => ({ data: { success: true }, status: 200 }),
      });

      // Second request reuses key with different payload
      await expect(
        withIdempotency({
          key,
          walletAddress: TEST_WALLET,
          endpoint: ENDPOINT,
          payload: payloadB,
          execute: async () => ({ data: { success: true }, status: 200 }),
        }),
      ).rejects.toThrow(IdempotencyConflictError);

      try {
        await withIdempotency({
          key,
          walletAddress: TEST_WALLET,
          endpoint: ENDPOINT,
          payload: payloadB,
          execute: async () => ({ data: { success: true }, status: 200 }),
        });
      } catch (err: any) {
        expect(err).toBeInstanceOf(IdempotencyConflictError);
        expect(err.code).toBe("IDEMPOTENCY_CONFLICT");
        expect(err.status).toBe(409);
      }
    });
  });

  // --------------------------------------------------------------------------
  // 3. Lease Expiration & Crashed Worker Recovery
  // --------------------------------------------------------------------------
  describe("Lease Expiration & Crashed Worker Safe Recovery", () => {
    it("safely recovers lease when a worker crashed and lease duration expired", () => {
      const key = "crashed-worker-key";
      const fp = computeRequestFingerprint(TEST_WALLET, ENDPOINT, { amount: 50 });
      const startTime = 1_000_000;
      const leaseSeconds = 10;

      // 1. Initial worker claims key with 10s lease
      const claim1 = atomicClaimInMemory(
        TEST_WALLET,
        key,
        ENDPOINT,
        fp,
        leaseSeconds,
        startTime,
      );
      expect(claim1.outcome).toBe("new_claim");

      // 2. While lease is active at +5s: locked
      const claim2 = atomicClaimInMemory(
        TEST_WALLET,
        key,
        ENDPOINT,
        fp,
        leaseSeconds,
        startTime + 5_000,
      );
      expect(claim2.outcome).toBe("temporarily_locked");

      // 3. Worker crashed and never called completion!
      // At +15s (after lease expired): new worker safely recovers claim
      const claim3 = atomicClaimInMemory(
        TEST_WALLET,
        key,
        ENDPOINT,
        fp,
        leaseSeconds,
        startTime + 15_000,
      );
      expect(claim3.outcome).toBe("new_claim");
      expect(claim3.recovered).toBe(true);
    });

    it("releases pending lock immediately on execution error so retries can claim", async () => {
      const key = "error-release-key";
      const payload = { amount: 75 };
      let attempt = 0;

      const failingOperation = async () => {
        attempt++;
        if (attempt === 1) {
          throw new Error("Downstream payment gateway error");
        }
        return { data: { success: true, attempt }, status: 200 };
      };

      // Attempt 1 fails
      await expect(
        withIdempotency({
          key,
          walletAddress: TEST_WALLET,
          endpoint: ENDPOINT,
          payload,
          execute: failingOperation,
        }),
      ).rejects.toThrow("Downstream payment gateway error");

      // Attempt 2 succeeds immediately because lock was released
      const res = await withIdempotency({
        key,
        walletAddress: TEST_WALLET,
        endpoint: ENDPOINT,
        payload,
        execute: failingOperation,
      });

      expect(res.data.success).toBe(true);
      expect(res.data.attempt).toBe(2);
      expect(res.replayed).toBe(false);
    });
  });

  // --------------------------------------------------------------------------
  // 4. Mocked Database RPC Claim Integration
  // --------------------------------------------------------------------------
  describe("Database RPC Execution Path", () => {
    it("delegates claim to client.rpc claim_idempotency_key when client is provided", async () => {
      const mockRpc = jest.fn().mockResolvedValue({
        data: {
          outcome: "new_claim",
          locked_until: new Date(Date.now() + 60_000).toISOString(),
        },
        error: null,
      });

      const mockClient = {
        rpc: mockRpc,
      } as any;

      const key = "db-rpc-key";
      const fp = computeRequestFingerprint(TEST_WALLET, ENDPOINT, { val: 1 });

      const claim = await claimIdempotencyKey({
        client: mockClient,
        walletAddress: TEST_WALLET,
        key,
        endpoint: ENDPOINT,
        fingerprint: fp,
      });

      expect(mockRpc).toHaveBeenCalledWith(
        "claim_idempotency_key",
        expect.objectContaining({
          p_wallet_address: TEST_WALLET,
          p_key: key,
          p_endpoint: ENDPOINT,
          p_request_fingerprint: fp,
        }),
      );
      expect(claim.outcome).toBe("new_claim");
    });
  });
});

describe("Concurrent write requests and lost responses", () => {
  const wallet = "GDQAXCC66ZI3RLPA72TTWGI2MN6K4LH3JEM6NKXKR7LPJ3R7OYIJF5LV";
  const otherWallet = "GBZXN7PIRZGNMHGA728RGRTDGBLRYSPI7IRNVAXQIUI46G2XST4KSDUP";
  const retryKey = "shared-retry-key";

  function request(path: string, token: string, body?: object, method = "POST", key = retryKey) {
    return new NextRequest(`http://localhost${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: body && JSON.stringify(body),
    });
  }

  async function expectConcurrentWrite(write: () => Promise<Response>, status: number) {
    const results = await Promise.all([write(), write()]);
    expect(results.filter((response) => response.status === status && !response.headers.has("Idempotent-Replayed"))).toHaveLength(1);
    for (const response of results.filter((result) => result.status !== status)) {
      expect(response.status).toBe(409);
      const body = await response.json();
      expect(body.code ?? body.error?.code).toBe("IDEMPOTENCY_IN_PROGRESS");
    }
    return results.find((response) => response.status === status && !response.headers.has("Idempotent-Replayed"))!;
  }

  beforeEach(() => {
    __resetIdempotencyForTests();
    __resetRateLimitsForTests();
    clearTokenStore();
    clearSandboxData();
    jest.spyOn(supabase, "isServerSupabaseConfigured").mockReturnValue(false);
    jest.spyOn(supabase, "createServiceRoleClient").mockReturnValue(null);
  });

  afterEach(() => jest.restoreAllMocks());

  it("replays an expense after losing the original response and isolates callers", async () => {
    const notify = jest.spyOn(webhooks, "enqueueWebhookEvent").mockResolvedValue(1);
    await insertTrip({
      id: "retry-trip", name: "Weekend", description: "", expenseIds: [],
      createdAt: new Date().toISOString(), settled: false, createdByWallet: wallet,
      members: [
        { id: "owner", name: "Owner", walletAddress: wallet, role: "owner" },
        { id: "organizer", name: "Organizer", walletAddress: otherWallet, role: "organizer" },
      ],
    });
    const credential = (walletAddress: string) =>
      generateScopedToken({ walletAddress, name: "Expenses", scopes: ["expenses:write"] }).token;
    const firstToken = credential(wallet);
    const secondToken = credential(otherWallet);
    const input = { trip_id: "retry-trip", title: " Dinner ", total_amount: "20", currency: "xlm" };
    const create = (token: string, body = input) => createExpense(request("/api/v1/expenses", token, body));

    // The server completed, but the client discards the original response.
    await expectConcurrentWrite(() => create(firstToken), 201);
    const afterFirst = await fetchExpensesForTrip(input.trip_id, wallet);
    expect(afterFirst.expenses).toHaveLength(1);
    const replay = await create(firstToken, { ...input, title: "Dinner", currency: "XLM" });
    expect(replay.status).toBe(201);
    expect(replay.headers.get("Idempotent-Replayed")).toBe("true");
    expect((await replay.json()).data.id).toBe(afterFirst.expenses[0].id);
    expect(notify).toHaveBeenCalledTimes(1);

    const conflict = await create(firstToken, { ...input, total_amount: "25" });
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error.code).toBe("IDEMPOTENCY_CONFLICT");

    const independent = await create(secondToken);
    expect(independent.status).toBe(201);
    expect(independent.headers.has("Idempotent-Replayed")).toBe(false);
    expect((await independent.json()).data.id).not.toBe(afterFirst.expenses[0].id);
    expect((await fetchExpensesForTrip(input.trip_id, wallet)).expenses).toHaveLength(2);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("creates and revokes one token per key and never replays its secret", async () => {
    const token = signWalletSession(wallet);
    const create = (name = "Trip integration", session = token) =>
      createToken(request("/api/v1/tokens", session, { name }));
    const original = await expectConcurrentWrite(() => create(), 201);
    const first = await original.json();
    expect(first.data.token).toMatch(/^stk_live_/);
    const replay = await create();
    expect(replay.headers.get("Idempotent-Replayed")).toBe("true");
    expect(await replay.json()).toEqual({ data: expect.objectContaining({ tokenId: first.data.tokenId }) });
    expect(await create().then((response) => response.text())).not.toContain(first.data.token);
    expect(listTokensForWallet(wallet)).toHaveLength(1);

    const conflict = await create("Different integration");
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error.code).toBe("IDEMPOTENCY_CONFLICT");
    expect((await create("Trip integration", signWalletSession(otherWallet))).status).toBe(201);
    expect(listTokensForWallet(otherWallet)).toHaveLength(1);

    const revoke = jest.spyOn(tokens, "revokeToken");
    const remove = () => deleteToken(
      request(`/api/v1/tokens/${first.data.tokenId}`, token, undefined, "DELETE", "token-revoke-key"),
      { params: Promise.resolve({ id: first.data.tokenId }) },
    );
    await expectConcurrentWrite(remove, 200);
    expect((await remove()).headers.get("Idempotent-Replayed")).toBe("true");
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(listTokensForWallet(wallet)[0].revokedAt).toEqual(expect.any(String));
  });

  it("uses a durable receipt to replay account deletion across workers", async () => {
    const ledger = new Map<string, Record<string, unknown>>();
    const rpc = jest.fn(async (operation: string, args: Record<string, unknown>) => {
      const key = `${args.p_wallet_address}:${args.p_key}`;
      const row = ledger.get(key);
      if (operation === "claim_idempotency_key") {
        if (row) return { data: row, error: null };
        ledger.set(key, { outcome: "temporarily_locked", retry_after_seconds: 1 });
        return { data: { outcome: "new_claim" }, error: null };
      }
      if (operation !== "complete_idempotency_key" || !row) throw new Error(operation);
      ledger.set(key, {
        outcome: "completed_replay",
        response_status: args.p_response_status,
        response_body: args.p_response_body,
        response_digest: args.p_response_digest,
      });
      return { data: null, error: null };
    });
    jest.mocked(supabase.isServerSupabaseConfigured).mockReturnValue(true);
    jest.mocked(supabase.createServiceRoleClient).mockReturnValue({ rpc } as unknown as ServerClient);

    const deletedAccounts = new Map<string, string>();
    const execute = jest.spyOn(deletion, "executeAccountDeletionStateMachine").mockImplementation(async (address) => {
      const requestId = crypto.randomUUID();
      deletedAccounts.set(address, requestId);
      return { success: true, state: "completed", requestId, deletedAt: "2026-12-01", notice: "Deleted." };
    });
    const remove = (address: string, method = "POST") =>
      deleteAccount(request("/api/account/delete", signWalletSession(address), undefined, method));

    await expectConcurrentWrite(() => remove(wallet), 200);
    expect(execute).toHaveBeenCalledTimes(1);
    __resetIdempotencyForTests();
    const replay = await remove(wallet, "DELETE");
    expect(replay.status).toBe(200);
    expect(replay.headers.get("Idempotent-Replayed")).toBe("true");
    expect(await replay.json()).toEqual(expect.objectContaining({ state: "completed", requestId: deletedAccounts.get(wallet) }));
    expect(execute).toHaveBeenCalledTimes(1);
    expect(deletedAccounts.size).toBe(1);

    expect((await remove(otherWallet)).status).toBe(200);
    expect(deletedAccounts.size).toBe(2);
    expect(ledger.size).toBe(2);
    expect([...ledger.keys()].join(" ")).not.toContain(wallet);
  });
});
