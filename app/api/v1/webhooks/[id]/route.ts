import { NextRequest, NextResponse } from "next/server";
import { apiIdempotencyClient, authenticateApiRequest, recordAuditLog } from "@/lib/api/middleware";
import { toPublicErrorResponse } from "@/lib/api/errors";
import { deleteDurableWebhookEndpoint } from "@/lib/api/webhooks";
import { runIdempotentMutation } from "@/lib/idempotency/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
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
  const { id } = await params;

  try {
    const response = await runIdempotentMutation({
      request,
      client: apiIdempotencyClient(),
      key: idempotencyKey,
      replayFields: ["success", "message"],
      principal: tokenPayload.walletAddress,
      payload: { webhookId: id },
      format: "v1",
      execute: async () => {
        const deleted = await deleteDurableWebhookEndpoint(id, tokenPayload.walletAddress);
        const statusCode = deleted ? 200 : 404;

        if (!deleted) {
          return NextResponse.json(
            {
              error: {
                code: "NOT_FOUND",
                message: "Webhook endpoint not found or not owned by caller.",
                status: statusCode,
              },
            },
            { status: statusCode },
          );
        }

        recordAuditLog({
          timestamp: new Date().toISOString(),
          tokenId: tokenPayload.tokenId,
          walletAddress: tokenPayload.walletAddress,
          method: "DELETE",
          path: `/api/v1/webhooks/${id}`,
          statusCode: 200,
          latencyMs: Date.now() - startTime,
          ip,
          userAgent,
          idempotencyKey,
        });

        return NextResponse.json(
          { success: true, message: "Webhook successfully deleted." },
          { headers: { "Cache-Control": "no-store" } },
        );
      },
    });

    return response;
  } catch (err: unknown) {
    return toPublicErrorResponse(err, {
      format: "v1",
      fallbackMessage: "Failed to delete webhook.",
      route: "/api/v1/webhooks/[id]",
      method: "DELETE",
      status: 400,
      code: "WEBHOOK_DELETION_FAILED",
    });
  }
}
