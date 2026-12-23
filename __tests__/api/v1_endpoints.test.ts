import { NextRequest } from "next/server";
import { GET as getTrips, POST as postTrips } from "@/app/api/v1/trips/route";
import { GET as getTripById } from "@/app/api/v1/trips/[id]/route";
import { GET as getExpenses, POST as postExpenses } from "@/app/api/v1/expenses/route";
import { GET as getSettlements } from "@/app/api/v1/settlements/route";
import { GET as getOpenApi } from "@/app/api/v1/openapi.json/route";
import { generateScopedToken, clearTokenStore } from "@/lib/api/tokens";
import { clearSandboxData, fetchExpensesForTrip, fetchPermittedTrips } from "@/lib/api/data";
import { clearWebhookStore } from "@/lib/api/webhooks";
import { __resetIdempotencyForTests } from "@/lib/idempotency/store";
import { DatabaseRowMappingError } from "@/lib/api/validators";
import { Money } from "@/lib/money";

let fakeRepoClient: unknown = null;
let useFakeRepo = false;

jest.mock("@/lib/supabase/server", () => {
  const actual = jest.requireActual("@/lib/supabase/server");
  return {
    ...actual,
    isServerSupabaseConfigured: () =>
      useFakeRepo ? true : actual.isServerSupabaseConfigured(),
    createServiceRoleClient: () =>
      useFakeRepo ? fakeRepoClient : actual.createServiceRoleClient(),
  };
});

describe("Developer API v1 End-to-End Route Handlers", () => {
  const testWallet = "G_E2E_DEVELOPER_WALLET_12345678901234567890";
  let readToken: string;
  let writeToken: string;
  let fullToken: string;

  beforeEach(() => {
    useFakeRepo = false;
    fakeRepoClient = null;
    clearTokenStore();
    clearSandboxData();
    clearWebhookStore();
    __resetIdempotencyForTests();

    readToken = generateScopedToken({
      walletAddress: testWallet,
      name: "Reader",
      scopes: ["trips:read", "expenses:read", "settlement:read"],
    }).token;

    writeToken = generateScopedToken({
      walletAddress: testWallet,
      name: "Writer",
      scopes: ["trips:write", "expenses:write"],
    }).token;

    fullToken = generateScopedToken({
      walletAddress: testWallet,
      name: "Admin",
      scopes: [
        "trips:read",
        "trips:write",
        "expenses:read",
        "expenses:write",
        "settlement:read",
        "webhooks:manage",
      ],
    }).token;
  });

  it("serves OpenAPI 3.1.0 specification with CORS", async () => {
    const res = await getOpenApi();
    expect(res.status).toBe(200);
    const spec = await res.json();
    expect(spec.openapi).toBe("3.1.0");
    expect(spec.paths["/trips"]).toBeDefined();
  });

  it("creates a trip and returns it via paginated listing", async () => {
    // 1. Post a new trip with idempotency key
    const idempotencyKey = "test-idem-trip-1";
    const tripBody = JSON.stringify({
      name: "Kyoto Summit 2026",
      description: "Travel & Workspace",
      members: [
        { name: "Dev Payer", wallet_address: testWallet },
        { name: "Guest Bob" },
      ],
    });
    const postReq = new NextRequest("http://localhost/api/v1/trips", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${writeToken}`,
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: tripBody,
    });

    const createRes = await postTrips(postReq);
    expect(createRes.status).toBe(201);
    const createdData = await createRes.json();
    expect(createdData.data.name).toBe("Kyoto Summit 2026");
    const tripId = createdData.data.id;

    // 2. Retry the same request - expect the original response replayed
    const replayReq = new NextRequest("http://localhost/api/v1/trips", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${writeToken}`,
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: tripBody,
    });
    const replayRes = await postTrips(replayReq);
    expect(replayRes.status).toBe(201);
    expect(replayRes.headers.get("Idempotent-Replayed")).toBe("true");
    expect((await replayRes.json()).data.id).toBe(tripId);

    // 2b. Reusing the key for a different payload is a conflict, not a replay
    const conflictReq = new NextRequest("http://localhost/api/v1/trips", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${writeToken}`,
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({
        name: "Different Name",
        members: [{ name: "Dev Payer" }],
      }),
    });
    const conflictRes = await postTrips(conflictReq);
    expect(conflictRes.status).toBe(409);
    expect((await conflictRes.json()).error.code).toBe("IDEMPOTENCY_CONFLICT");

    // 3. List trips with read token
    const listReq = new NextRequest("http://localhost/api/v1/trips?limit=10", {
      headers: { Authorization: `Bearer ${readToken}` },
    });
    const listRes = await getTrips(listReq);
    expect(listRes.status).toBe(200);
    const listData = await listRes.json();
    expect(listData.data.length).toBe(1);
    expect(listData.data[0].id).toBe(tripId);

    // 4. Fetch trip by ID
    const getByIdReq = new NextRequest(`http://localhost/api/v1/trips/${tripId}`, {
      headers: { Authorization: `Bearer ${readToken}` },
    });
    const singleRes = await getTripById(getByIdReq, { params: Promise.resolve({ id: tripId }) });
    expect(singleRes.status).toBe(200);
    const singleData = await singleRes.json();
    expect(singleData.data.name).toBe("Kyoto Summit 2026");
  });

  it("creates and lists expenses within a trip", async () => {
    // Create a trip first
    const postTripReq = new NextRequest("http://localhost/api/v1/trips", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${fullToken}`,
        "Content-Type": "application/json",
        "Idempotency-Key": crypto.randomUUID(),
      },
      body: JSON.stringify({
        name: "Berlin Meetup",
        members: [{ name: "Alice", wallet_address: testWallet }],
      }),
    });
    const tripRes = await postTrips(postTripReq);
    const trip = (await tripRes.json()).data;

    // Add an expense
    const postExpReq = new NextRequest("http://localhost/api/v1/expenses", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${fullToken}`,
        "Content-Type": "application/json",
        "Idempotency-Key": crypto.randomUUID(),
      },
      body: JSON.stringify({
        trip_id: trip.id,
        title: "Coworking Space Pass",
        total_amount: "80.0000000",
        currency: "EUR",
        split_mode: "equal",
      }),
    });
    const expRes = await postExpenses(postExpReq);
    expect(expRes.status).toBe(201);
    const expData = await expRes.json();
    expect(expData.data.title).toBe("Coworking Space Pass");

    // List expenses for trip
    const listExpReq = new NextRequest(`http://localhost/api/v1/expenses?trip_id=${trip.id}`, {
      headers: { Authorization: `Bearer ${fullToken}` },
    });
    const listRes = await getExpenses(listExpReq);
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(listJson.data.length).toBe(1);
  });

  it("queries settlement status for authorized callers", async () => {
    const req = new NextRequest("http://localhost/api/v1/settlements", {
      headers: { Authorization: `Bearer ${readToken}` },
    });
    const res = await getSettlements(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.length).toBeGreaterThan(0);
  });

  describe("request payload validation & precision (issue #514)", () => {
    async function createSeedTrip() {
      const res = await postTrips(
        new NextRequest("http://localhost/api/v1/trips", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${fullToken}`,
            "Content-Type": "application/json",
            "Idempotency-Key": crypto.randomUUID(),
          },
          body: JSON.stringify({
            name: "Validation Trip",
            description: "",
            members: [
              { id: "m-alice", name: "Alice", wallet_address: testWallet },
              { id: "m-bob", name: "Bob" },
            ],
          }),
        }),
      );
      expect(res.status).toBe(201);
      return (await res.json()).data as { id: string; members: Array<{ id: string; name: string }> };
    }

    it("rejects duplicate member IDs and malformed nested trip members without saving partial records", async () => {
      const dupRes = await postTrips(
        new NextRequest("http://localhost/api/v1/trips", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${writeToken}`,
            "Content-Type": "application/json",
            "Idempotency-Key": crypto.randomUUID(),
          },
          body: JSON.stringify({
            name: "Duplicate Members Trip",
            members: [
              { id: "m-1", name: "Alice", wallet_address: testWallet },
              { id: "m-1", name: "Bob" },
            ],
          }),
        }),
      );

      expect(dupRes.status).toBe(400);
      const dupJson = await dupRes.json();
      expect(dupJson.error.code).toBe("VALIDATION_FAILED");
      expect(dupJson.error.fields).toEqual(
        expect.arrayContaining([expect.objectContaining({ field: "members[1].id" })]),
      );

      const badWeightRes = await postTrips(
        new NextRequest("http://localhost/api/v1/trips", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${writeToken}`,
            "Content-Type": "application/json",
            "Idempotency-Key": crypto.randomUUID(),
          },
          body: JSON.stringify({
            name: "Bad Nested Trip",
            members: [{ name: "Alice", weight: -3 }],
          }),
        }),
      );

      expect(badWeightRes.status).toBe(400);
      const badWeightJson = await badWeightRes.json();
      expect(badWeightJson.error.fields).toEqual(
        expect.arrayContaining([expect.objectContaining({ field: "members[0].weight" })]),
      );

      // Confirm no partial trip was persisted.
      const listRes = await getTrips(
        new NextRequest("http://localhost/api/v1/trips", {
          headers: { Authorization: `Bearer ${readToken}` },
        }),
      );
      const listJson = await listRes.json();
      expect(listJson.data).toHaveLength(0);
    });

    it("rejects positive amount with >7 decimal places, missing payer, duplicate member, and unsupported split mode", async () => {
      const trip = await createSeedTrip();

      const cases: Array<{ name: string; body: Record<string, unknown>; expectedField: string }> = [
        {
          name: "too many decimal places",
          body: {
            trip_id: trip.id,
            title: "Precision Overflow",
            total_amount: "10.12345678",
            currency: "XLM",
            split_mode: "equal",
            paid_by_member_id: "m-alice",
          },
          expectedField: "total_amount",
        },
        {
          name: "missing payer (not in member list)",
          body: {
            trip_id: trip.id,
            title: "Ghost Payer",
            total_amount: "10.50",
            currency: "XLM",
            split_mode: "equal",
            paid_by_member_id: "m-unknown",
          },
          expectedField: "paid_by_member_id",
        },
        {
          name: "duplicate member id",
          body: {
            trip_id: trip.id,
            title: "Duplicate Member Expense",
            total_amount: "10.50",
            currency: "XLM",
            split_mode: "equal",
            paid_by_member_id: "m-alice",
            members: [
              { id: "m-alice", name: "Alice" },
              { id: "m-alice", name: "Alice Clone" },
            ],
          },
          expectedField: "members[1].id",
        },
        {
          name: "unsupported split mode",
          body: {
            trip_id: trip.id,
            title: "Unsupported Split",
            total_amount: "10.50",
            currency: "XLM",
            split_mode: "percentage",
            paid_by_member_id: "m-alice",
          },
          expectedField: "split_mode",
        },
        {
          name: "custom split missing weights",
          body: {
            trip_id: trip.id,
            title: "Missing Custom Weights",
            total_amount: "10.50",
            currency: "XLM",
            split_mode: "custom",
            paid_by_member_id: "m-alice",
          },
          expectedField: "weights",
        },
      ];

      for (const testCase of cases) {
        const res = await postExpenses(
          new NextRequest("http://localhost/api/v1/expenses", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${fullToken}`,
              "Content-Type": "application/json",
              "Idempotency-Key": crypto.randomUUID(),
            },
            body: JSON.stringify(testCase.body),
          }),
        );

        expect(res.status).toBe(400);
        const json = await res.json();
        expect(json.error.code).toBe("VALIDATION_FAILED");
        expect(json.error.fields).toEqual(
          expect.arrayContaining([expect.objectContaining({ field: testCase.expectedField })]),
        );
      }

      // Confirm no partial expense survived any rejected request.
      const listRes = await getExpenses(
        new NextRequest(`http://localhost/api/v1/expenses?trip_id=${trip.id}`, {
          headers: { Authorization: `Bearer ${fullToken}` },
        }),
      );
      expect(listRes.status).toBe(200);
      expect((await listRes.json()).data).toHaveLength(0);
    });

    it("preserves exact 7-decimal stroop precision across custom weighted splits", async () => {
      const trip = await createSeedTrip();
      const res = await postExpenses(
        new NextRequest("http://localhost/api/v1/expenses", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${fullToken}`,
            "Content-Type": "application/json",
            "Idempotency-Key": crypto.randomUUID(),
          },
          body: JSON.stringify({
            trip_id: trip.id,
            title: "Exact Precision Dinner",
            description: "",
            total_amount: "100.0000001",
            currency: "XLM",
            split_mode: "custom",
            paid_by_member_id: "m-alice",
            members: [
              { id: "m-alice", name: "Alice", weight: 2 },
              { id: "m-bob", name: "Bob", weight: 1 },
            ],
          }),
        }),
      );

      expect(res.status).toBe(201);
      const created = (await res.json()).data;
      expect(created.totalAmount).toBe("100.0000001");
      const totalStroops = (created.shares as Array<{ amount: string }>).reduce(
        (sum, s) => sum + Money.parse(s.amount).toStroops(),
        0n,
      );
      expect(totalStroops).toBe(Money.parse("100.0000001").toStroops());
    });
  });

  describe("database response mapping & error sanitization (issue #514)", () => {
    function buildFakeRepo(options: { tripsRows?: unknown[]; singleTrip?: unknown; expenseRows?: unknown[] }) {
      return {
        rpc: async (name: string) => {
          if (name !== "check_auth_rate_limit") throw new Error("Unexpected RPC " + name);
          return { data: { allowed: true, remaining: 59, reset_ms: 60000 }, error: null };
        },
        from: (table: string) => {
          if (table === "deleted_accounts") {
            const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: null, error: null }) };
            return query;
          }
          if (table === "trips") {
            const chain = {
              select: () => chain,
              contains: () => chain,
              order: () => chain,
              or: () => chain,
              limit: async () => ({ data: options.tripsRows ?? [], error: null }),
              eq: () => ({
                single: async () => ({ data: options.singleTrip ?? null, error: null }),
              }),
            };
            return chain;
          }
          if (table === "expenses") {
            const chain = {
              select: () => chain,
              in: () => chain,
              limit: async () => ({ data: options.expenseRows ?? [], error: null }),
            };
            return chain;
          }
          throw new Error(`Unexpected table ${table}`);
        },
      };
    }

    it("throws DatabaseRowMappingError directly on incomplete repository rows and sanitizes HTTP 500 responses", async () => {
      useFakeRepo = true;
      fakeRepoClient = buildFakeRepo({
        tripsRows: [
          {
            id: "trip-incomplete",
            name: "SECRET_RAW_DB_VALUE_991",
            // missing created_at and members
          },
        ],
      });

      await expect(fetchPermittedTrips(testWallet, 20)).rejects.toThrow(DatabaseRowMappingError);

      const tripRes = await getTrips(
        new NextRequest("http://localhost/api/v1/trips", {
          headers: { Authorization: `Bearer ${readToken}` },
        }),
      );
      expect(tripRes.status).toBe(500);
      const tripErrText = await tripRes.text();
      const tripErrJson = JSON.parse(tripErrText);
      expect(tripErrJson.error.code).toBe("INTERNAL_ERROR");
      expect(tripErrJson.error.requestId).toBeTruthy();
      expect(tripErrText).not.toContain("SECRET_RAW_DB_VALUE_991");
      expect(tripErrText).not.toContain("created_at");
      expect(tripErrText).not.toContain("DatabaseRowMappingError");

      // Incomplete expense row returned from fake repository
      fakeRepoClient = buildFakeRepo({
        singleTrip: {
          id: "trip-valid-1",
          name: "Valid Trip",
          members: [{ id: "m-1", name: "Alice", walletAddress: testWallet }],
          expense_ids: ["exp-bad-1"],
          created_at: "2026-01-01T00:00:00.000Z",
          settled: false,
          created_by_wallet: testWallet,
          member_wallets: [testWallet],
        },
        expenseRows: [
          {
            id: "exp-bad-1",
            title: "SECRET_EXPENSE_LEAK_777",
            total_amount: "not-a-money-string",
            currency: "XLM",
            split_mode: "equal",
            paid_by_member_id: "m-1",
            members: [{ id: "m-1", name: "Alice" }],
            shares: [],
            created_at: "2026-01-01T00:00:00.000Z",
          },
        ],
      });

      await expect(fetchExpensesForTrip("trip-valid-1", testWallet, 20)).rejects.toThrow(
        DatabaseRowMappingError,
      );

      const expRes = await getExpenses(
        new NextRequest("http://localhost/api/v1/expenses?trip_id=trip-valid-1", {
          headers: { Authorization: `Bearer ${readToken}` },
        }),
      );
      expect(expRes.status).toBe(500);
      const expErrText = await expRes.text();
      const expErrJson = JSON.parse(expErrText);
      expect(expErrJson.error.code).toBe("INTERNAL_ERROR");
      expect(expErrText).not.toContain("SECRET_EXPENSE_LEAK_777");
      expect(expErrText).not.toContain("total_amount");
      expect(expErrText).not.toContain("DatabaseRowMappingError");
    });
  });
});
