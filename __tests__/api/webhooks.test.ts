import { NextRequest } from "next/server";
import { GET as listWebhooksRoute, POST as createWebhookRoute } from "@/app/api/v1/webhooks/route";
import { POST as testWebhookRoute } from "@/app/api/v1/webhooks/test/route";
import { DELETE as deleteWebhookRoute } from "@/app/api/v1/webhooks/[id]/route";
import { generateScopedToken, clearTokenStore } from "@/lib/api/tokens";
import { clearAuditLogs, getAuditLogsForWallet } from "@/lib/api/middleware";
import { __resetIdempotencyForTests } from "@/lib/idempotency/store";
import {
  registerWebhookEndpoint,
  listWebhooksForWallet,
  signWebhookPayload,
  verifyWebhookSignature,
  sendTestWebhookPing,
  clearWebhookStore,
} from "@/lib/api/webhooks";

describe("Developer Webhooks Framework", () => {
  const testWallet = "G_WEBHOOK_DEVELOPER_123456789012345678901234567890";
  const validUrl = "https://accounting.example.com/api/stellar-webhook";

  beforeEach(() => {
    clearWebhookStore();
  });

  it("registers a webhook endpoint with generated HMAC secret", () => {
    const webhook = registerWebhookEndpoint({
      walletAddress: testWallet,
      url: validUrl,
      events: ["trip.created", "expense.created"],
      description: "ERP Connector",
    });

    expect(webhook.id).toBeTruthy();
    expect(webhook.secret).toMatch(/^whsec_/);
    expect(webhook.events).toEqual(["trip.created", "expense.created"]);
    expect(webhook.walletAddress).toBe(testWallet);

    const list = listWebhooksForWallet(testWallet);
    expect(list.length).toBe(1);
    expect(list[0].id).toBe(webhook.id);
  });

  it("rejects non-HTTPS webhook URLs in production mode", () => {
    expect(() =>
      registerWebhookEndpoint({
        walletAddress: testWallet,
        url: "http://insecure-server.com/hook",
        events: ["trip.created"],
      })
    ).toThrow(/must use https/i);
  });

  it("signs and verifies webhook payload with timestamp and HMAC-SHA256", () => {
    const secret = "whsec_supersecretkey123456789";
    const payload = JSON.stringify({ event: "trip.created", trip_id: "trip-1" });
    const signatureHeader = signWebhookPayload(payload, secret);

    expect(signatureHeader).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);

    const verified = verifyWebhookSignature(payload, signatureHeader, secret);
    expect(verified.valid).toBe(true);
  });

  it("rejects payloads that exceed the replay protection tolerance window", () => {
    const secret = "whsec_supersecretkey123456789";
    const payload = JSON.stringify({ event: "trip.created" });
    // Signed 10 minutes ago
    const pastTimestamp = Math.floor(Date.now() / 1000) - 600;
    const staleSignature = signWebhookPayload(payload, secret, pastTimestamp);

    const verified = verifyWebhookSignature(payload, staleSignature, secret, 300);
    expect(verified.valid).toBe(false);
    expect(verified.error).toMatch(/tolerance window/i);
  });

  it("executes a test webhook ping and logs delivery telemetry", async () => {
    const webhook = registerWebhookEndpoint({
      walletAddress: testWallet,
      url: "https://httpbin.org/post",
      events: ["ping"],
    });

    // Mock global fetch for the test ping
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
    } as any);

    const log = await sendTestWebhookPing(webhook.id, testWallet);
    expect(log).toBeDefined();
    expect(log.event).toBe("ping");
    expect(log.statusCode).toBe(200);
    expect(log.success).toBe(true);
    expect(log.signature).toMatch(/^t=\d+,v1=/);
  });
});

interface CapturedDelivery {
  url: string;
  eventHeader: string | null;
  deliveryHeader: string | null;
  signatureHeader: string | null;
  rawBody: string;
  parsedBody: {
    id: string;
    event: string;
    timestamp: string;
    data: Record<string, unknown>;
  };
}

describe("Webhook Route Handlers Integration — Create, Test Delivery & Deletion (Issue #499)", () => {
  const ownerWallet = "G_WEBHOOK_OWNER_123456789012345678901234567890123456";
  const otherWallet = "G_WEBHOOK_OTHER_123456789012345678901234567890123456";
  const receiverUrl = "https://receiver.example.test/webhooks";
  const originalFetch = global.fetch;

  let ownerToken: string;
  let otherToken: string;
  let receiverMode: "ok" | "temp_error" | "network_error";
  let capturedDeliveries: CapturedDelivery[];

  beforeEach(() => {
    clearTokenStore();
    clearWebhookStore();
    clearAuditLogs();
    __resetIdempotencyForTests();

    ownerToken = generateScopedToken({
      walletAddress: ownerWallet,
      name: "Webhook Integrator",
      scopes: ["webhooks:manage"],
    }).token;

    otherToken = generateScopedToken({
      walletAddress: otherWallet,
      name: "Other Integrator",
      scopes: ["webhooks:manage"],
    }).token;

    receiverMode = "ok";
    capturedDeliveries = [];

    // Controlled delivery target with predictable responses and zero external network access
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = new Headers(init?.headers);
      const rawBody = typeof init?.body === "string" ? init.body : "";

      if (receiverMode === "network_error") {
        throw new Error("ECONNREFUSED controlled receiver offline");
      }

      capturedDeliveries.push({
        url,
        eventHeader: headers.get("stellar-event"),
        deliveryHeader: headers.get("stellar-delivery"),
        signatureHeader: headers.get("stellar-signature"),
        rawBody,
        parsedBody: JSON.parse(rawBody),
      });

      if (receiverMode === "temp_error") {
        return new Response(JSON.stringify({ error: "temporary upstream overload" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        });
      }

      return new Response(JSON.stringify({ received: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("rejects invalid webhook registration, test, and deletion inputs without side effects", async () => {
    // 1. Invalid URL (non-HTTPS & private IP)
    for (const badUrl of ["http://insecure.example.com/hook", "https://127.0.0.1/hook", ""]) {
      const req = new NextRequest("http://localhost/api/v1/webhooks", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ownerToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": `bad-url-${badUrl || "empty"}`,
        },
        body: JSON.stringify({ url: badUrl, events: ["ping"] }),
      });
      const res = await createWebhookRoute(req);
      expect(res.status).toBe(400);
    }

    // 2. Empty or invalid events array
    const badEventsReq = new NextRequest("http://localhost/api/v1/webhooks", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        "Content-Type": "application/json",
        "Idempotency-Key": "bad-events-key",
      },
      body: JSON.stringify({ url: receiverUrl, events: [] }),
    });
    expect((await createWebhookRoute(badEventsReq)).status).toBe(400);

    // 3. Test delivery missing webhook_id -> 400
    const missingIdTestReq = new NextRequest("http://localhost/api/v1/webhooks/test", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        "Content-Type": "application/json",
        "Idempotency-Key": "test-missing-id",
      },
      body: JSON.stringify({}),
    });
    const missingIdTestRes = await testWebhookRoute(missingIdTestReq);
    expect(missingIdTestRes.status).toBe(400);
    expect((await missingIdTestRes.json()).error.code).toBe("MISSING_PARAMETER");

    // 4. Test delivery against unknown webhook_id -> 404 (distinct from receiver error)
    const unknownTestReq = new NextRequest("http://localhost/api/v1/webhooks/test", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        "Content-Type": "application/json",
        "Idempotency-Key": "test-unknown-id",
      },
      body: JSON.stringify({ webhook_id: "nonexistent-webhook-id" }),
    });
    const unknownTestRes = await testWebhookRoute(unknownTestReq);
    expect(unknownTestRes.status).toBe(404);
    expect((await unknownTestRes.json()).error.code).toBe("NOT_FOUND");

    // 5. Deleting a non-existent webhook -> 404 and zero mutation audit logs
    const unknownDeleteReq = new NextRequest("http://localhost/api/v1/webhooks/nonexistent-id", {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        "Idempotency-Key": "delete-unknown-id",
      },
    });
    const unknownDeleteRes = await deleteWebhookRoute(unknownDeleteReq, {
      params: Promise.resolve({ id: "nonexistent-id" }),
    });
    expect(unknownDeleteRes.status).toBe(404);
    expect(getAuditLogsForWallet(ownerWallet)).toHaveLength(0);
    expect(capturedDeliveries).toHaveLength(0);
  });

  it("exercises create, signed test delivery, temporary failure recovery, deletion, and idempotent delete replay together", async () => {
    // ── Step 1: Register destination ──
    const createReq = new NextRequest("http://localhost/api/v1/webhooks", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        "Content-Type": "application/json",
        "Idempotency-Key": "create-wh-1",
      },
      body: JSON.stringify({
        url: receiverUrl,
        events: ["trip.created", "ping"],
        description: "Controlled synthetic receiver",
      }),
    });
    const createRes = await createWebhookRoute(createReq);
    expect(createRes.status).toBe(201);
    const createdJson = await createRes.json();
    const webhookId = createdJson.data.id as string;
    const signingSecret = createdJson.data.secret as string;
    expect(webhookId).toBeTruthy();
    expect(signingSecret).toMatch(/^whsec_/);

    // Listing must include the registration and omit the signing secret
    const listRes1 = await listWebhooksRoute(
      new NextRequest("http://localhost/api/v1/webhooks", {
        headers: { Authorization: `Bearer ${ownerToken}` },
      }),
    );
    expect(listRes1.status).toBe(200);
    const listJson1 = await listRes1.json();
    expect(listJson1.data).toHaveLength(1);
    expect(listJson1.data[0].id).toBe(webhookId);
    expect(listJson1.data[0].secret).toBeUndefined();

    // Another wallet cannot test or delete this registration
    const crossOwnerTestRes = await testWebhookRoute(
      new NextRequest("http://localhost/api/v1/webhooks/test", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${otherToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "cross-owner-test-1",
        },
        body: JSON.stringify({ webhook_id: webhookId }),
      }),
    );
    expect(crossOwnerTestRes.status).toBe(404);

    // ── Step 2: Send sample synthetic event (200 OK) ──
    receiverMode = "ok";
    const pingOkRes = await testWebhookRoute(
      new NextRequest("http://localhost/api/v1/webhooks/test", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ownerToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "test-ping-ok-1",
        },
        body: JSON.stringify({ webhook_id: webhookId }),
      }),
    );
    expect(pingOkRes.status).toBe(200);
    const pingOkRaw = await pingOkRes.text();
    expect(pingOkRaw).not.toContain(signingSecret);
    expect(pingOkRaw).not.toMatch(/whsec_/);
    const pingOkJson = JSON.parse(pingOkRaw);
    expect(pingOkJson.data.success).toBe(true);
    expect(pingOkJson.data.status).toBe("delivered");
    expect(pingOkJson.data.outcome).toBe("delivered");
    expect(pingOkJson.data.statusCode).toBe(200);
    expect(pingOkJson.data.secret).toBeUndefined();

    // Controlled receiver captured the synthetic signed event
    expect(capturedDeliveries).toHaveLength(1);
    const firstCaptured = capturedDeliveries[0];
    expect(firstCaptured.url).toBe(receiverUrl);
    expect(firstCaptured.eventHeader).toBe("ping");
    expect(firstCaptured.parsedBody.data.synthetic).toBe(true);
    expect(firstCaptured.parsedBody.data.webhookId).toBe(webhookId);
    expect(
      verifyWebhookSignature(firstCaptured.rawBody, firstCaptured.signatureHeader ?? "", signingSecret).valid,
    ).toBe(true);

    // ── Step 3: Repeat delivery against a receiver returning a temporary error (503) ──
    receiverMode = "temp_error";
    const pingFailRes = await testWebhookRoute(
      new NextRequest("http://localhost/api/v1/webhooks/test", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ownerToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "test-ping-temp-err-2",
        },
        body: JSON.stringify({ webhook_id: webhookId }),
      }),
    );
    expect(pingFailRes.status).toBe(200);
    const pingFailRaw = await pingFailRes.text();
    expect(pingFailRaw).not.toContain(signingSecret);
    expect(pingFailRaw).not.toMatch(/whsec_/);
    const pingFailJson = JSON.parse(pingFailRaw);
    expect(pingFailJson.data.success).toBe(false);
    expect(pingFailJson.data.status).toBe("failed");
    expect(pingFailJson.data.outcome).toBe("receiver_error");
    expect(pingFailJson.data.retryable).toBe(true);
    expect(pingFailJson.data.statusCode).toBe(503);
    expect(pingFailJson.data.message).toMatch(/503/);
    expect(pingFailJson.data.message).toMatch(/remains active/i);
    expect(capturedDeliveries).toHaveLength(2);

    // Also cover unreachable network failure -> registration stays active and secret stays unexposed
    receiverMode = "network_error";
    const pingUnreachableRes = await testWebhookRoute(
      new NextRequest("http://localhost/api/v1/webhooks/test", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ownerToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "test-ping-unreachable-3",
        },
        body: JSON.stringify({ webhook_id: webhookId }),
      }),
    );
    expect(pingUnreachableRes.status).toBe(200);
    const pingUnreachableRaw = await pingUnreachableRes.text();
    expect(pingUnreachableRaw).not.toContain(signingSecret);
    const pingUnreachableJson = JSON.parse(pingUnreachableRaw);
    expect(pingUnreachableJson.data.success).toBe(false);
    expect(pingUnreachableJson.data.outcome).toBe("receiver_unreachable");
    expect(pingUnreachableJson.data.retryable).toBe(true);

    // Registration remains active in owner's list and accepts another successful attempt
    const listRes2 = await listWebhooksRoute(
      new NextRequest("http://localhost/api/v1/webhooks", {
        headers: { Authorization: `Bearer ${ownerToken}` },
      }),
    );
    const listJson2 = await listRes2.json();
    expect(listJson2.data).toHaveLength(1);
    expect(listJson2.data[0].active).toBe(true);

    receiverMode = "ok";
    const retryAfterRecoveryRes = await testWebhookRoute(
      new NextRequest("http://localhost/api/v1/webhooks/test", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ownerToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "test-ping-recovered-4",
        },
        body: JSON.stringify({ webhook_id: webhookId }),
      }),
    );
    expect((await retryAfterRecoveryRes.json()).data.success).toBe(true);
    expect(capturedDeliveries).toHaveLength(3);

    // ── Step 4: Delete the registration ──
    const deleteIdemKey = "delete-wh-retry-key-1";
    const deleteRes = await deleteWebhookRoute(
      new NextRequest(`http://localhost/api/v1/webhooks/${webhookId}`, {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${ownerToken}`,
          "Idempotency-Key": deleteIdemKey,
        },
      }),
      { params: Promise.resolve({ id: webhookId }) },
    );
    expect(deleteRes.status).toBe(200);
    const deleteRaw = await deleteRes.text();
    expect(deleteRaw).not.toContain(signingSecret);
    expect(deleteRaw).not.toMatch(/whsec_/);
    expect(JSON.parse(deleteRaw)).toEqual({
      success: true,
      message: "Webhook successfully deleted.",
    });

    // Verify exactly one DELETE mutation audit entry recorded
    const deleteAuditsAfterFirst = getAuditLogsForWallet(ownerWallet).filter(
      (entry) => entry.method === "DELETE" && entry.path === `/api/v1/webhooks/${webhookId}`,
    );
    expect(deleteAuditsAfterFirst).toHaveLength(1);
    expect(deleteAuditsAfterFirst[0].statusCode).toBe(200);
    expect(deleteAuditsAfterFirst[0].idempotencyKey).toBe(deleteIdemKey);

    // Verify webhook disappears from owner's list
    const listAfterDeleteRes = await listWebhooksRoute(
      new NextRequest("http://localhost/api/v1/webhooks", {
        headers: { Authorization: `Bearer ${ownerToken}` },
      }),
    );
    expect((await listAfterDeleteRes.json()).data).toEqual([]);

    // Verify deleted webhook cannot receive further test events
    const deliveriesCountBeforeDeletedPing = capturedDeliveries.length;
    const pingDeletedRes = await testWebhookRoute(
      new NextRequest("http://localhost/api/v1/webhooks/test", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ownerToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "test-after-delete-5",
        },
        body: JSON.stringify({ webhook_id: webhookId }),
      }),
    );
    expect(pingDeletedRes.status).toBe(404);
    expect(capturedDeliveries).toHaveLength(deliveriesCountBeforeDeletedPing);

    // ── Step 5: Repeat deletion using the original retry key ──
    const replayDeleteRes = await deleteWebhookRoute(
      new NextRequest(`http://localhost/api/v1/webhooks/${webhookId}`, {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${ownerToken}`,
          "Idempotency-Key": deleteIdemKey,
        },
      }),
      { params: Promise.resolve({ id: webhookId }) },
    );
    expect(replayDeleteRes.status).toBe(200);
    expect(replayDeleteRes.headers.get("Idempotent-Replayed")).toBe("true");
    const replayDeleteRaw = await replayDeleteRes.text();
    expect(replayDeleteRaw).not.toContain(signingSecret);
    expect(replayDeleteRaw).not.toMatch(/whsec_/);
    expect(JSON.parse(replayDeleteRaw)).toEqual({
      success: true,
      message: "Webhook successfully deleted.",
    });

    // Inspect stored audit & webhook records for duplicate effects or sensitive fields
    const deleteAuditsAfterReplay = getAuditLogsForWallet(ownerWallet).filter(
      (entry) => entry.method === "DELETE" && entry.path === `/api/v1/webhooks/${webhookId}`,
    );
    expect(deleteAuditsAfterReplay).toHaveLength(1);
    expect(JSON.stringify(getAuditLogsForWallet(ownerWallet))).not.toContain(signingSecret);
    expect(listWebhooksForWallet(ownerWallet)).toHaveLength(0);
  });
});
