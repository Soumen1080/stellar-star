/**
 * app/api/admin/objects/rotate/route.ts
 *
 * Issue #453: Staging key rotation for private encrypted objects.
 */

import { NextRequest, NextResponse } from "next/server";
import { checkStaffAuthorization } from "@/lib/support/service";
import { createServiceRoleClient, isServerSupabaseConfigured } from "@/lib/supabase/server";
import { rotateObjectKey, ObjectEncryptionError } from "@/lib/security/objectEncryption";
import { appendPrivilegedAudit } from "@/lib/audit/privilegedAudit";
import { parseJsonBody } from "@/lib/api/bodyLimits";
import { getOrCreateRequestId, REQUEST_ID_HEADER } from "@/lib/observability/requestId";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const requestId = getOrCreateRequestId(request.headers.get(REQUEST_ID_HEADER));

  // These operations can destroy access to private data. A normal wallet
  // session is never sufficient authorization; require an explicitly
  // configured staff credential.
  const staffAuth = checkStaffAuthorization(request);
  if (!staffAuth.authorized) {
    return NextResponse.json(
      { error: "Unauthorized: staff authorization is required.", code: "STAFF_AUTH_REQUIRED" },
      { status: 403, headers: { [REQUEST_ID_HEADER]: requestId } },
    );
  }
  const actorWallet = `staff:${staffAuth.staffIdentifier}`;

  const parsed = await parseJsonBody<{
    bucket?: string;
    storagePath?: string;
    targetKeyId?: string;
  }>(request);

  if (!parsed.ok) return parsed.response;

  const { bucket, storagePath, targetKeyId } = parsed.value;
  if (!bucket || !storagePath || !targetKeyId) {
    return NextResponse.json(
      { error: "Missing required fields: bucket, storagePath, targetKeyId.", code: "INVALID_ARGUMENTS" },
      { status: 400, headers: { [REQUEST_ID_HEADER]: requestId } },
    );
  }

  if (!isServerSupabaseConfigured()) {
    return NextResponse.json(
      { error: "Database not configured.", code: "SERVICE_UNAVAILABLE" },
      { status: 503, headers: { [REQUEST_ID_HEADER]: requestId } },
    );
  }

  const serviceClient = createServiceRoleClient();
  if (!serviceClient) {
    return NextResponse.json(
      { error: "Database not configured.", code: "SERVICE_UNAVAILABLE" },
      { status: 503, headers: { [REQUEST_ID_HEADER]: requestId } },
    );
  }

  try {
    const result = await rotateObjectKey(serviceClient, {
      bucket,
      storagePath,
      targetKeyId,
      actorWallet,
      requestId,
    });

    await appendPrivilegedAudit(
      {
        actorWallet,
        actorRole: "support",
        action: "object.rotate_key",
        decision: "execute",
        targetType: "storage_object",
        targetId: `${bucket}/${storagePath}`,
        requestId,
        metadata: { bucket, storagePath, targetKeyId },
      },
      serviceClient
    );

    return NextResponse.json(
      { data: result, requestId },
      { status: 200, headers: { [REQUEST_ID_HEADER]: requestId } },
    );
  } catch (err) {
    if (err instanceof ObjectEncryptionError) {
      return NextResponse.json(
        { error: err.message, code: err.code, requestId },
        { status: err.status, headers: { [REQUEST_ID_HEADER]: requestId } },
      );
    }
    return NextResponse.json(
      { error: "Failed to rotate object encryption key.", code: "ROTATION_FAILED", requestId },
      { status: 500, headers: { [REQUEST_ID_HEADER]: requestId } },
    );
  }
}
