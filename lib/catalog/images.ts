/**
 * lib/catalog/images.ts
 *
 * Issue #555: Cover image and destination gallery validation, metadata stripping,
 * responsive variant generation, focal-point crop math, staged replacement,
 * gallery reordering, and cross-destination reference safety.
 */

import crypto from "node:crypto";

export const ALLOWED_IMAGE_MIMES = ["image/jpeg", "image/png", "image/webp"] as const;
export type AllowedImageMime = (typeof ALLOWED_IMAGE_MIMES)[number];

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MiB
export const REQUIRED_VARIANT_NAMES = ["thumb", "card", "detail"] as const;
export type VariantName = (typeof REQUIRED_VARIANT_NAMES)[number];

export const VARIANT_TARGET_WIDTHS: Readonly<Record<VariantName, number>> = {
  thumb: 320,
  card: 640,
  detail: 1600,
};

export const DEFAULT_COVER_FALLBACK_URL = "/images/destination-fallback.svg";
export const DEFAULT_FOCAL_POINT: FocalPoint = { x: 0.5, y: 0.5 };

export type CropPreset = "balanced" | "card-portrait" | "detail-landscape" | "custom";
export type ImageState = "staged" | "published" | "replaced" | "removed";

export interface FocalPoint {
  x: number; // 0..1 from left
  y: number; // 0..1 from top
}

export interface ImageDimensions {
  width: number;
  height: number;
}

export interface ImageVariant {
  name: VariantName;
  width: number;
  height: number;
  mimeType: AllowedImageMime;
  byteSize: number;
  sha256: string;
  storageKey: string;
  url: string;
}

export type ImageVariantMap = Record<VariantName, ImageVariant>;

export interface CatalogMediaAsset {
  id: string;
  sha256: string;
  storageKey: string;
  mimeType: AllowedImageMime;
  byteSize: number;
  width: number;
  height: number;
  metadataStripped: boolean;
  status: "staged" | "ready" | "failed" | "retired";
  variants: ImageVariantMap;
  createdBy: string;
  createdAt: string;
}

export interface DestinationGalleryImage {
  id: string;
  destinationId: string;
  assetId: string;
  replacesId?: string | null;
  position: number;
  isCover: boolean;
  focalPoint: FocalPoint;
  cropPreset: CropPreset;
  altText: string;
  credit: string;
  usagePermission: string;
  caption: string;
  state: ImageState;
  url: string;
  variants: ImageVariantMap;
  width: number;
  height: number;
  mimeType: AllowedImageMime;
  metadataStripped: boolean;
  createdBy?: string;
  createdAt?: string;
  updatedAt?: string;
}

export type CatalogImageErrorCode =
  | "EMPTY_OR_CORRUPT"
  | "UNSUPPORTED_FORMAT"
  | "EXTENSION_MISMATCH"
  | "FILE_TOO_LARGE"
  | "INTERRUPTED_UPLOAD"
  | "VARIANT_GENERATION_FAILED"
  | "INVALID_FOCAL_POINT"
  | "MISSING_METADATA"
  | "COVER_REQUIRED"
  | "ASSET_STILL_REFERENCED";

export const RECOVERY_STEPS: Readonly<Record<CatalogImageErrorCode, string>> = {
  EMPTY_OR_CORRUPT:
    "The file is empty or unreadable. Export a valid JPEG, PNG, or WebP image and upload it again. Your caption and credit are kept.",
  UNSUPPORTED_FORMAT:
    "Only JPEG, PNG, and WebP images are supported. Convert this file (GIF, SVG, HEIC, or PDF are rejected) and retry.",
  EXTENSION_MISMATCH:
    "The file extension does not match the actual file contents. Re-export the image with the matching extension (.jpg, .png, or .webp) and upload again.",
  FILE_TOO_LARGE:
    "This image exceeds the 8 MB limit. Resize or compress it below 8 MB and upload again. Your caption and credit are preserved.",
  INTERRUPTED_UPLOAD:
    "The upload was interrupted before completing. Your unsaved caption and metadata are still here—check your connection and retry the upload.",
  VARIANT_GENERATION_FAILED:
    "Required responsive variants (thumb, card, detail) could not be generated. The currently published image is preserved. Retry or upload a different file.",
  INVALID_FOCAL_POINT:
    "Select a focal point inside the image boundaries (X and Y between 0% and 100%).",
  MISSING_METADATA:
    "Provide alt text, credit, and usage permission for this image before publishing.",
  COVER_REQUIRED:
    "Removing the cover image requires choosing another cover from the gallery or confirming the default destination fallback.",
  ASSET_STILL_REFERENCED:
    "This file is still referenced by another published destination and was preserved.",
};

export class CatalogImageError extends Error {
  readonly code: CatalogImageErrorCode;
  readonly status: number;
  readonly recoveryStep: string;

  constructor(code: CatalogImageErrorCode, message: string, status = 400, recoveryStep?: string) {
    super(message);
    this.name = "CatalogImageError";
    this.code = code;
    this.status = status;
    this.recoveryStep = recoveryStep ?? RECOVERY_STEPS[code];
  }
}

const MIME_EXTENSIONS: Readonly<Record<AllowedImageMime, readonly string[]>> = {
  "image/jpeg": [".jpg", ".jpeg"],
  "image/png": [".png"],
  "image/webp": [".webp"],
};

const EXTENSION_TO_MIME: Readonly<Record<string, AllowedImageMime>> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

export function sha256Hex(bytes: Uint8Array): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

/**
 * Extracts lowercase extension including leading dot, e.g. ".jpg".
 */
export function getFileExtension(filename: string): string {
  const clean = filename.trim().split("?")[0].split("#")[0];
  const lastDot = clean.lastIndexOf(".");
  if (lastDot < 0) return "";
  return clean.slice(lastDot).toLowerCase();
}

/**
 * Detects real image MIME type strictly from file magic bytes (never trusts client headers/extension).
 */
export function detectImageMime(bytes: Uint8Array): AllowedImageMime | null {
  if (bytes.byteLength < 12) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }

  // WebP: RIFF <size:4> WEBP
  if (
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  ) {
    return "image/webp";
  }

  return null;
}

/**
 * Verifies the filename extension agrees with the detected binary format.
 */
export function extensionMatchesMime(filename: string, detectedMime: AllowedImageMime): boolean {
  const ext = getFileExtension(filename);
  if (!ext) return false;
  return MIME_EXTENSIONS[detectedMime].includes(ext);
}

function readUInt16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readUInt24LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}

function readUInt32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) >>> 0) +
    (bytes[offset + 1] << 16) +
    (bytes[offset + 2] << 8) +
    bytes[offset + 3]
  );
}

function readUInt32LE(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset] +
    (bytes[offset + 1] << 8) +
    (bytes[offset + 2] << 16) +
    ((bytes[offset + 3] << 24) >>> 0)
  );
}

function writeUInt32LE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >>> 8) & 0xff;
  target[offset + 2] = (value >>> 16) & 0xff;
  target[offset + 3] = (value >>> 24) & 0xff;
}

function concatUint8Arrays(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function asciiAt(bytes: Uint8Array, offset: number, len: number): string {
  let s = "";
  for (let i = 0; i < len && offset + i < bytes.byteLength; i++) {
    s += String.fromCharCode(bytes[offset + i]);
  }
  return s;
}

/**
 * Extracts image width and height directly from binary headers (no native deps).
 */
export function readImageDimensions(
  bytes: Uint8Array,
  mime: AllowedImageMime,
): ImageDimensions | null {
  if (mime === "image/png") {
    if (bytes.byteLength < 24) return null;
    if (asciiAt(bytes, 12, 4) !== "IHDR") return null;
    const width = readUInt32BE(bytes, 16);
    const height = readUInt32BE(bytes, 20);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  if (mime === "image/jpeg") {
    let offset = 2;
    while (offset + 4 <= bytes.byteLength) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      while (offset < bytes.byteLength && bytes[offset] === 0xff) offset += 1;
      if (offset >= bytes.byteLength) break;
      const marker = bytes[offset];
      offset += 1;

      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue;
      }
      if (offset + 2 > bytes.byteLength) break;
      const length = readUInt16BE(bytes, offset);
      if (length < 2 || offset + length > bytes.byteLength) break;

      // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15 contain image dimensions
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && offset + 7 <= bytes.byteLength) {
        const height = readUInt16BE(bytes, offset + 3);
        const width = readUInt16BE(bytes, offset + 5);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      offset += length;
    }
    return null;
  }

  if (mime === "image/webp") {
    let offset = 12;
    while (offset + 8 <= bytes.byteLength) {
      const chunkId = asciiAt(bytes, offset, 4);
      const chunkSize = readUInt32LE(bytes, offset + 4);
      const dataStart = offset + 8;
      if (dataStart + chunkSize > bytes.byteLength) break;

      if (chunkId === "VP8X" && chunkSize >= 10) {
        const width = 1 + readUInt24LE(bytes, dataStart + 4);
        const height = 1 + readUInt24LE(bytes, dataStart + 7);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      if (chunkId === "VP8 " && chunkSize >= 10) {
        const width = (bytes[dataStart + 6] | (bytes[dataStart + 7] << 8)) & 0x3fff;
        const height = (bytes[dataStart + 8] | (bytes[dataStart + 9] << 8)) & 0x3fff;
        return width > 0 && height > 0 ? { width, height } : null;
      }
      if (chunkId === "VP8L" && chunkSize >= 5 && bytes[dataStart] === 0x2f) {
        const bits = readUInt32LE(bytes, dataStart + 1);
        const width = (bits & 0x3fff) + 1;
        const height = ((bits >>> 14) & 0x3fff) + 1;
        return width > 0 && height > 0 ? { width, height } : null;
      }

      offset = dataStart + chunkSize + (chunkSize % 2);
    }
    return null;
  }

  return null;
}

export interface StripMetadataResult {
  bytes: Uint8Array;
  strippedSegments: string[];
  hadLocationMetadata: boolean;
}

/**
 * Strips EXIF/GPS/XMP/IPTC/comment metadata segments from JPEG, PNG, and WebP
 * so no user location or device metadata ships to public destination galleries.
 */
export function stripLocationMetadata(
  bytes: Uint8Array,
  mime: AllowedImageMime,
): StripMetadataResult {
  const strippedSegments: string[] = [];
  let hadLocationMetadata = false;

  if (mime === "image/jpeg") {
    const parts: Uint8Array[] = [bytes.subarray(0, 2)]; // SOI FF D8
    let offset = 2;

    while (offset < bytes.byteLength) {
      if (bytes[offset] !== 0xff) {
        parts.push(bytes.subarray(offset));
        break;
      }
      const markerStart = offset;
      while (offset < bytes.byteLength && bytes[offset] === 0xff) offset += 1;
      if (offset >= bytes.byteLength) break;
      const marker = bytes[offset];
      offset += 1;

      // SOS (Start of Scan): copy remainder of entropy-coded stream untouched.
      if (marker === 0xda) {
        parts.push(bytes.subarray(markerStart));
        break;
      }
      // EOI or standalone markers
      if (marker === 0xd9) {
        parts.push(bytes.subarray(markerStart, offset));
        break;
      }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        parts.push(bytes.subarray(markerStart, offset));
        continue;
      }

      if (offset + 2 > bytes.byteLength) {
        parts.push(bytes.subarray(markerStart));
        break;
      }
      const length = readUInt16BE(bytes, offset);
      const segEnd = offset + length;
      if (length < 2 || segEnd > bytes.byteLength) {
        parts.push(bytes.subarray(markerStart));
        break;
      }

      const payload = bytes.subarray(offset + 2, segEnd);
      // APP1 (0xE1: EXIF / XMP / GPS), APP13 (0xED: IPTC), COM (0xFE: comments)
      if (marker === 0xe1) {
        const header = asciiAt(payload, 0, Math.min(payload.byteLength, 32));
        if (header.startsWith("Exif") || header.includes("GPS") || header.includes("ns.adobe.com/xap")) {
          hadLocationMetadata = true;
        }
        strippedSegments.push("APP1");
        offset = segEnd;
        continue;
      }
      if (marker === 0xed) {
        strippedSegments.push("APP13");
        hadLocationMetadata = true;
        offset = segEnd;
        continue;
      }
      if (marker === 0xfe) {
        strippedSegments.push("COM");
        offset = segEnd;
        continue;
      }

      parts.push(bytes.subarray(markerStart, segEnd));
      offset = segEnd;
    }

    return {
      bytes: strippedSegments.length > 0 ? concatUint8Arrays(parts) : bytes,
      strippedSegments,
      hadLocationMetadata,
    };
  }

  if (mime === "image/png") {
    const parts: Uint8Array[] = [bytes.subarray(0, 8)]; // PNG signature
    let offset = 8;
    const dropChunks = new Set(["eXIf", "tEXt", "iTXt", "zTXt", "tIME"]);

    while (offset + 12 <= bytes.byteLength) {
      const length = readUInt32BE(bytes, offset);
      const chunkType = asciiAt(bytes, offset + 4, 4);
      const chunkEnd = offset + 12 + length;
      if (chunkEnd > bytes.byteLength) {
        parts.push(bytes.subarray(offset));
        break;
      }

      if (dropChunks.has(chunkType)) {
        strippedSegments.push(chunkType);
        if (chunkType === "eXIf" || chunkType === "iTXt") {
          hadLocationMetadata = true;
        }
        offset = chunkEnd;
        continue;
      }

      parts.push(bytes.subarray(offset, chunkEnd));
      offset = chunkEnd;
      if (chunkType === "IEND") break;
    }

    return {
      bytes: strippedSegments.length > 0 ? concatUint8Arrays(parts) : bytes,
      strippedSegments,
      hadLocationMetadata,
    };
  }

  if (mime === "image/webp") {
    const parts: Uint8Array[] = [];
    let offset = 12;
    const dropChunks = new Set(["EXIF", "XMP "]);

    while (offset + 8 <= bytes.byteLength) {
      const chunkId = asciiAt(bytes, offset, 4);
      const chunkSize = readUInt32LE(bytes, offset + 4);
      const paddedSize = chunkSize + (chunkSize % 2);
      const chunkEnd = offset + 8 + paddedSize;
      if (offset + 8 + chunkSize > bytes.byteLength) {
        parts.push(bytes.subarray(offset));
        break;
      }

      if (dropChunks.has(chunkId)) {
        strippedSegments.push(chunkId.trim());
        hadLocationMetadata = true;
        offset = chunkEnd;
        continue;
      }

      parts.push(bytes.subarray(offset, Math.min(chunkEnd, bytes.byteLength)));
      offset = chunkEnd;
    }

    if (strippedSegments.length === 0) {
      return { bytes, strippedSegments, hadLocationMetadata };
    }

    const body = concatUint8Arrays(parts);
    const header = new Uint8Array(12);
    header.set(bytes.subarray(0, 12), 0);
    // Update RIFF payload length (file size - 8)
    writeUInt32LE(header, 4, 4 + body.byteLength);
    return {
      bytes: concatUint8Arrays([header, body]),
      strippedSegments,
      hadLocationMetadata,
    };
  }

  return { bytes, strippedSegments, hadLocationMetadata };
}

export interface ValidatedUpload {
  bytes: Uint8Array;
  mimeType: AllowedImageMime;
  byteSize: number;
  sha256: string;
  width: number;
  height: number;
  metadataStripped: boolean;
  strippedSegments: string[];
  hadLocationMetadata: boolean;
}

/**
 * Validates an uploaded image file's size, binary contents, extension agreement,
 * and dimensions, then strips EXIF/GPS/XMP/location metadata.
 */
export function validateCatalogImageUpload(input: {
  bytes: Uint8Array;
  filename: string;
  declaredMime?: string | null;
  expectedByteLength?: number | null;
  maxBytes?: number;
}): ValidatedUpload {
  const maxBytes = input.maxBytes ?? MAX_IMAGE_BYTES;

  if (!input.bytes || input.bytes.byteLength === 0) {
    throw new CatalogImageError("EMPTY_OR_CORRUPT", "Uploaded image file is empty.", 400);
  }

  // Detect interrupted/truncated uploads when caller declared an expected Content-Length / size
  if (
    typeof input.expectedByteLength === "number" &&
    input.expectedByteLength > 0 &&
    input.bytes.byteLength < input.expectedByteLength
  ) {
    throw new CatalogImageError(
      "INTERRUPTED_UPLOAD",
      `Upload interrupted: received ${input.bytes.byteLength} of ${input.expectedByteLength} bytes.`,
      400,
    );
  }

  if (input.bytes.byteLength > maxBytes) {
    throw new CatalogImageError(
      "FILE_TOO_LARGE",
      `Image exceeds maximum size of ${Math.round(maxBytes / (1024 * 1024))} MB.`,
      413,
    );
  }

  const detectedMime = detectImageMime(input.bytes);
  if (!detectedMime) {
    throw new CatalogImageError(
      "UNSUPPORTED_FORMAT",
      "File content is not a supported image format (JPEG, PNG, or WebP).",
      415,
    );
  }

  const ext = getFileExtension(input.filename);
  if (ext && EXTENSION_TO_MIME[ext] && EXTENSION_TO_MIME[ext] !== detectedMime) {
    throw new CatalogImageError(
      "EXTENSION_MISMATCH",
      `File extension "${ext}" disagrees with detected content type "${detectedMime}".`,
      422,
    );
  }
  if (!extensionMatchesMime(input.filename, detectedMime)) {
    throw new CatalogImageError(
      "EXTENSION_MISMATCH",
      `File "${input.filename}" must use an extension matching "${detectedMime}".`,
      422,
    );
  }

  const stripped = stripLocationMetadata(input.bytes, detectedMime);
  const dimensions = readImageDimensions(stripped.bytes, detectedMime);
  if (!dimensions) {
    throw new CatalogImageError(
      "EMPTY_OR_CORRUPT",
      "Unable to read valid image dimensions from file contents.",
      400,
    );
  }

  return {
    bytes: stripped.bytes,
    mimeType: detectedMime,
    byteSize: stripped.bytes.byteLength,
    sha256: sha256Hex(stripped.bytes),
    width: dimensions.width,
    height: dimensions.height,
    metadataStripped: true,
    strippedSegments: stripped.strippedSegments,
    hadLocationMetadata: stripped.hadLocationMetadata,
  };
}

export type VariantEncoder = (
  sourceBytes: Uint8Array,
  variant: VariantName,
  target: ImageDimensions,
  mimeType: AllowedImageMime,
) => Promise<{ bytes: Uint8Array; width: number; height: number }>;

/**
 * Generates responsive variant descriptors (`thumb`, `card`, `detail`) while
 * preserving aspect ratio and never upscaling past source width.
 */
export async function generateResponsiveVariants(
  upload: ValidatedUpload,
  options: {
    publicBasePath?: string;
    encoder?: VariantEncoder;
  } = {},
): Promise<ImageVariantMap> {
  const basePath = (options.publicBasePath ?? "/media/catalog").replace(/\/+$/, "");
  const ext = MIME_EXTENSIONS[upload.mimeType][0];
  const result = {} as ImageVariantMap;

  for (const name of REQUIRED_VARIANT_NAMES) {
    const maxW = VARIANT_TARGET_WIDTHS[name];
    const width = Math.min(upload.width, maxW);
    const height = Math.max(1, Math.round((upload.height * width) / upload.width));

    try {
      const encoded = options.encoder
        ? await options.encoder(upload.bytes, name, { width, height }, upload.mimeType)
        : { bytes: upload.bytes, width, height };

      const digest = sha256Hex(encoded.bytes);
      const storageKey = `catalog/${upload.sha256}/${name}${ext}`;
      result[name] = {
        name,
        width: encoded.width,
        height: encoded.height,
        mimeType: upload.mimeType,
        byteSize: encoded.bytes.byteLength,
        sha256: digest,
        storageKey,
        url: `${basePath}/${upload.sha256}/${name}${ext}`,
      };
    } catch (error) {
      const detail = error instanceof Error ? error.message : "unknown encoder error";
      throw new CatalogImageError(
        "VARIANT_GENERATION_FAILED",
        `Failed to generate "${name}" variant: ${detail}`,
        500,
      );
    }
  }

  validateVariantMap(result);
  return result;
}

/**
 * Ensures every required responsive variant (`thumb`, `card`, `detail`) exists
 * with positive dimensions, storage key, and checksum before promotion.
 */
export function validateVariantMap(variants: Partial<Record<string, ImageVariant>>): boolean {
  for (const name of REQUIRED_VARIANT_NAMES) {
    const v = variants[name];
    if (
      !v ||
      v.width <= 0 ||
      v.height <= 0 ||
      !v.storageKey ||
      !v.url ||
      !/^[0-9a-f]{64}$/.test(v.sha256) ||
      v.byteSize <= 0
    ) {
      throw new CatalogImageError(
        "VARIANT_GENERATION_FAILED",
        `Required variant "${name}" is missing or invalid.`,
        500,
      );
    }
  }
  return true;
}

/**
 * Validates and clamps a focal point into [0, 1].
 */
export function validateFocalPoint(point: unknown): FocalPoint {
  if (!point || typeof point !== "object") {
    throw new CatalogImageError("INVALID_FOCAL_POINT", "Focal point must provide numeric x and y coordinates.", 400);
  }
  const { x, y } = point as { x?: unknown; y?: unknown };
  if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) {
    throw new CatalogImageError("INVALID_FOCAL_POINT", "Focal point coordinates must be finite numbers.", 400);
  }
  if (x < 0 || x > 1 || y < 0 || y > 1) {
    throw new CatalogImageError("INVALID_FOCAL_POINT", "Focal point coordinates must be between 0 and 1.", 400);
  }
  return {
    x: Math.round(x * 1000) / 1000,
    y: Math.round(y * 1000) / 1000,
  };
}

export function focalPointToObjectPosition(point: FocalPoint): string {
  const xPct = Math.round(Math.max(0, Math.min(1, point.x)) * 1000) / 10;
  const yPct = Math.round(Math.max(0, Math.min(1, point.y)) * 1000) / 10;
  return `${xPct}% ${yPct}%`;
}

/**
 * Computes the normalized visible crop rectangle for a given target aspect ratio
 * centered around the editor's chosen focal point.
 */
export function computeCropBox(
  imageWidth: number,
  imageHeight: number,
  targetAspect: number,
  focalPoint: FocalPoint,
): { x: number; y: number; width: number; height: number } {
  const imgAspect = imageWidth / Math.max(1, imageHeight);
  let width = 1;
  let height = 1;
  if (imgAspect > targetAspect) {
    width = targetAspect / imgAspect;
  } else {
    height = imgAspect / targetAspect;
  }
  const x = Math.max(0, Math.min(1 - width, focalPoint.x - width / 2));
  const y = Math.max(0, Math.min(1 - height, focalPoint.y - height / 2));
  return { x, y, width, height };
}

/**
 * Reorders gallery items strictly by image ID while preserving each image's
 * original credit, usage permission, alt text, caption, focal point, and cover flag.
 */
export function reorderGallery(
  items: DestinationGalleryImage[],
  orderedIds: string[],
): DestinationGalleryImage[] {
  const active = items.filter((item) => item.state === "published" || item.state === "staged");
  const byId = new Map(active.map((item) => [item.id, item]));
  const seen = new Set<string>();
  const reordered: DestinationGalleryImage[] = [];

  for (const id of orderedIds) {
    const item = byId.get(id);
    if (item && !seen.has(id)) {
      seen.add(id);
      reordered.push({ ...item, position: reordered.length });
    }
  }

  for (const item of active) {
    if (!seen.has(item.id)) {
      reordered.push({ ...item, position: reordered.length });
    }
  }

  return reordered;
}

/**
 * Resolves the active cover image for a destination, returning the agreed fallback
 * when no published cover is present.
 */
export function resolveCoverImage(
  items: DestinationGalleryImage[],
  options: { destinationName?: string; fallbackUrl?: string } = {},
): { isFallback: boolean; url: string; altText: string; image: DestinationGalleryImage | null } {
  const published = items.filter((item) => item.state === "published");
  const cover = published.find((item) => item.isCover) ?? null;
  if (cover) {
    return {
      isFallback: false,
      url: cover.variants?.detail?.url || cover.url,
      altText: cover.altText,
      image: cover,
    };
  }
  return {
    isFallback: true,
    url: options.fallbackUrl ?? DEFAULT_COVER_FALLBACK_URL,
    altText: options.destinationName
      ? `${options.destinationName} placeholder image`
      : "Destination placeholder image",
    image: null,
  };
}

/**
 * Checks whether an underlying media asset can safely be deleted or retired.
 * An asset still referenced by any other staged or published destination must
 * NEVER be removed.
 */
export function canDeleteAsset(
  assetId: string,
  allImages: Pick<DestinationGalleryImage, "assetId" | "destinationId" | "state">[],
  excludingDestinationId?: string,
): { allowed: boolean; referencingDestinationIds: string[] } {
  const refs = new Set<string>();
  for (const img of allImages) {
    if (img.assetId !== assetId) continue;
    if (img.state !== "staged" && img.state !== "published") continue;
    if (excludingDestinationId && img.destinationId === excludingDestinationId) continue;
    refs.add(img.destinationId);
  }
  return {
    allowed: refs.size === 0,
    referencingDestinationIds: Array.from(refs),
  };
}

/**
 * Promotes a staged replacement atomically only if its variants are valid,
 * marking the prior published image as `replaced` and keeping it untouched on failure.
 */
export function promoteStagedReplacement(
  items: DestinationGalleryImage[],
  stagedImageId: string,
): DestinationGalleryImage[] {
  const staged = items.find((i) => i.id === stagedImageId && i.state === "staged");
  if (!staged) {
    throw new CatalogImageError("VARIANT_GENERATION_FAILED", "Staged image not found for promotion.", 404);
  }
  validateVariantMap(staged.variants);

  return items.map((item) => {
    if (item.id === staged.id) {
      return { ...item, state: "published" as const };
    }
    if (staged.replacesId && item.id === staged.replacesId && item.state === "published") {
      return { ...item, state: "replaced" as const, isCover: false };
    }
    if (staged.isCover && item.id !== staged.id && item.state === "published" && item.isCover) {
      return { ...item, isCover: false };
    }
    return item;
  });
}

/**
 * Validates required accessibility & licensing metadata before publishing.
 */
export function validateImageMetadataForPublish(meta: {
  altText?: string;
  credit?: string;
  usagePermission?: string;
}): void {
  if (!meta.altText?.trim() || !meta.credit?.trim() || !meta.usagePermission?.trim()) {
    throw new CatalogImageError(
      "MISSING_METADATA",
      "Alt text, credit, and usage permission are required before publishing.",
      422,
    );
  }
}
