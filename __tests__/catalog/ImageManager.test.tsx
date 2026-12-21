/**
 * @jest-environment jsdom
 */
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ImageManager } from "@/components/catalog/ImageManager";
import type { DestinationGalleryImage } from "@/lib/catalog/images";

function makeGalleryItem(overrides: Partial<DestinationGalleryImage>): DestinationGalleryImage {
  const hash = "b".repeat(64);
  return {
    id: "img-1",
    destinationId: "dest-1",
    assetId: "asset-1",
    position: 0,
    isCover: false,
    focalPoint: { x: 0.5, y: 0.5 },
    cropPreset: "balanced",
    altText: "Temple gate",
    credit: "Photo Credit One",
    usagePermission: "CC BY 4.0",
    caption: "Morning light",
    state: "published",
    url: `/media/catalog/${hash}/detail.jpg`,
    variants: {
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

describe("ImageManager component (#555)", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it("renders side-by-side detail and card previews reflecting focal point", () => {
    const img = makeGalleryItem({ isCover: true, focalPoint: { x: 0.8, y: 0.2 } });
    render(
      <ImageManager destinationId="dest-1" token="tok" destinationName="Kyoto" initialImages={[img]} />,
    );

    expect(screen.getByText(/Detail header preview \(16:9 landscape\)/i)).toBeTruthy();
    expect(screen.getByText(/Narrow card preview \(3:4 portrait\)/i)).toBeTruthy();
    expect(screen.getByText(/Focal point: 80% X, 20% Y/i)).toBeTruthy();
  });

  it("retains unsaved caption and displays specific recovery step on interrupted upload", async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error("network drop"));
    render(
      <ImageManager destinationId="dest-1" token="tok" destinationName="Kyoto" initialImages={[]} />,
    );

    const captionInput = screen.getByLabelText("Caption") as HTMLInputElement;
    fireEvent.change(captionInput, { target: { value: "Golden hour over the harbor" } });

    const fileInput = screen.getByLabelText(/Image file/i) as HTMLInputElement;
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "harbor.jpg", { type: "image/jpeg" });
    fireEvent.change(fileInput, { target: { files: [file] } });

    fireEvent.click(screen.getByRole("button", { name: "Stage upload" }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toMatch(/Upload interrupted/i);
      expect(screen.getByRole("alert").textContent).toMatch(/unsaved caption/i);
    });
    expect(captionInput.value).toBe("Golden hour over the harbor");
  });

  it("preserves original credit, permission, and alt text when reordering gallery", async () => {
    const imgA = makeGalleryItem({ id: "a", position: 0, altText: "Arch A", credit: "Credit A", usagePermission: "Owned A", isCover: true });
    const imgB = makeGalleryItem({ id: "b", position: 1, altText: "Bridge B", credit: "Credit B", usagePermission: "CC0" });

    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        images: [
          { ...imgB, position: 0 },
          { ...imgA, position: 1 },
        ],
      }),
    });

    render(
      <ImageManager destinationId="dest-1" token="tok" destinationName="Kyoto" initialImages={[imgA, imgB]} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Move image 2 up" }));

    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toMatch(/credits, permissions, and alt text stayed attached/i);
    });
    expect(screen.getByText(/Credit: Credit B · Permission: CC0/i)).toBeTruthy();
    expect(screen.getByText(/Credit: Credit A · Permission: Owned A/i)).toBeTruthy();
  });

  it("requires selecting another cover or fallback when removing the active cover", () => {
    const cover = makeGalleryItem({ id: "cover", isCover: true, altText: "Main Cover" });
    const other = makeGalleryItem({ id: "other", position: 1, isCover: false, altText: "Secondary Photo" });

    render(
      <ImageManager destinationId="dest-1" token="tok" destinationName="Kyoto" initialImages={[cover, other]} />,
    );

    const removeButtons = screen.getAllByRole("button", { name: "Remove" });
    fireEvent.click(removeButtons[0]);

    expect(screen.getByRole("dialog", { name: "Replace cover before removal" })).toBeTruthy();
    expect(screen.getByLabelText("Secondary Photo")).toBeTruthy();
    expect(screen.getByLabelText("Use default fallback image")).toBeTruthy();
  });
});
