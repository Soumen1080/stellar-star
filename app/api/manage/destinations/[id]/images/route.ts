/**
 * app/api/manage/destinations/[id]/images/route.ts
 *
 * Issue #555: Cover image and destination gallery management API.
 *
 * Endpoints:
 *   GET    - List destination gallery images + resolved cover/fallback info.
 *   POST   - Upload & stage an image or replacement (validates magic bytes,
 *            extension agreement, size; strips EXIF/GPS/XMP metadata; generates
 *            & validates thumb/card/detail variants; preserves published image
 *            on any failure; returns specific recoveryStep on error).
 *   PATCH  - Update image metadata/focal point, reorder gallery (preserving
 *            credit/permission/altText), select cover, or promote staged image.
 *   DELETE - Remove an image from the gallery (requires replacement cover or
 *            explicit fallback confirmation when removing the cover; never
 *            deletes an underlying asset still referenced by another destination).
 */

import crypto from "node:crypto";
import { limitedJson, parseJsonBody, readLimitedFormData } from "@/lib/api/bodyLimits";
import { destinationStaff } from "@/lib/catalog/staff";
import {
  CatalogImageError,
  DEFAULT_COVER_FALLBACK_URL,
  DEFAULT_FOCAL_POINT,
  MAX_IMAGE_BYTES,
  canDeleteAsset,
  generateResponsiveVariants,
  promoteStagedReplacement,
  reorderGallery,
  resolveCoverImage,
  validateCatalogImageUpload,
  validateFocalPoint,
  validateImageMetadataForPublish,
  validateVariantMap,
  type CropPreset,
  type DestinationGalleryImage,
  type ImageVariantMap,
} from "@/lib/catalog/images";
import { createServiceRoleClient, type ServerClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ROUTE_PATH = "/api/manage/destinations/[id]/images";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CROP_PRESETS = new Set<CropPreset>(["balanced", "card-portrait", "detail-landscape", "custom"]);

const json = (body: unknown, status = 200) =>
  limitedJson(body, { status, headers: { "Cache-Control": "private, no-store" } });
const unavailable = () =>
  json(
    {
      error: "Destination media storage is unavailable.",
      code: "STORAGE_UNAVAILABLE",
      recoveryStep: "Wait a moment and retry. Your unsaved caption and metadata are preserved.",
    },
    503,
  );

function errorResponse(error: unknown) {
  if (error instanceof CatalogImageError) {
    return json(
      {
        error: error.message,
        code: error.code,
        recoveryStep: error.recoveryStep,
      },
      error.status,
    );
  }
  return json(
    {
      error: "Unable to process destination image request.",
      code: "MEDIA_ERROR",
      recoveryStep: "The published image has been preserved. Retry or contact support.",
    },
    500,
  );
}

function mapRowToImage(row: Record<string, any>): DestinationGalleryImage {
  const asset = (row.catalog_media_assets ?? row.asset ?? {}) as Record<string, any>;
  const variants = (asset.variants ?? {}) as ImageVariantMap;
  return {
    id: String(row.id),
    destinationId: String(row.destination_id),
    assetId: String(row.asset_id),
    replacesId: row.replaces_id ?? null,
    position: Number(row.position ?? 0),
    isCover: Boolean(row.is_cover),
    focalPoint: {
      x: typeof row.focal_x === "number" ? row.focal_x : DEFAULT_FOCAL_POINT.x,
      y: typeof row.focal_y === "number" ? row.focal_y : DEFAULT_FOCAL_POINT.y,
    },
    cropPreset: CROP_PRESETS.has(row.crop_preset) ? row.crop_preset : "balanced",
    altText: String(row.alt_text ?? ""),
    credit: String(row.credit ?? ""),
    usagePermission: String(row.usage_permission ?? ""),
    caption: String(row.caption ?? ""),
    state: row.state ?? "staged",
    url: variants.detail?.url ?? variants.card?.url ?? `/media/catalog/${asset.sha256 ?? ""}/detail.jpg`,
    variants,
    width: Number(asset.width ?? 0),
    height: Number(asset.height ?? 0),
    mimeType: asset.mime_type ?? "image/jpeg",
    metadataStripped: Boolean(asset.metadata_stripped ?? true),
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function resolveDestinationId(db: ServerClient, idOrSlug: string): Promise<string | null> {
  if (UUID_PATTERN.test(idOrSlug)) return idOrSlug;
  const { data } = await db.from("catalog_destinations").select("id").eq("slug", idOrSlug).maybeSingle();
  return data?.id ? String(data.id) : null;
}

async function listGallery(db: ServerClient, destinationId: string): Promise<DestinationGalleryImage[]> {
  const { data, error } = await db
    .from("catalog_destination_images")
    .select("*, catalog_media_assets(*)")
    .eq("destination_id", destinationId)
    .in("state", ["staged", "published"])
    .order("position", { ascending: true });
  if (error) throw error;
  return (data ?? []).map((row: Record<string, any>) => mapRowToImage(row));
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const staff = destinationStaff(request);
  if (!staff.ok) return staff.response;

  const db = createServiceRoleClient();
  if (!db) return unavailable();

  const { id } = await context.params;
  const destinationId = await resolveDestinationId(db, id);
  if (!destinationId) return json({ error: "Destination not found." }, 404);

  try {
    const images = await listGallery(db, destinationId);
    const cover = resolveCoverImage(images);
    return json({
      destinationId,
      images,
      cover,
      fallbackUrl: DEFAULT_COVER_FALLBACK_URL,
      canPublish: staff.canPublish,
    });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const staff = destinationStaff(request);
  if (!staff.ok) return staff.response;

  const db = createServiceRoleClient();
  if (!db) return unavailable();

  const { id } = await context.params;
  const destinationId = await resolveDestinationId(db, id);
  if (!destinationId) return json({ error: "Destination not found." }, 404);

  try {
    let form: FormData;
    try {
      form = await readLimitedFormData(request, MAX_IMAGE_BYTES + 256 * 1024);
    } catch (formErr) {
      const msg = formErr instanceof Error ? formErr.message : "Upload could not be read.";
      const isTooLarge = /large|limit|exceed/i.test(msg);
      throw new CatalogImageError(
        isTooLarge ? "FILE_TOO_LARGE" : "INTERRUPTED_UPLOAD",
        msg,
        isTooLarge ? 413 : 400,
      );
    }

    const file = form.get("file");
    if (!file || typeof file === "string" || typeof file.arrayBuffer !== "function") {
      throw new CatalogImageError("EMPTY_OR_CORRUPT", "No image file provided.", 400);
    }

    const filename = file.name || "upload";
    const expectedSizeRaw = form.get("expectedSize");
    const expectedByteLength =
      typeof expectedSizeRaw === "string" && expectedSizeRaw.trim() !== ""
        ? Number(expectedSizeRaw)
        : null;

    const bytes = new Uint8Array(await file.arrayBuffer());
    const validated = validateCatalogImageUpload({
      bytes,
      filename,
      declaredMime: file.type || null,
      expectedByteLength: Number.isFinite(expectedByteLength) ? expectedByteLength : null,
      maxBytes: MAX_IMAGE_BYTES,
    });

    const variants = await generateResponsiveVariants(validated);
    validateVariantMap(variants);

    const altText = String(form.get("altText") ?? "").trim();
    const credit = String(form.get("credit") ?? "").trim();
    const usagePermission = String(form.get("usagePermission") ?? "").trim();
    const caption = String(form.get("caption") ?? "").trim();
    const replacesId = form.get("replacesId") ? String(form.get("replacesId")) : null;
    const isCover = String(form.get("isCover") ?? "false") === "true";
    const autoPromote = String(form.get("promote") ?? "false") === "true";
    const cropPresetRaw = String(form.get("cropPreset") ?? "balanced") as CropPreset;
    const cropPreset: CropPreset = CROP_PRESETS.has(cropPresetRaw) ? cropPresetRaw : "balanced";

    const focalXRaw = form.get("focalX");
    const focalYRaw = form.get("focalY");
    const focalPoint =
      focalXRaw !== null || focalYRaw !== null
        ? validateFocalPoint({ x: Number(focalXRaw ?? 0.5), y: Number(focalYRaw ?? 0.5) })
        : DEFAULT_FOCAL_POINT;

    if (autoPromote) {
      validateImageMetadataForPublish({ altText, credit, usagePermission });
    }

    // Reuse existing content-addressed asset if identical SHA-256 already exists
    let assetId: string;
    const existingAsset = await db
      .from("catalog_media_assets")
      .select("id")
      .eq("sha256", validated.sha256)
      .maybeSingle();

    if (existingAsset.data?.id) {
      assetId = String(existingAsset.data.id);
    } else {
      assetId = crypto.randomUUID();
      const assetInsert = await db.from("catalog_media_assets").insert({
        id: assetId,
        sha256: validated.sha256,
        storage_key: variants.detail.storageKey,
        mime_type: validated.mimeType,
        byte_size: validated.byteSize,
        width: validated.width,
        height: validated.height,
        metadata_stripped: validated.metadataStripped,
        status: "ready",
        variants,
        created_by: staff.wallet,
      });
      if (assetInsert.error) return unavailable();
    }

    const currentImages = await listGallery(db, destinationId);
    const replacedTarget = replacesId ? currentImages.find((i) => i.id === replacesId) : null;
    const position = replacedTarget ? replacedTarget.position : currentImages.length;

    const imageId = crypto.randomUUID();
    const initialState = "staged";
    const insertRes = await db.from("catalog_destination_images").insert({
      id: imageId,
      destination_id: destinationId,
      asset_id: assetId,
      replaces_id: replacedTarget?.id ?? null,
      position,
      is_cover: replacedTarget ? replacedTarget.isCover : isCover,
      focal_x: focalPoint.x,
      focal_y: focalPoint.y,
      crop_preset: cropPreset,
      alt_text: altText,
      credit,
      usage_permission: usagePermission,
      caption,
      state: initialState,
      created_by: staff.wallet,
    });
    if (insertRes.error) return unavailable();

    if (autoPromote) {
      if (replacedTarget) {
        await db
          .from("catalog_destination_images")
          .update({ state: "replaced", is_cover: false, updated_at: new Date().toISOString() })
          .eq("id", replacedTarget.id);
      } else if (isCover) {
        await db
          .from("catalog_destination_images")
          .update({ is_cover: false, updated_at: new Date().toISOString() })
          .eq("destination_id", destinationId)
          .eq("is_cover", true)
          .eq("state", "published");
      }
      await db
        .from("catalog_destination_images")
        .update({ state: "published", updated_at: new Date().toISOString() })
        .eq("id", imageId);
    }

    const updated = await listGallery(db, destinationId);
    return json(
      {
        image: updated.find((i) => i.id === imageId) ?? null,
        images: updated,
        cover: resolveCoverImage(updated),
        metadataStripped: validated.metadataStripped,
        hadLocationMetadata: validated.hadLocationMetadata,
        strippedSegments: validated.strippedSegments,
      },
      201,
    );
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const staff = destinationStaff(request);
  if (!staff.ok) return staff.response;

  const parsed = await parseJsonBody<Record<string, unknown>>(request, { route: ROUTE_PATH });
  if (!parsed.ok) return parsed.response;

  const db = createServiceRoleClient();
  if (!db) return unavailable();

  const { id } = await context.params;
  const destinationId = await resolveDestinationId(db, id);
  if (!destinationId) return json({ error: "Destination not found." }, 404);

  try {
    const body = parsed.value;
    const currentImages = await listGallery(db, destinationId);

    // 1. Reorder gallery — keeps credit, usagePermission, altText, caption bound to each image ID
    if (Array.isArray(body.orderedIds)) {
      const reordered = reorderGallery(
        currentImages,
        body.orderedIds.filter((v): v is string => typeof v === "string"),
      );
      const now = new Date().toISOString();
      for (const item of reordered) {
        await db
          .from("catalog_destination_images")
          .update({ position: item.position, updated_at: now })
          .eq("id", item.id)
          .eq("destination_id", destinationId);
      }
      return json({ images: reordered, cover: resolveCoverImage(reordered) });
    }

    // 2. Promote a staged replacement atomically
    if (typeof body.promoteImageId === "string") {
      const staged = currentImages.find((i) => i.id === body.promoteImageId && i.state === "staged");
      if (!staged) {
        return json({ error: "Staged image not found." }, 404);
      }
      validateImageMetadataForPublish({
        altText: staged.altText,
        credit: staged.credit,
        usagePermission: staged.usagePermission,
      });
      const promoted = promoteStagedReplacement(currentImages, staged.id);
      const now = new Date().toISOString();
      for (const item of promoted) {
        if (item.state === "replaced" || item.id === staged.id || item.isCover !== currentImages.find((c) => c.id === item.id)?.isCover) {
          await db
            .from("catalog_destination_images")
            .update({ state: item.state, is_cover: item.isCover, updated_at: now })
            .eq("id", item.id)
            .eq("destination_id", destinationId);
        }
      }
      const active = promoted.filter((i) => i.state === "staged" || i.state === "published");
      return json({ images: active, cover: resolveCoverImage(active) });
    }

    // 3. Set active cover image
    if (typeof body.coverImageId === "string") {
      const target = currentImages.find((i) => i.id === body.coverImageId && i.state === "published");
      if (!target) {
        return json(
          {
            error: "Select a published image to use as cover.",
            code: "COVER_REQUIRED",
            recoveryStep: "Promote the staged image first or pick an already published image as cover.",
          },
          422,
        );
      }
      const now = new Date().toISOString();
      await db
        .from("catalog_destination_images")
        .update({ is_cover: false, updated_at: now })
        .eq("destination_id", destinationId)
        .eq("is_cover", true);
      await db
        .from("catalog_destination_images")
        .update({ is_cover: true, updated_at: now })
        .eq("id", target.id);

      const updated = await listGallery(db, destinationId);
      return json({ images: updated, cover: resolveCoverImage(updated) });
    }

    // 4. Update metadata / focal point / crop preset on a specific image
    if (typeof body.imageId === "string") {
      const target = currentImages.find((i) => i.id === body.imageId);
      if (!target) return json({ error: "Image not found." }, 404);

      const patch: import("@/types/supabase").Database["public"]["Tables"]["catalog_destination_images"]["Update"] = { updated_at: new Date().toISOString() };
      if (body.focalPoint !== undefined) {
        const focal = validateFocalPoint(body.focalPoint);
        patch.focal_x = focal.x;
        patch.focal_y = focal.y;
      }
      if (typeof body.cropPreset === "string" && CROP_PRESETS.has(body.cropPreset as CropPreset)) {
        patch.crop_preset = body.cropPreset as CropPreset;
      }
      if (typeof body.altText === "string") patch.alt_text = body.altText.trim().slice(0, 500);
      if (typeof body.credit === "string") patch.credit = body.credit.trim().slice(0, 300);
      if (typeof body.usagePermission === "string") {
        patch.usage_permission = body.usagePermission.trim().slice(0, 300);
      }
      if (typeof body.caption === "string") patch.caption = body.caption.trim().slice(0, 1000);

      await db
        .from("catalog_destination_images")
        .update(patch)
        .eq("id", target.id)
        .eq("destination_id", destinationId);

      const updated = await listGallery(db, destinationId);
      return json({
        image: updated.find((i) => i.id === target.id) ?? null,
        images: updated,
        cover: resolveCoverImage(updated),
      });
    }

    return json({ error: "No valid gallery update action specified." }, 400);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const staff = destinationStaff(request);
  if (!staff.ok) return staff.response;

  const db = createServiceRoleClient();
  if (!db) return unavailable();

  const { id } = await context.params;
  const destinationId = await resolveDestinationId(db, id);
  if (!destinationId) return json({ error: "Destination not found." }, 404);

  try {
    const url = new URL(request.url);
    const imageId = url.searchParams.get("imageId");
    const replacementCoverId = url.searchParams.get("replacementCoverId");
    const useFallback = url.searchParams.get("useFallback") === "true";

    if (!imageId) return json({ error: "imageId is required." }, 400);

    const currentImages = await listGallery(db, destinationId);
    const target = currentImages.find((i) => i.id === imageId);
    if (!target) return json({ error: "Image not found." }, 404);

    // Removing the active cover requires either naming a replacement cover or confirming fallback
    if (target.isCover && target.state === "published") {
      if (!replacementCoverId && !useFallback) {
        throw new CatalogImageError(
          "COVER_REQUIRED",
          "Cannot remove the active cover image without selecting another cover or accepting the fallback.",
          422,
        );
      }
      if (replacementCoverId) {
        const nextCover = currentImages.find(
          (i) => i.id === replacementCoverId && i.id !== target.id && i.state === "published",
        );
        if (!nextCover) {
          throw new CatalogImageError(
            "COVER_REQUIRED",
            "Selected replacement cover image is not a published gallery image.",
            422,
          );
        }
        await db
          .from("catalog_destination_images")
          .update({ is_cover: true, updated_at: new Date().toISOString() })
          .eq("id", nextCover.id);
      }
    }

    await db
      .from("catalog_destination_images")
      .update({ state: "removed", is_cover: false, updated_at: new Date().toISOString() })
      .eq("id", target.id)
      .eq("destination_id", destinationId);

    // Verify whether any OTHER staged/published destination still references this asset
    const { data: allRefs } = await db
      .from("catalog_destination_images")
      .select("asset_id, destination_id, state")
      .eq("asset_id", target.assetId)
      .in("state", ["staged", "published"]);

    const safety = canDeleteAsset(
      target.assetId,
      (allRefs ?? []).map((r: Record<string, any>) => ({
        assetId: String(r.asset_id),
        destinationId: String(r.destination_id),
        state: r.state,
      })),
    );

    if (safety.allowed) {
      await db
        .from("catalog_media_assets")
        .update({ status: "retired" })
        .eq("id", target.assetId);
    }

    const updated = await listGallery(db, destinationId);
    return json({
      removedImageId: target.id,
      assetRetired: safety.allowed,
      assetPreservedForDestinations: safety.referencingDestinationIds,
      images: updated,
      cover: resolveCoverImage(updated),
    });
  } catch (err) {
    return errorResponse(err);
  }
}
