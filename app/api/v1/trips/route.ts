import { NextRequest } from "next/server";
import {
  apiIdempotencyClient,
  authenticateApiRequest,
  recordAuditLog,
} from "@/lib/api/middleware";
import { runIdempotentMutation } from "@/lib/idempotency/route";
import { TRIP_REPLAY_FIELDS, replayFieldsUnder } from "@/lib/idempotency/replay";
import { fetchPermittedTrips, insertTrip } from "@/lib/api/data";
import { enqueueWebhookEvent } from "@/lib/api/webhooks";
import type { Trip } from "@/types/trip";
import { parseJsonBody, limitedJson, responseLimitFor } from "@/lib/api/bodyLimits";
import { toPublicErrorResponse } from "@/lib/api/errors";
import { CursorError, parseLimit } from "@/lib/pagination/keyset";
import { validateCreateTripRequest } from "@/lib/api/validators";

/** Every JSON response here is size-capped (#418). */
const respond = (body: unknown, init?: ResponseInit) =>
  limitedJson(body, init, responseLimitFor("/api/v1/trips"));

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const startTime = Date.now();
  const auth = await authenticateApiRequest(request, {
    requiredScopes: ["trips:read"],
  });

  if (!auth.success) {
    return auth.response;
  }

  const { tokenPayload, ip, userAgent } = auth.context;
  const url = new URL(request.url);
  const cursor = url.searchParams.get("cursor");
  let limit: number;
  let page: Awaited<ReturnType<typeof fetchPermittedTrips>>;
  try {
    // Finite limit and opaque keyset cursor (#449).
    limit = parseLimit(url.searchParams.get("limit"));
    page = await fetchPermittedTrips(tokenPayload.walletAddress, limit, cursor);
  } catch (err) {
    if (err instanceof CursorError) {
      return respond({ error: { code: "INVALID_PAGINATION", message: err.message, status: 400 } }, { status: 400 });
    }
    return toPublicErrorResponse(err, {
      format: "v1",
      fallbackMessage: "Failed to load trips.",
      route: "/api/v1/trips",
      method: "GET",
    });
  }
  const { trips, hasMore, nextCursor } = page;

  recordAuditLog({
    timestamp: new Date().toISOString(),
    tokenId: tokenPayload.tokenId,
    walletAddress: tokenPayload.walletAddress,
    method: "GET",
    path: "/api/v1/trips",
    statusCode: 200,
    latencyMs: Date.now() - startTime,
    ip,
    userAgent,
    idempotencyKey: null,
  });

  return respond({
    data: trips,
    pagination: {
      limit,
      cursor: nextCursor,
      has_more: hasMore,
    },
  });
}

export async function POST(request: NextRequest) {
  const startTime = Date.now();
  const auth = await authenticateApiRequest(request, {
    requiredScopes: ["trips:write"],
    requireIdempotencyKey: true,
  });

  if (!auth.success) {
    return auth.response;
  }

  const { tokenPayload, ip, userAgent } = auth.context;
  const idempotencyKey = auth.context.idempotencyKey as string;

  const parsedBody = await parseJsonBody(request, { route: "/api/v1/trips", format: "v1" });
  if (!parsedBody.ok) return parsedBody.response;

  const validation = validateCreateTripRequest(parsedBody.value);
  if (!validation.ok) {
    return respond(
      {
        error: {
          code: "VALIDATION_FAILED",
          message: validation.message,
          status: 400,
          fields: validation.errors,
        },
      },
      { status: 400 },
    );
  }
  const validated = validation.value;

  let response: Response;
  try {
    response = await runIdempotentMutation({
      request,
      client: apiIdempotencyClient(),
      key: idempotencyKey,
      replayFields: replayFieldsUnder("data", TRIP_REPLAY_FIELDS),
      principal: tokenPayload.walletAddress,
      payload: parsedBody.value,
      format: "v1",
      execute: async () => {
        const tripId = crypto.randomUUID();
        const newTrip: Trip = {
          id: tripId,
          name: validated.name,
          description: validated.description,
          members: validated.members,
          expenseIds: [],
          startsOn: validated.startsOn,
          endsOn: validated.endsOn,
          createdAt: new Date().toISOString(),
          settled: false,
          createdByWallet: tokenPayload.walletAddress,
        };

        const created = await insertTrip(newTrip);

        // Dispatch webhook event
        enqueueWebhookEvent({
          id: created.id,
          event: "trip.created",
          data: {
            trip_id: created.id,
            name: created.name,
            member_count: created.members.length,
            created_by_wallet: created.createdByWallet,
            created_at: created.createdAt,
          },
          walletAddress: tokenPayload.walletAddress,
        }).catch(() => {});

        return respond({ data: created }, { status: 201 });
      },
    });
  } catch (err) {
    return toPublicErrorResponse(err, {
      format: "v1",
      fallbackMessage: "Failed to create trip.",
      route: "/api/v1/trips",
      method: "POST",
    });
  }

  recordAuditLog({
    timestamp: new Date().toISOString(),
    tokenId: tokenPayload.tokenId,
    walletAddress: tokenPayload.walletAddress,
    method: "POST",
    path: "/api/v1/trips",
    statusCode: response.status,
    latencyMs: Date.now() - startTime,
    ip,
    userAgent,
    idempotencyKey,
  });

  return response;
}
