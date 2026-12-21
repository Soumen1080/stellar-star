import { expect, test } from "@playwright/test";

test("a fresh guest sees the selected cover and public metadata before hydration", async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, javaScriptEnabled: false, userAgent: "Twitterbot/1.0" });
  await page.goto("/trips-view/kyoto?q=private-search");
  await expect(page.getByRole("heading", { name: "Kyoto" })).toBeVisible();
  await expect(page.locator('head meta[property="og:title"]')).toHaveAttribute("content", "Kyoto");
  await expect(page.locator('head meta[name="twitter:image"]')).toHaveAttribute("content", /\/guide\/kyoto.jpg$/);
  await expect(page.locator('head link[rel="canonical"]')).toHaveAttribute("href", /\/trips-view\/kyoto$/);
  await expect(page.getByRole("link", { name: /Destination library/ })).toHaveAttribute("href", "/trips-view?q=private-search");
  await page.close();
});

test("malformed addresses suggest a search", async ({ page }) => {
  await page.goto("/trips-view/bad_slug");
  await expect(page.getByText("Destination not found")).toBeVisible();
});
