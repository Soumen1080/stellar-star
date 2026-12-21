"use client";

/**
 * components/catalog/ImageManager.tsx
 *
 * Issue #555: Editor UI for destination cover images and galleries.
 *
 * Features:
 *  - Upload approved images (JPEG, PNG, WebP) and stage replacements without
 *    removing the published image on failure.
 *  - Preserves unsaved caption, alt text, credit, and usage permission across
 *    failed uploads and displays a specific recovery step for every failure.
 *  - Side-by-side layout previews for wide detail header (16:9) and narrow card
 *    (3:4) with an interactive focal point picker (click or sliders).
 *  - Reorder gallery items (Move up / Move down) while keeping each image's
 *    original credit, usage permission, alt text, and caption bound to its ID.
 *  - Safe cover removal: requires choosing another cover image or explicitly
 *    confirming the agreed fallback image.
 */

import React, { useCallback, useEffect, useState } from "react";
import {
  DEFAULT_COVER_FALLBACK_URL,
  DEFAULT_FOCAL_POINT,
  focalPointToObjectPosition,
  type DestinationGalleryImage,
  type FocalPoint,
} from "@/lib/catalog/images";

interface ImageManagerProps {
  destinationId: string;
  token: string;
  destinationName?: string;
  initialImages?: DestinationGalleryImage[];
  onGalleryChange?: (images: DestinationGalleryImage[]) => void;
}

interface UploadDraft {
  altText: string;
  credit: string;
  usagePermission: string;
  caption: string;
  focalPoint: FocalPoint;
  isCover: boolean;
  replacesId: string | null;
}

interface FailureAlert {
  message: string;
  recoveryStep: string;
  code?: string;
}

const emptyDraft = (): UploadDraft => ({
  altText: "",
  credit: "",
  usagePermission: "",
  caption: "",
  focalPoint: { ...DEFAULT_FOCAL_POINT },
  isCover: false,
  replacesId: null,
});

const buttonClass =
  "rounded-xl border border-gray-300 bg-white px-3 py-1.5 text-sm font-semibold text-gray-900 hover:border-teal-600 disabled:opacity-50";
const primaryButtonClass =
  "rounded-xl bg-teal-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50";
const inputClass =
  "mt-1 block w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-normal focus:outline-teal-700";

export function ImageManager({
  destinationId,
  token,
  destinationName = "Destination",
  initialImages,
  onGalleryChange,
}: ImageManagerProps) {
  const endpoint = `/api/manage/destinations/${encodeURIComponent(destinationId)}/images`;
  const [images, setImages] = useState<DestinationGalleryImage[]>(initialImages ?? []);
  const [selectedId, setSelectedId] = useState<string | null>(initialImages?.[0]?.id ?? null);
  const [uploadDraft, setUploadDraft] = useState<UploadDraft>(emptyDraft);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState<FailureAlert | null>(null);
  const [coverRemovalTarget, setCoverRemovalTarget] = useState<DestinationGalleryImage | null>(null);
  const [replacementCoverId, setReplacementCoverId] = useState<string>("");
  const [useFallbackCover, setUseFallbackCover] = useState(false);

  const selectedImage = images.find((img) => img.id === selectedId) ?? images[0] ?? null;
  const activeCover = images.find((img) => img.state === "published" && img.isCover) ?? null;

  const updateGallery = useCallback(
    (next: DestinationGalleryImage[]) => {
      setImages(next);
      onGalleryChange?.(next);
    },
    [onGalleryChange],
  );

  useEffect(() => {
    if (initialImages) return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(endpoint, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
          signal: controller.signal,
        });
        const data = await response.json();
        if (response.ok && Array.isArray(data.images)) {
          updateGallery(data.images);
          if (data.images.length > 0) setSelectedId(data.images[0].id);
        } else {
          setFailure({
            message: data.error || "Could not load destination images.",
            recoveryStep: data.recoveryStep || "Reload the page to retry.",
            code: data.code,
          });
        }
      } catch {
        if (!controller.signal.aborted) {
          setFailure({
            message: "Network error while loading destination images.",
            recoveryStep: "Check your connection and reload to retry.",
          });
        }
      }
    }
    void load();
    return () => controller.abort();
  }, [endpoint, token, initialImages, updateGallery]);

  async function handleUpload(promoteImmediately = false) {
    if (!pendingFile) {
      setFailure({
        message: "Select an image file before uploading.",
        recoveryStep: "Choose a JPEG, PNG, or WebP file under 8 MB.",
      });
      return;
    }

    setBusy(true);
    setFailure(null);
    setNotice("");

    try {
      const form = new FormData();
      form.append("file", pendingFile);
      form.append("expectedSize", String(pendingFile.size));
      form.append("altText", uploadDraft.altText);
      form.append("credit", uploadDraft.credit);
      form.append("usagePermission", uploadDraft.usagePermission);
      form.append("caption", uploadDraft.caption);
      form.append("focalX", String(uploadDraft.focalPoint.x));
      form.append("focalY", String(uploadDraft.focalPoint.y));
      form.append("isCover", String(uploadDraft.isCover));
      form.append("promote", String(promoteImmediately));
      if (uploadDraft.replacesId) {
        form.append("replacesId", uploadDraft.replacesId);
      }

      const response = await fetch(endpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });

      const data = await response.json();
      if (!response.ok) {
        // Deliberately retain uploadDraft (unsaved caption, altText, credit, permission)!
        setFailure({
          message: data.error || "Image upload failed.",
          recoveryStep:
            data.recoveryStep ||
            "Your unsaved caption and metadata are still here. Fix the issue and retry the upload.",
          code: data.code,
        });
        return;
      }

      if (Array.isArray(data.images)) {
        updateGallery(data.images);
      }
      if (data.image?.id) {
        setSelectedId(data.image.id);
      }
      setPendingFile(null);
      setUploadDraft(emptyDraft());
      setNotice(
        promoteImmediately
          ? "Image uploaded, location metadata removed, variants validated, and published."
          : "Replacement staged with validated variants. Review previews before promoting.",
      );
    } catch {
      // Interrupted upload: preserve unsaved caption & metadata and give clear recovery step.
      setFailure({
        message: "Upload interrupted before completing.",
        recoveryStep:
          "Your unsaved caption, alt text, and credit are still here. Check your connection and retry the upload.",
        code: "INTERRUPTED_UPLOAD",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleReorder(index: number, direction: -1 | 1) {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= images.length) return;
    const orderedIds = images.map((img) => img.id);
    const [moved] = orderedIds.splice(index, 1);
    orderedIds.splice(targetIndex, 0, moved);

    setBusy(true);
    setFailure(null);
    try {
      const response = await fetch(endpoint, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ orderedIds }),
      });
      const data = await response.json();
      if (!response.ok) {
        setFailure({
          message: data.error || "Could not reorder gallery.",
          recoveryStep: data.recoveryStep || "Retry reordering in a moment.",
          code: data.code,
        });
        return;
      }
      if (Array.isArray(data.images)) {
        updateGallery(data.images);
        setNotice("Gallery reordered. Image credits, permissions, and alt text stayed attached.");
      }
    } catch {
      setFailure({
        message: "Connection interrupted while reordering gallery.",
        recoveryStep: "Retry reordering once your connection recovers.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleSetCover(imageId: string) {
    setBusy(true);
    setFailure(null);
    try {
      const response = await fetch(endpoint, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ coverImageId: imageId }),
      });
      const data = await response.json();
      if (!response.ok) {
        setFailure({
          message: data.error || "Could not set cover image.",
          recoveryStep: data.recoveryStep || "Choose a published image as cover.",
          code: data.code,
        });
        return;
      }
      if (Array.isArray(data.images)) {
        updateGallery(data.images);
        setNotice("Cover image updated.");
      }
    } catch {
      setFailure({
        message: "Connection interrupted while updating cover image.",
        recoveryStep: "Retry selecting the cover image.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handlePromote(imageId: string) {
    setBusy(true);
    setFailure(null);
    try {
      const response = await fetch(endpoint, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ promoteImageId: imageId }),
      });
      const data = await response.json();
      if (!response.ok) {
        setFailure({
          message: data.error || "Could not promote staged image.",
          recoveryStep: data.recoveryStep || "Ensure alt text, credit, and usage permission are filled in.",
          code: data.code,
        });
        return;
      }
      if (Array.isArray(data.images)) {
        updateGallery(data.images);
        setNotice("Staged image promoted and published.");
      }
    } catch {
      setFailure({
        message: "Connection interrupted while promoting staged image.",
        recoveryStep: "The previous published image is unchanged. Retry promoting.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleFocalPointChange(imageId: string, focalPoint: FocalPoint) {
    const optimistic = images.map((img) =>
      img.id === imageId ? { ...img, focalPoint, cropPreset: "custom" as const } : img,
    );
    updateGallery(optimistic);

    try {
      const response = await fetch(endpoint, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ imageId, focalPoint, cropPreset: "custom" }),
      });
      const data = await response.json();
      if (response.ok && Array.isArray(data.images)) {
        updateGallery(data.images);
        setNotice(`Focal point saved (${Math.round(focalPoint.x * 100)}%, ${Math.round(focalPoint.y * 100)}%).`);
      } else if (!response.ok) {
        setFailure({
          message: data.error || "Could not save focal point.",
          recoveryStep: data.recoveryStep || "Select a point inside the image frame and retry.",
          code: data.code,
        });
      }
    } catch {
      setFailure({
        message: "Connection interrupted while saving focal point.",
        recoveryStep: "Your preview position is still shown; retry saving.",
      });
    }
  }

  async function confirmRemove(
    target: DestinationGalleryImage,
    options: { replacementCoverId?: string; useFallback?: boolean } = {},
  ) {
    setBusy(true);
    setFailure(null);
    try {
      const params = new URLSearchParams({ imageId: target.id });
      if (options.replacementCoverId) params.set("replacementCoverId", options.replacementCoverId);
      if (options.useFallback) params.set("useFallback", "true");

      const response = await fetch(`${endpoint}?${params.toString()}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await response.json();
      if (!response.ok) {
        setFailure({
          message: data.error || "Could not remove image.",
          recoveryStep:
            data.recoveryStep ||
            "Choose another cover image or confirm the default destination fallback.",
          code: data.code,
        });
        return;
      }

      if (Array.isArray(data.images)) {
        updateGallery(data.images);
      }
      setCoverRemovalTarget(null);
      setReplacementCoverId("");
      setUseFallbackCover(false);
      setNotice(
        data.assetPreservedForDestinations?.length > 0
          ? "Image removed from this destination. The file was kept because another destination still uses it."
          : "Image removed from gallery.",
      );
    } catch {
      setFailure({
        message: "Connection interrupted while removing image.",
        recoveryStep: "Retry removing the image once your connection recovers.",
      });
    } finally {
      setBusy(false);
    }
  }

  function handleRequestRemove(target: DestinationGalleryImage) {
    if (target.isCover && target.state === "published") {
      setCoverRemovalTarget(target);
      const alternative = images.find((i) => i.id !== target.id && i.state === "published");
      setReplacementCoverId(alternative?.id ?? "");
      setUseFallbackCover(!alternative);
      return;
    }
    void confirmRemove(target);
  }

  function handlePreviewClick(event: React.MouseEvent<HTMLDivElement>, image: DestinationGalleryImage) {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width)));
    const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / Math.max(1, rect.height)));
    void handleFocalPointChange(image.id, {
      x: Math.round(x * 1000) / 1000,
      y: Math.round(y * 1000) / 1000,
    });
  }

  const previewObjectPosition = selectedImage
    ? focalPointToObjectPosition(selectedImage.focalPoint)
    : "50% 50%";

  return (
    <section className="space-y-6 rounded-2xl border bg-white p-5">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-bold text-gray-900">Cover &amp; Gallery Images</h2>
          <p className="text-sm text-gray-600">
            JPEG, PNG, or WebP up to 8 MB. Location metadata is stripped automatically and replacements are staged until variants pass validation.
          </p>
        </div>
        {!activeCover && (
          <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-900">
            Using fallback cover
          </span>
        )}
      </header>

      {notice && (
        <p role="status" className="rounded-xl border border-teal-200 bg-teal-50 px-4 py-2 text-sm font-medium text-teal-900">
          {notice}
        </p>
      )}

      {failure && (
        <div role="alert" className="space-y-1 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900">
          <p className="font-semibold">{failure.message}</p>
          <p>{failure.recoveryStep}</p>
        </div>
      )}

      {/* Side-by-side Detail (16:9) and Card (3:4) crop previews */}
      {selectedImage && (
        <div className="space-y-3 rounded-xl border border-gray-200 bg-gray-50 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-gray-900">
              Side-by-Side Crop Previews — click either frame or use sliders to set focal point
            </h3>
            <span className="text-xs text-gray-600">
              Focal point: {Math.round(selectedImage.focalPoint.x * 100)}% X, {Math.round(selectedImage.focalPoint.y * 100)}% Y
            </span>
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            <figure className="space-y-1 md:col-span-2">
              <div
                role="button"
                tabIndex={0}
                aria-label="Adjust detail page focal point"
                onClick={(e) => handlePreviewClick(e, selectedImage)}
                className="relative aspect-video w-full cursor-crosshair overflow-hidden rounded-xl border bg-gray-200"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={selectedImage.variants?.detail?.url || selectedImage.url}
                  alt={selectedImage.altText || destinationName}
                  className="h-full w-full object-cover"
                  style={{ objectPosition: previewObjectPosition }}
                />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-teal-600 shadow"
                  style={{
                    left: `${selectedImage.focalPoint.x * 100}%`,
                    top: `${selectedImage.focalPoint.y * 100}%`,
                  }}
                />
              </div>
              <figcaption className="text-xs font-medium text-gray-600">
                Detail header preview (16:9 landscape)
              </figcaption>
            </figure>

            <figure className="space-y-1">
              <div
                role="button"
                tabIndex={0}
                aria-label="Adjust card crop focal point"
                onClick={(e) => handlePreviewClick(e, selectedImage)}
                className="relative mx-auto aspect-[3/4] max-h-60 cursor-crosshair overflow-hidden rounded-xl border bg-gray-200"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={selectedImage.variants?.card?.url || selectedImage.url}
                  alt={selectedImage.altText || destinationName}
                  className="h-full w-full object-cover"
                  style={{ objectPosition: previewObjectPosition }}
                />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-teal-600 shadow"
                  style={{
                    left: `${selectedImage.focalPoint.x * 100}%`,
                    top: `${selectedImage.focalPoint.y * 100}%`,
                  }}
                />
              </div>
              <figcaption className="text-center text-xs font-medium text-gray-600">
                Narrow card preview (3:4 portrait)
              </figcaption>
            </figure>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs font-semibold text-gray-700">
              Focal point horizontal (X: {Math.round(selectedImage.focalPoint.x * 100)}%)
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(selectedImage.focalPoint.x * 100)}
                onChange={(e) =>
                  void handleFocalPointChange(selectedImage.id, {
                    x: Number(e.target.value) / 100,
                    y: selectedImage.focalPoint.y,
                  })
                }
                className="mt-1 w-full accent-teal-700"
              />
            </label>
            <label className="block text-xs font-semibold text-gray-700">
              Focal point vertical (Y: {Math.round(selectedImage.focalPoint.y * 100)}%)
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(selectedImage.focalPoint.y * 100)}
                onChange={(e) =>
                  void handleFocalPointChange(selectedImage.id, {
                    x: selectedImage.focalPoint.x,
                    y: Number(e.target.value) / 100,
                  })
                }
                className="mt-1 w-full accent-teal-700"
              />
            </label>
          </div>
        </div>
      )}

      {/* Cover Removal Guard Dialog */}
      {coverRemovalTarget && (
        <div role="dialog" aria-label="Replace cover before removal" className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4">
          <h3 className="text-sm font-bold text-amber-950">Choose a replacement cover</h3>
          <p className="text-xs text-amber-900">
            This image is the active cover. Select another published image or confirm using the agreed fallback image ({DEFAULT_COVER_FALLBACK_URL}).
          </p>
          <div className="space-y-2 text-sm">
            {images
              .filter((i) => i.id !== coverRemovalTarget.id && i.state === "published")
              .map((alt) => (
                <label key={alt.id} className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="replacementCover"
                    checked={!useFallbackCover && replacementCoverId === alt.id}
                    onChange={() => {
                      setUseFallbackCover(false);
                      setReplacementCoverId(alt.id);
                    }}
                  />
                  <span>{alt.altText || `Gallery image #${alt.position + 1}`}</span>
                </label>
              ))}
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="replacementCover"
                checked={useFallbackCover}
                onChange={() => setUseFallbackCover(true)}
              />
              <span>Use default fallback image</span>
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || (!useFallbackCover && !replacementCoverId)}
              onClick={() =>
                void confirmRemove(coverRemovalTarget, {
                  replacementCoverId: useFallbackCover ? undefined : replacementCoverId,
                  useFallback: useFallbackCover,
                })
              }
              className={primaryButtonClass}
            >
              Confirm removal
            </button>
            <button type="button" onClick={() => setCoverRemovalTarget(null)} className={buttonClass}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Gallery list with reorder & preserved metadata */}
      <div className="space-y-3">
        <h3 className="text-sm font-bold text-gray-900">Gallery Order ({images.length})</h3>
        {images.length === 0 ? (
          <div className="flex items-center gap-3 rounded-xl border border-dashed p-4 text-sm text-gray-600">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={DEFAULT_COVER_FALLBACK_URL}
              alt={`${destinationName} placeholder image`}
              className="h-14 w-20 rounded-lg border object-cover"
            />
            <span>No images uploaded yet. The agreed fallback image will be shown on public cards.</span>
          </div>
        ) : (
          <ul className="space-y-2">
            {images.map((image, index) => (
              <li
                key={image.id}
                className={`flex flex-wrap items-center gap-3 rounded-xl border p-3 ${
                  selectedImage?.id === image.id ? "border-teal-600 bg-teal-50/40" : "border-gray-200 bg-white"
                }`}
              >
                <button
                  type="button"
                  onClick={() => setSelectedId(image.id)}
                  className="shrink-0 overflow-hidden rounded-lg border"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={image.variants?.thumb?.url || image.url}
                    alt={image.altText}
                    className="h-14 w-20 object-cover"
                    style={{ objectPosition: focalPointToObjectPosition(image.focalPoint) }}
                  />
                </button>
                <div className="min-w-0 flex-1 space-y-0.5 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-gray-900">#{index + 1}</span>
                    {image.isCover && (
                      <span className="rounded bg-teal-700 px-1.5 py-0.5 font-semibold text-white">Cover</span>
                    )}
                    {image.state === "staged" && (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-900">Staged</span>
                    )}
                    <span className="truncate font-medium text-gray-800">{image.altText || "Missing alt text"}</span>
                  </div>
                  <p className="text-gray-600">
                    Credit: {image.credit || "—"} · Permission: {image.usagePermission || "—"}
                  </p>
                  {image.caption && <p className="text-gray-500">Caption: {image.caption}</p>}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    aria-label={`Move image ${index + 1} up`}
                    disabled={busy || index === 0}
                    onClick={() => void handleReorder(index, -1)}
                    className={buttonClass}
                  >
                    Up
                  </button>
                  <button
                    type="button"
                    aria-label={`Move image ${index + 1} down`}
                    disabled={busy || index === images.length - 1}
                    onClick={() => void handleReorder(index, 1)}
                    className={buttonClass}
                  >
                    Down
                  </button>
                  {image.state === "staged" && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handlePromote(image.id)}
                      className={primaryButtonClass}
                    >
                      Promote
                    </button>
                  )}
                  {image.state === "published" && !image.isCover && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleSetCover(image.id)}
                      className={buttonClass}
                    >
                      Set cover
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      setUploadDraft((prev) => ({
                        ...prev,
                        replacesId: image.id,
                        altText: prev.altText || image.altText,
                        credit: prev.credit || image.credit,
                        usagePermission: prev.usagePermission || image.usagePermission,
                        caption: prev.caption || image.caption,
                      }))
                    }
                    className={buttonClass}
                  >
                    Replace
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleRequestRemove(image)}
                    className={buttonClass}
                  >
                    Remove
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Upload / stage replacement form */}
      <fieldset disabled={busy} className="space-y-3 rounded-xl border border-gray-200 bg-gray-50 p-4 text-sm font-semibold">
        <legend className="px-1 text-sm font-bold text-gray-900">
          {uploadDraft.replacesId ? "Stage replacement image" : "Upload new image"}
        </legend>

        <label className="block">
          Image file (JPEG, PNG, WebP · max 8 MB)
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="mt-1 block w-full text-xs font-normal"
            onChange={(e) => setPendingFile(e.target.files?.[0] ?? null)}
          />
        </label>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            Alt text
            <input
              type="text"
              className={inputClass}
              value={uploadDraft.altText}
              onChange={(e) => setUploadDraft((prev) => ({ ...prev, altText: e.target.value }))}
              placeholder="Describe the landmark and scene"
            />
          </label>
          <label className="block">
            Credit
            <input
              type="text"
              className={inputClass}
              value={uploadDraft.credit}
              onChange={(e) => setUploadDraft((prev) => ({ ...prev, credit: e.target.value }))}
              placeholder="Photographer or agency name"
            />
          </label>
          <label className="block">
            Usage permission
            <input
              type="text"
              className={inputClass}
              value={uploadDraft.usagePermission}
              onChange={(e) => setUploadDraft((prev) => ({ ...prev, usagePermission: e.target.value }))}
              placeholder="e.g. CC BY 4.0 or Licensed until 2027"
            />
          </label>
          <label className="block">
            Caption
            <input
              type="text"
              className={inputClass}
              value={uploadDraft.caption}
              onChange={(e) => setUploadDraft((prev) => ({ ...prev, caption: e.target.value }))}
              placeholder="Optional editorial caption"
            />
          </label>
        </div>

        <label className="flex items-center gap-2 text-xs font-medium text-gray-700">
          <input
            type="checkbox"
            checked={uploadDraft.isCover}
            onChange={(e) => setUploadDraft((prev) => ({ ...prev, isCover: e.target.checked }))}
          />
          Use as cover image when promoted
        </label>

        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => void handleUpload(false)} className={primaryButtonClass}>
            Stage upload
          </button>
          <button type="button" onClick={() => void handleUpload(true)} className={buttonClass}>
            Upload &amp; publish
          </button>
          {uploadDraft.replacesId && (
            <button
              type="button"
              onClick={() => setUploadDraft((prev) => ({ ...prev, replacesId: null }))}
              className={buttonClass}
            >
              Cancel replacement
            </button>
          )}
        </div>
      </fieldset>
    </section>
  );
}
