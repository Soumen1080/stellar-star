import { NextRequest } from "next/server";
import {
  authenticateApiRequest,
  getIdempotentResponse,
  storeIdempotentResponse,
  recordAuditLog,
  getAuditLogsForWallet,
  clearAuditLogs,
} from "@/lib/api/middleware";
import { generateScopedToken, clearTokenStore } from "@/lib/api/tokens";
import { POST as createTrip } from "@/app/api/v1/trips/route";
import { insertTrip } from "@/lib/api/data";
import { runIdempotentMutation } from "@/lib/idempotency/route";

jest.mock("@/lib/api/data", () => ({
  insertTrip: jest.fn(async (trip) => trip),
}));
jest.mock("@/lib/api/webhooks", () => ({
  enqueueWebhookEvent: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("@/lib/idempotency/route", () => {
  const route = jest.requireActual<typeof import("@/lib/idempotency/route")>(
    "@/lib/idempotency/route",
  );
  return { ...route, runIdempotentMutation: jest.fn(route.runIdempotentMutation) };
});

describe("Developer API Middleware (Auth, Scopes, Idempotency, Audit Logs)", () => {
  const testWallet = "G_MIDDLEWARE_TEST_WALLET_12345678901234567890";

  beforeEach(() => {
    jest.clearAllMocks();
    clearTokenStore();
    clearAuditLogs();
  });

  it("enforces authentication and rejects requests without Bearer token", async () => {
    const req = new NextRequest("http://localhost/api/v1/trips");
    const result = await authenticateApiRequest(req);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.response.status).toBe(401);
    }
  });

  it("enforces scope check and returns 403 on insufficient scopes", async () => {
    const { token } = generateScopedToken({
      walletAddress: testWallet,
      name: "Read-Only Token",
      scopes: ["trips:read"],
    });

    const req = new NextRequest("http://localhost/api/v1/trips", {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    const result = await authenticateApiRequest(req, {
      requiredScopes: ["trips:write"],
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.response.status).toBe(403);
    }
  });

  it("permits requests with valid scopes", async () => {
    const { token } = generateScopedToken({
      walletAddress: testWallet,
      name: "Read-Write Token",
      scopes: ["trips:read", "trips:write"],
    });

    const req = new NextRequest("http://localhost/api/v1/trips", {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    const result = await authenticateApiRequest(req, {
      requiredScopes: ["trips:read"],
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.context.tokenPayload.walletAddress).toBe(testWallet);
    }
  });

  it.each([
    { label: "missing header", key: undefined, code: "IDEMPOTENCY_KEY_REQUIRED" },
    { label: "seven characters", key: "Abc-123", code: "IDEMPOTENCY_KEY_INVALID" },
    { label: "internal space", key: "Abc 1234", code: "IDEMPOTENCY_KEY_INVALID" },
    { label: "256 characters", key: "A".repeat(256), code: "IDEMPOTENCY_KEY_INVALID" },
    { label: "eight characters", key: "AbC!1234", code: undefined },
    { label: "255 characters", key: `AbC!${"z".repeat(251)}`, code: undefined },
  ])("validates the retry key on trip creation ($label)", async ({ key, code }) => {
    const { token } = generateScopedToken({
      walletAddress: testWallet,
      name: "Idempotent Writer",
      scopes: ["trips:write"],
    });
    const headers = new Headers({
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    });
    if (key !== undefined) headers.set("Idempotency-Key", key);
    const req = new NextRequest("http://localhost/api/v1/trips", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Tokyo", members: [{ name: "Traveler" }] }),
    });

    const response = await createTrip(req);
    const body = await response.json();

    if (code) {
      expect(response.status).toBe(400);
      expect(body).toEqual({ error: { code, message: expect.any(String), status: 400 } });
      expect(runIdempotentMutation).not.toHaveBeenCalled();
      expect(insertTrip).not.toHaveBeenCalled();
      return;
    }

    expect(response.status).toBe(201);
    expect(runIdempotentMutation).toHaveBeenCalledTimes(1);
    expect(runIdempotentMutation).toHaveBeenCalledWith(expect.objectContaining({ key }));
    expect(insertTrip).toHaveBeenCalledTimes(1);
    expect(body.data).toEqual(expect.objectContaining({ name: "Tokyo", createdByWallet: testWallet }));
  });

  it("caches and replays idempotent responses", () => {
    const idempotencyKey = "test-uuid-idempotency-key-12345";
    const initialBody = { data: { id: "trip-99", name: "Tokyo" } };

    expect(getIdempotentResponse(testWallet, idempotencyKey)).toBeNull();

    storeIdempotentResponse(testWallet, idempotencyKey, 201, initialBody);

    const replayed = getIdempotentResponse(testWallet, idempotencyKey);
    expect(replayed).not.toBeNull();
    expect(replayed?.status).toBe(201);
    expect(replayed?.headers.get("Idempotent-Replayed")).toBe("true");
  });

  it("records and queries audit logs without exposing secret credentials", () => {
    recordAuditLog({
      timestamp: new Date().toISOString(),
      tokenId: "tok-1",
      walletAddress: testWallet,
      method: "POST",
      path: "/api/v1/trips",
      statusCode: 201,
      latencyMs: 42,
      ip: "127.0.0.1",
      userAgent: "jest-agent",
      idempotencyKey: "idem-1",
    });

    const logs = getAuditLogsForWallet(testWallet);
    expect(logs.length).toBe(1);
    expect(logs[0].path).toBe("/api/v1/trips");
    expect(logs[0].statusCode).toBe(201);
    expect(logs[0].latencyMs).toBe(42);
  });
});
