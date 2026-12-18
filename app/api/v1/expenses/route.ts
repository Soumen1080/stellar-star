import { NextRequest } from "next/server";
import {
  apiIdempotencyClient,
  authenticateApiRequest,
  recordAuditLog,
} from "@/lib/api/middleware";
import { runIdempotentMutation } from "@/lib/idempotency/route";
import { EXPENSE_REPLAY_FIELDS, replayFieldsUnder } from "@/lib/idempotency/replay";
import { fetchTripById, fetchExpensesForTrip, insertExpense } from "@/lib/api/data";
import { memberHasPermission } from "@/lib/trip/roles";
import { enqueueWebhookEvent } from "@/lib/api/webhooks";
import type { Expense } from "@/types/expense";
import { parseJsonBody, limitedJson, responseLimitFor } from "@/lib/api/bodyLimits";
import { toPublicErrorResponse } from "@/lib/api/errors";
import { CursorError, parseLimit } from "@/lib/pagination/keyset";
import { calculateAllShares } from "@/lib/split/calculator";
import { validateCreateExpenseRequest } from "@/lib/api/validators";

/** Every JSON response here is size-capped (#418). */
const respond = (body: unknown, init?: ResponseInit) =>
  limitedJson(body, init, responseLimitFor("/api/v1/expenses"));

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const startTime = Date.now();
  const auth = await authenticateApiRequest(request, {
    requiredScopes: ["expenses:read"],
  });

  if (!auth.success) {
    return auth.response;
  }

  const { tokenPayload, ip, userAgent } = auth.context;
  const url = new URL(request.url);
  const tripId = url.searchParams.get("trip_id");

  if (!tripId) {
    return respond(
      {
        error: {
          code: "MISSING_PARAMETER",
          message: "Query parameter 'trip_id' is required.",
          status: 400,
        },
      },
      { status: 400 }
    );
  }

  let limit: number;
  let result: Awaited<ReturnType<typeof fetchExpensesForTrip>>;
  try {
    limit = parseLimit(url.searchParams.get("limit"));
    result = await fetchExpensesForTrip(
      tripId,
      tokenPayload.walletAddress,
      limit
    );
  } catch (err) {
    if (err instanceof CursorError) {
      return respond(
        { error: { code: "INVALID_PAGINATION", message: err.message, status: 400 } },
        { status: 400 },
      );
    }
    return toPublicErrorResponse(err, {
      format: "v1",
      fallbackMessage: "Failed to load expenses.",
      route: "/api/v1/expenses",
      method: "GET",
    });
  }
  const { expenses, hasMore } = result;

  recordAuditLog({
    timestamp: new Date().toISOString(),
    tokenId: tokenPayload.tokenId,
    walletAddress: tokenPayload.walletAddress,
    method: "GET",
    path: "/api/v1/expenses",
    statusCode: 200,
    latencyMs: Date.now() - startTime,
    ip,
    userAgent,
    idempotencyKey: null,
  });

  return respond({
    data: expenses,
    pagination: {
      limit,
      has_more: hasMore,
    },
  });
}

export async function POST(request: NextRequest) {
  const startTime = Date.now();
  const auth = await authenticateApiRequest(request, {
    requiredScopes: ["expenses:write"],
    requireIdempotencyKey: true,
  });

  if (!auth.success) {
    return auth.response;
  }

  const { tokenPayload, ip, userAgent } = auth.context;
  const idempotencyKey = auth.context.idempotencyKey as string;

  const parsedBody = await parseJsonBody(request, { route: "/api/v1/expenses", format: "v1" });
  if (!parsedBody.ok) return parsedBody.response;

  const rawBody = parsedBody.value;
  const tripId =
    typeof rawBody === "object" &&
    rawBody !== null &&
    !Array.isArray(rawBody) &&
    typeof (rawBody as Record<string, unknown>).trip_id === "string"
      ? ((rawBody as Record<string, unknown>).trip_id as string).trim()
      : "";

  if (!tripId) {
    const preValidation = validateCreateExpenseRequest(rawBody, [], tokenPayload.walletAddress);
    return respond(
      {
        error: {
          code: "VALIDATION_FAILED",
          message: preValidation.ok ? "trip_id is required." : preValidation.message,
          status: 400,
          fields: preValidation.ok
            ? [{ field: "trip_id", message: "trip_id is required." }]
            : preValidation.errors,
        },
      },
      { status: 400 },
    );
  }

  let trip: Awaited<ReturnType<typeof fetchTripById>>;
  try {
    // Authorization check on trip
    trip = await fetchTripById(tripId, tokenPayload.walletAddress);
  } catch (err) {
    return toPublicErrorResponse(err, {
      format: "v1",
      fallbackMessage: "Failed to load trip for expense creation.",
      route: "/api/v1/expenses",
      method: "POST",
    });
  }

  if (!trip) {
    return respond(
      {
        error: {
          code: "NOT_FOUND",
          message: "Trip not found or caller lacks permission to add expenses to it.",
          status: 404,
        },
      },
      { status: 404 }
    );
  }
  const callerMember = trip.members.find(
    (member) => member.walletAddress?.trim().toUpperCase() === tokenPayload.walletAddress.trim().toUpperCase(),
  );
  if (!callerMember || !memberHasPermission(callerMember, "expenses.manage", trip)) {
    return respond(
      {
        error: {
          code: "FORBIDDEN",
          message: "Caller lacks permission to add expenses to this trip.",
          status: 403,
        },
      },
      { status: 403 },
    );
  }

  const validation = validateCreateExpenseRequest(rawBody, trip.members, tokenPayload.walletAddress);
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
      replayFields: replayFieldsUnder("data", EXPENSE_REPLAY_FIELDS),
      principal: tokenPayload.walletAddress,
      payload: {
        trip_id: validated.tripId,
        title: validated.title,
        description: validated.description,
        totalAmount: validated.totalAmount,
        currency: validated.currency,
        splitMode: validated.splitMode,
        paidByMemberId: validated.paidByMemberId,
        members: validated.members,
      },
      format: "v1",
      execute: async () => {
        const expenseId = crypto.randomUUID();
        const computedShares = calculateAllShares(
          validated.totalAmountMoney,
          validated.members,
          validated.splitMode,
        ).map((share) => ({
          ...share,
          paid: share.memberId === validated.paidByMemberId,
        }));

        const expense: Expense = {
          id: expenseId,
          title: validated.title,
          ...(validated.description !== undefined ? { description: validated.description } : {}),
          totalAmount: validated.totalAmount,
          currency: validated.currency,
          splitMode: validated.splitMode,
          paidByMemberId: validated.paidByMemberId,
          members: validated.members,
          shares: computedShares,
          createdAt: new Date().toISOString(),
          settled: false,
        };

        const created = await insertExpense(expense, validated.tripId);

        // Trigger webhook event
        enqueueWebhookEvent({
          id: created.id,
          event: "expense.created",
          walletAddress: tokenPayload.walletAddress,
          data: {
            expense_id: created.id,
            trip_id: validated.tripId,
            title: created.title,
            total_amount: created.totalAmount,
            currency: created.currency,
            created_at: created.createdAt,
          },
        }).catch(() => {});

        return respond({ data: created }, { status: 201 });
      },
    });
  } catch (err) {
    return toPublicErrorResponse(err, {
      format: "v1",
      fallbackMessage: "Failed to create expense.",
      route: "/api/v1/expenses",
      method: "POST",
    });
  }

  recordAuditLog({
    timestamp: new Date().toISOString(),
    tokenId: tokenPayload.tokenId,
    walletAddress: tokenPayload.walletAddress,
    method: "POST",
    path: "/api/v1/expenses",
    statusCode: response.status,
    latencyMs: Date.now() - startTime,
    ip,
    userAgent,
    idempotencyKey,
  });

  return response;
}
