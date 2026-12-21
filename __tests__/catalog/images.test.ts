import {
  CatalogImageError,
  DEFAULT_COVER_FALLBACK_URL,
  MAX_IMAGE_BYTES,
  canDeleteAsset,
  computeCropBox,
  detectImageMime,
  focalPointToObjectPosition,
  generateResponsiveVariants,
  promoteStagedReplacement,
  readImageDimensions,
  reorderGallery,
  resolveCoverImage,
  stripLocationMetadata,
  validateCatalogImageUpload,
  validateFocalPoint,
  type DestinationGalleryImage,
} from "@/lib/catalog/images";
import { DELETE, GET, PATCH, POST } from "@/app/api/manage/destinations/[id]/images/route";
import { signWalletSession } from "@/lib/supabase/serverAuth";
import { createServiceRoleClient } from "@/lib/supabase/server";

jest.mock("@/lib/config/serverEnv", () => ({
  serverEnv: { destinationEditors: "ALICE", destinationPublishers: "PUBLISHER" },
}));
jest.mock("@/lib/supabase/server", () => ({ createServiceRoleClient: jest.fn() }));

// Build minimal valid binary fixtures in-memory
function makePngBytes(width: number, height: number, extraChunks: { type: string; data: Uint8Array }[] = []): Uint8Array {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    // CRC omitted/zeroed for parser unit fixture
    return out;
  };
  const ihdr = new Uint8Array(13);
  const ihdrDv = new DataView(ihdr.buffer);
  ihdrDv.setUint32(0, width, false);
  ihdrDv.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 2;

  const chunks = [
    new Uint8Array(sig),
    chunk("IHDR", ihdr),
    ...extraChunks.map((c) => chunk(c.type, c.data)),
    chunk("IEND", new Uint8Array(0)),
  ];
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function makeJpegBytes(width: number, height: number, withExifGps = false): Uint8Array {
  const parts: number[] = [0xff, 0xd8]; // SOI
  if (withExifGps) {
    const payload = Array.from(Buffer.from("Exif\0\0GPS_LAT_40_LON_-74", "ascii"));
    const len = payload.length + 2;
    parts.push(0xff, 0xe1, (len >>> 8) & 0xff, len & 0xff, ...payload);
  }
  // SOF0 marker with dimensions
  const sofLen = 11;
  parts.push(
    0xff, 0xc0, (sofLen >>> 8) & 0xff, sofLen & 0xff,
    8,
    (height >>> 8) & 0xff, height & 0xff,
    (width >>> 8) & 0xff, width & 0xff,
    1, 1, 0x11, 0,
  );
  // SOS + minimal scan + EOI
  parts.push(0xff, 0xda, 0x00, 0x03, 0x00, 0x00, 0xff, 0xd9);
  return new Uint8Array(parts);
}

function makeWebpBytes(width: number, height: number, withExif = false): Uint8Array {
  const enc = (s: string) => Array.from(Buffer.from(s, "ascii"));
  const u32le = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
  const u24le = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff];

  const body: number[] = [];
  // VP8X chunk
  body.push(...enc("VP8X"), ...u32le(10), 0, 0, 0, 0, ...u24le(width - 1), ...u24le(height - 1));
  if (withExif) {
    const exif = enc("ExifGPS1");
    body.push(...enc("EXIF"), ...u32le(exif.length), ...exif);
  }
  return new Uint8Array([...enc("RIFF"), ...u32le(4 + body.length), ...enc("WEBP"), ...body]);
}

function sampleImage(overrides: Partial<DestinationGalleryImage> = {}): DestinationGalleryImage {
  const hash = "a".repeat(64);
  return {
    id: overrides.id ?? "img-1",
    destinationId: overrides.destinationId ?? "11111111-1111-1111-1111-111111111111",
    assetId: overrides.assetId ?? "asset-1",
    position: overrides.position ?? 0,
    isCover: overrides.isCover ?? false,
    focalPoint: overrides.focalPoint ?? { x: 0.5, y: 0.5 },
    cropPreset: overrides.cropPreset ?? "balanced",
    altText: overrides.altText ?? "Harbor skyline at dusk",
    credit: overrides.credit ?? "Ada Lovelace",
    usagePermission: overrides.usagePermission ?? "CC BY 4.0",
    caption: overrides.caption ?? "View from the promenade",
    state: overrides.state ?? "published",
    url: overrides.url ?? `/media/catalog/${hash}/detail.jpg`,
    variants: overrides.variants ?? {
      thumb: { name: "thumb", width: 320, height: 180, mimeType: "image/jpeg", byteSize: 100, sha256: hash, storageKey: `catalog/${hash}/thumb.jpg`, url: `/media/catalog/${hash}/thumb.jpg` },
      card: { name: "card", width: 640, height: 360, mimeType: "image/jpeg", byteSize: 200, sha256: hash, storageKey: `catalog/${hash}/card.jpg`, url: `/media/catalog/${hash}/card.jpg` },
      detail: { name: "detail", width: 1600, height: 900, mimeType: "image/jpeg", byteSize: 400, sha256: hash, storageKey: `catalog/${hash}/detail.jpg`, url: `/media/catalog/${hash}/detail.jpg` },
    },
    width: 1600,
    height: 900,
    mimeType: "image/jpeg",
    metadataStripped: true,
    ...overrides,
  };
}

describe("Catalog image validation & metadata stripping (#555)", () => {
  it("detects JPEG, PNG, and WebP from magic bytes and reads dimensions", () => {
    const jpg = makeJpegBytes(1920, 1080);
    const png = makePngBytes(1200, 800);
    const webp = makeWebpBytes(1600, 900);

    expect(detectImageMime(jpg)).toBe("image/jpeg");
    expect(readImageDimensions(jpg, "image/jpeg")).toEqual({ width: 1920, height: 1080 });

    expect(detectImageMime(png)).toBe("image/png");
    expect(readImageDimensions(png, "image/png")).toEqual({ width: 1200, height: 800 });

    expect(detectImageMime(webp)).toBe("image/webp");
    expect(readImageDimensions(webp, "image/webp")).toEqual({ width: 1600, height: 900 });
  });

  it("strips GPS/EXIF/XMP metadata from JPEG, PNG, and WebP", () => {
    const jpgWithGps = makeJpegBytes(1200, 800, true);
    const jpgClean = stripLocationMetadata(jpgWithGps, "image/jpeg");
    expect(jpgClean.hadLocationMetadata).toBe(true);
    expect(jpgClean.strippedSegments).toContain("APP1");
    expect(Buffer.from(jpgClean.bytes).includes(Buffer.from("GPS_LAT"))).toBe(false);

    const pngWithExif = makePngBytes(800, 600, [{ type: "eXIf", data: Buffer.from("GPS_DATA") }]);
    const pngClean = stripLocationMetadata(pngWithExif, "image/png");
    expect(pngClean.hadLocationMetadata).toBe(true);
    expect(pngClean.strippedSegments).toContain("eXIf");
    expect(Buffer.from(pngClean.bytes).includes(Buffer.from("GPS_DATA"))).toBe(false);

    const webpWithExif = makeWebpBytes(1000, 500, true);
    const webpClean = stripLocationMetadata(webpWithExif, "image/webp");
    expect(webpClean.hadLocationMetadata).toBe(true);
    expect(webpClean.strippedSegments).toContain("EXIF");
    expect(Buffer.from(webpClean.bytes).includes(Buffer.from("ExifGPS1"))).toBe(false);
    expect(readImageDimensions(webpClean.bytes, "image/webp")).toEqual({ width: 1000, height: 500 });
  });

  it("rejects an unsupported image format with a specific recovery step", () => {
    const gifBytes = Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00;", "binary");
    expect(() =>
      validateCatalogImageUpload({ bytes: gifBytes, filename: "anim.gif" }),
    ).toThrow(CatalogImageError);

    try {
      validateCatalogImageUpload({ bytes: gifBytes, filename: "anim.gif" });
    } catch (err) {
      const e = err as CatalogImageError;
      expect(e.code).toBe("UNSUPPORTED_FORMAT");
      expect(e.status).toBe(415);
      expect(e.recoveryStep).toMatch(/JPEG, PNG, and WebP/i);
    }
  });

  it("rejects a file whose extension disagrees with its contents", () => {
    const pngBytes = makePngBytes(800, 600);
    try {
      validateCatalogImageUpload({ bytes: pngBytes, filename: "disguised.jpg" });
      throw new Error("Expected EXTENSION_MISMATCH");
    } catch (err) {
      const e = err as CatalogImageError;
      expect(e.code).toBe("EXTENSION_MISMATCH");
      expect(e.status).toBe(422);
      expect(e.recoveryStep).toMatch(/extension/i);
    }
  });

  it("rejects an interrupted/truncated upload and preserves recovery guidance", () => {
    const partial = makeJpegBytes(1200, 800);
    try {
      validateCatalogImageUpload({
        bytes: partial,
        filename: "harbor.jpg",
        expectedByteLength: partial.byteLength + 5000,
      });
      throw new Error("Expected INTERRUPTED_UPLOAD");
    } catch (err) {
      const e = err as CatalogImageError;
      expect(e.code).toBe("INTERRUPTED_UPLOAD");
      expect(e.recoveryStep).toMatch(/unsaved caption/i);
    }
  });

  it("rejects files exceeding MAX_IMAGE_BYTES", () => {
    const oversized = new Uint8Array(MAX_IMAGE_BYTES + 1);
    oversized.set(makeJpegBytes(100, 100), 0);
    try {
      validateCatalogImageUpload({ bytes: oversized, filename: "huge.jpg" });
      throw new Error("Expected FILE_TOO_LARGE");
    } catch (err) {
      const e = err as CatalogImageError;
      expect(e.code).toBe("FILE_TOO_LARGE");
      expect(e.status).toBe(413);
    }
  });
});

describe("Responsive variants, staging, focal point, and gallery safety (#555)", () => {
  it("generates thumb, card, and detail variants preserving aspect ratio", async () => {
    const upload = validateCatalogImageUpload({
      bytes: makeJpegBytes(2000, 1000, true),
      filename: "vista.jpg",
    });
    const variants = await generateResponsiveVariants(upload);
    expect(variants.thumb).toMatchObject({ width: 320, height: 160 });
    expect(variants.card).toMatchObject({ width: 640, height: 320 });
    expect(variants.detail).toMatchObject({ width: 1600, height: 800 });
  });

  it("throws VARIANT_GENERATION_FAILED when encoder fails so published image stays untouched", async () => {
    const upload = validateCatalogImageUpload({
      bytes: makeJpegBytes(1600, 900),
      filename: "cliff.jpg",
    });
    await expect(
      generateResponsiveVariants(upload, {
        encoder: async (_b, variant) => {
          if (variant === "card") throw new Error("encoder crashed");
          return { bytes: upload.bytes, width: 320, height: 180 };
        },
      }),
    ).rejects.toMatchObject({ code: "VARIANT_GENERATION_FAILED" });
  });

  it("validates focal point and computes different crop boxes for wide detail vs narrow card", () => {
    const focal = validateFocalPoint({ x: 0.85, y: 0.25 });
    expect(focalPointToObjectPosition(focal)).toBe("85% 25%");

    const detailBox = computeCropBox(2000, 1000, 16 / 9, focal);
    const cardBox = computeCropBox(2000, 1000, 3 / 4, focal);
    expect(cardBox.width).toBeLessThan(detailBox.width);
    expect(cardBox.x).toBeGreaterThan(detailBox.x);
  });

  it("keeps original credit, usage permission, and alt text bound to each image when reordered", () => {
    const imgA = sampleImage({ id: "a", position: 0, credit: "Photographer A", usagePermission: "Licensed A", altText: "Arch A", isCover: true });
    const imgB = sampleImage({ id: "b", position: 1, credit: "Photographer B", usagePermission: "CC0", altText: "Bridge B" });
    const reordered = reorderGallery([imgA, imgB], ["b", "a"]);

    expect(reordered[0]).toMatchObject({ id: "b", position: 0, credit: "Photographer B", usagePermission: "CC0", altText: "Bridge B" });
    expect(reordered[1]).toMatchObject({ id: "a", position: 1, credit: "Photographer A", usagePermission: "Licensed A", altText: "Arch A", isCover: true });
  });

  it("promotes a staged replacement atomically and falls back cleanly when cover is removed", () => {
    const live = sampleImage({ id: "live", isCover: true, state: "published" });
    const staged = sampleImage({ id: "staged", replacesId: "live", isCover: true, state: "staged" });
    const after = promoteStagedReplacement([live, staged], "staged");

    expect(after.find((i) => i.id === "live")).toMatchObject({ state: "replaced", isCover: false });
    expect(after.find((i) => i.id === "staged")).toMatchObject({ state: "published", isCover: true });

    const fallback = resolveCoverImage([], { destinationName: "Kyoto" });
    expect(fallback.isFallback).toBe(true);
    expect(fallback.url).toBe(DEFAULT_COVER_FALLBACK_URL);
  });

  it("refuses to delete an asset still referenced by another published destination", () => {
    const refs = [
      { assetId: "shared-asset", destinationId: "dest-1", state: "published" as const },
      { assetId: "shared-asset", destinationId: "dest-2", state: "published" as const },
    ];
    const safety = canDeleteAsset("shared-asset", refs, "dest-1");
    expect(safety.allowed).toBe(false);
    expect(safety.referencingDestinationIds).toEqual(["dest-2"]);
  });
});

describe("API /api/manage/destinations/[id]/images (#555)", () => {
  const destId = "11111111-1111-1111-1111-111111111111";
  const authHeader = () => ({ Authorization: `Bearer ${signWalletSession("ALICE")}` });

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it("rejects anonymous and non-staff callers", async () => {
    const ctx = { params: Promise.resolve({ id: destId }) };
    expect((await GET(new Request(`https://example.com/api/manage/destinations/${destId}/images`), ctx)).status).toBe(401);
    expect(
      (await GET(new Request(`https://example.com/api/manage/destinations/${destId}/images`, {
        headers: { Authorization: `Bearer ${signWalletSession("VISITOR")}` },
      }), ctx)).status,
    ).toBe(403);
    expect(createServiceRoleClient).not.toHaveBeenCalled();
  });

  it("preserves an asset still referenced by another destination during DELETE", async () => {
    const retiredAssets: string[] = [];
    const targetRow = {
      id: "img-1",
      destination_id: destId,
      asset_id: "shared-asset",
      position: 0,
      is_cover: false,
      state: "published",
      alt_text: "Bay",
      credit: "Photographer",
      usage_permission: "CC BY 4.0",
      caption: "",
      focal_x: 0.5,
      focal_y: 0.5,
      catalog_media_assets: { width: 1200, height: 800, mime_type: "image/jpeg", variants: {} },
    };

    const mockDb = {
      from(table: string) {
        if (table === "catalog_destination_images") {
          return {
            select(cols: string) {
              if (cols.includes("catalog_media_assets")) {
                return {
                  eq: () => ({
                    in: () => ({
                      order: async () => ({ data: [targetRow], error: null }),
                    }),
                  }),
                };
              }
              return {
                eq: () => ({
                  in: async () => ({
                    data: [{ asset_id: "shared-asset", destination_id: "22222222-2222-2222-2222-222222222222", state: "published" }],
                    error: null,
                  }),
                }),
              };
            },
            update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
          };
        }
        return {
          update: () => ({
            eq: (col: string, val: string) => {
              retiredAssets.push(`${col}:${val}`);
              return Promise.resolve({ error: null });
            },
          }),
        };
      },
    };
    jest.mocked(createServiceRoleClient).mockReturnValue(mockDb as unknown as ReturnType<typeof createServiceRoleClient>);

    const res = await DELETE(
      new Request(`https://example.com/api/manage/destinations/${destId}/images?imageId=img-1`, {
        method: "DELETE",
        headers: authHeader(),
      }),
      { params: Promise.resolve({ id: destId }) },
    );

    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.assetRetired).toBe(false);
    expect(body.assetPreservedForDestinations).toEqual(["22222222-2222-2222-2222-222222222222"]);
    expect(retiredAssets).toHaveLength(0);
  });

  it("requires another cover or fallback confirmation when removing the active cover", async () => {
    const coverRow = {
      id: "cover-1",
      destination_id: destId,
      asset_id: "asset-cover",
      position: 0,
      is_cover: true,
      state: "published",
      alt_text: "Cliff",
      credit: "Editor",
      usage_permission: "Owned",
      caption: "",
      focal_x: 0.5,
      focal_y: 0.5,
      catalog_media_assets: { width: 1200, height: 800, mime_type: "image/jpeg", variants: {} },
    };
    const mockDb = {
      from: () => ({
        select: () => ({
          eq: () => ({
            in: () => ({
              order: async () => ({ data: [coverRow], error: null }),
            }),
          }),
        }),
      }),
    };
    jest.mocked(createServiceRoleClient).mockReturnValue(mockDb as unknown as ReturnType<typeof createServiceRoleClient>);

    const res = await DELETE(
      new Request(`https://example.com/api/manage/destinations/${destId}/images?imageId=cover-1`, {
        method: "DELETE",
        headers: authHeader(),
      }),
      { params: Promise.resolve({ id: destId }) },
    );
    const body = await res.json();
    expect(res.status).toBe(422);
    expect(body.code).toBe("COVER_REQUIRED");
    expect(body.recoveryStep).toMatch(/fallback/i);
  });
});
