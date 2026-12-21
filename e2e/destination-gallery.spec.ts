import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("stellar-star-analytics-consent",
    JSON.stringify({ status: "denied", analytics: false })));
});

test("full files wait for selection and keyboard focus returns to the opener", async ({ page }) => {
  const originals: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/guide/")) originals.push(path);
  });
  await page.goto("/trips-view/kyoto");
  const opener = page.getByRole("button", { name: /Open photo 2/ });
  await expect(opener).toBeVisible();
  expect(originals).toEqual([]);
  await opener.press("Enter");
  const viewer = page.getByRole("dialog", { name: "Destination photos" });
  await expect(viewer.getByText("Photo 2 of 3")).toBeVisible();
  await expect.poll(() => originals).toEqual(["/guide/grove.jpg"]);
  await expect(viewer.getByRole("button", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(viewer.getByText("Next")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(viewer.getByText("Photo 3 of 3")).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
});

test("swipe, rotate, read a long caption and recover from a missing original", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.route("**/guide/temple.jpg", route => route.abort());
  await page.goto("/trips-view/kyoto");
  await page.getByRole("button", { name: /Open photo 2/ }).click();
  const viewer = page.getByRole("dialog", { name: "Destination photos" });
  const portrait = viewer.getByRole("img");
  await portrait.dispatchEvent("touchstart", { touches: [{ identifier: 1, clientX: 220, clientY: 100 }] });
  await portrait.dispatchEvent("touchend", { changedTouches: [{ identifier: 1, clientX: 30, clientY: 105 }] });
  await expect(viewer.getByText("Photo unavailable")).toBeVisible();
  await expect(viewer.getByText("Photo 3 of 3")).toBeVisible();
  await viewer.locator("p[tabindex] span").evaluate(el => { el.textContent = "Long caption ".repeat(150); });
  await page.setViewportSize({ width: 640, height: 320 });
  for (const text of ["Previous", "Next", "Close", "Credit · Unsplash"]) {
    await expect(viewer.getByText(text)).toBeInViewport({ ratio: 1 });
  }
  await viewer.getByText("Next").click();
  await expect(viewer.getByText("Photo 1 of 3")).toBeVisible();
});

test("single image has no redundant navigation", async ({ page }) => {
  await page.goto("/trips-view/jaipur");
  await page.getByRole("button", { name: /Open photo 1/ }).click();
  const viewer = page.getByRole("dialog", { name: "Destination photos" });
  await expect(viewer.getByRole("button")).toHaveCount(1);
  await viewer.getByText("Close").click();
  await expect(page.getByRole("link", { name: "Itinerary" })).toBeVisible();
});
