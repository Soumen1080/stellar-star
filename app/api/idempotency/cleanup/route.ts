import { timingSafeEqual } from "crypto";
import { NextResponse, type NextRequest } from "next/server";
import { createServiceRoleClient } from "@/lib/supabase/server";
import { purgeIdempotencyRecords } from "@/lib/idempotency/cleanup";
import { getOrCreateRequestId, REQUEST_ID_HEADER } from "@/lib/observability/requestId";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function authorized(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(request.headers.get("authorization") ?? "");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Idempotency retention sweep (issue #414), scheduled daily by Vercel Cron
 * with `Authorization: Bearer $CRON_SECRET`. Disabled (401) when CRON_SECRET
 * is unset. Batched and safe to re-run: a repeat only finds less to do.
 */
async function sweep(request: NextRequest) {
  if (!authorized(request)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  const requestId = getOrCreateRequestId(request.headers.get(REQUEST_ID_HEADER));
  const headers = { "Cache-Control": "no-store", [REQUEST_ID_HEADER]: requestId };
  console.info(`[idempotency:cleanup] ${JSON.stringify({ event: "run-started", requestId })}`);
  try {
    const client = createServiceRoleClient();
    if (!client) {
      console.warn(`[idempotency:cleanup] ${JSON.stringify({ event: "run-failed", requestId, code: "SERVICE_UNCONFIGURED" })}`);
      return NextResponse.json({ error: "The retention sweep is unavailable." }, { status: 503, headers });
    }
    const data = await purgeIdempotencyRecords(client);
    console.info(`[idempotency:cleanup] ${JSON.stringify({ event: "run-succeeded", requestId, ...data })}`);
    return NextResponse.json({ data }, { headers });
  } catch {
    console.error(`[idempotency:cleanup] ${JSON.stringify({ event: "run-failed", requestId, code: "PURGE_FAILED" })}`);
    return NextResponse.json(
      { error: "The idempotency retention sweep failed. It will run again on schedule." },
      { status: 500, headers },
    );
  }
}

export const GET = sweep;
export const POST = sweep;
