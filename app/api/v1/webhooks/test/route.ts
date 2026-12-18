import { NextRequest, NextResponse } from "next/server";
import { apiIdempotencyClient, authenticateApiRequest, recordAuditLog } from "@/lib/api/middleware";
import { parseJsonBody } from "@/lib/api/bodyLimits";
import { toPublicErrorResponse } from "@/lib/api/errors";
import { enqueueDurableWebhookPing, WebhookNotFoundError } from "@/lib/api/webhooks";
import { runIdempotentMutation } from "@/lib/idempotency/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const startTime = Date.now();
  const auth = await authenticateApiRequest(request, {
    requiredScopes: ["webhooks:manage"],
    requireIdempotencyKey: true,
  });

  if (!auth.success) {
    return auth.response;
  }

  const { tokenPayload, ip, userAgent } = auth.context;
  const idempotencyKey = auth.context.idempotencyKey as string;

  const parsedBody = await parseJsonBody(request, { route: "/api/v1/webhooks/test", format: "v1" });
  if (!parsedBody.ok) return parsedBody.response;
  const body = parsedBody.value as { webhook_id?: unknown };
  const webhookId = body.webhook_id;
  if (!webhookId || typeof webhookId !== "string" || webhookId.trim().length === 0) {
    return NextResponse.json(
      {
        error: {
          code: "MISSING_PARAMETER",
          message: "Field 'webhook_id' is required.",
          status: 400,
        },
      },
      { status: 400 }
    );
  }

  try {
    const response = await runIdempotentMutation({
      request,
      client: apiIdempotencyClient(),
      key: idempotencyKey,
      replayFields: [
        "data.id",
        "data.webhookId",
        "data.event",
        "data.status",
        "data.success",
        "data.outcome",
        "data.retryable",
        "data.statusCode",
        "data.attempt",
        "data.latencyMs",
        "data.error",
        "data.message",
        "data.timestamp",
      ],
      principal: tokenPayload.walletAddress,
      payload: { webhookId },
      format: "v1",
      execute: async () => {
        const delivery = await enqueueDurableWebhookPing(webhookId.trim(), tokenPayload.walletAddress);
        recordAuditLog({
          timestamp: new Date().toISOString(),
          tokenId: tokenPayload.tokenId,
          walletAddress: tokenPayload.walletAddress,
          method: "POST",
          path: "/api/v1/webhooks/test",
          statusCode: 200,
          latencyMs: Date.now() - startTime,
          ip,
          userAgent,
          idempotencyKey,
        });
        return NextResponse.json({ data: delivery }, { status: 200, headers: { "Cache-Control": "no-store" } });
      },
    });

    return response;
  } catch (err: unknown) {
    if (err instanceof WebhookNotFoundError) {
      return NextResponse.json(
        {
          error: {
            code: err.code,
            message: err.message,
            status: 404,
          },
        },
        { status: 404, headers: { "Cache-Control": "no-store" } },
      );
    }
    return toPublicErrorResponse(err, {
      format: "v1",
      fallbackMessage: "Failed to execute webhook test.",
      route: "/api/v1/webhooks/test",
      method: "POST",
      status: 400,
      code: "TEST_FAILED",
    });
  }
}
