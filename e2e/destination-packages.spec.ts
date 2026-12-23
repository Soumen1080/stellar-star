import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.addInitScript(() => localStorage.setItem("stellar-star-analytics-consent",
    JSON.stringify({ status: "denied", analytics: false })));
});

test("single-day itinerary lists multiple stops without horizontal scrolling", async ({ page }) => {
  await page.goto("/trips-view/kyoto");
  await page.getByRole("link", { name: "Itinerary", exact: true }).press("Enter");
  await expect(page.getByRole("heading", { name: /Day 1.*Bamboo grove.*Togetsukyo Bridge/ })).toBeVisible();
  await expect(page.getByText("Long walk")).toBeVisible();
  await expect(page.getByRole("radio")).toHaveCount(1);
  expect(await page.locator("main").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("route switch revalidates departure and keeps review in sync", async ({ page }) => {
  await page.goto("/trips-view/lisbon");
  const size = page.getByRole("combobox", { name: "Party size" });
  const date = page.getByRole("combobox", { name: "Departure" });
  await size.selectOption("2");
  await date.selectOption({ index: 1 });
  await page.getByRole("radio", { name: /City and coast/ }).press("ArrowRight");
  await expect(page.getByRole("heading", { name: "Lisbon", exact: true })).toBeVisible();
  await expect(page.getByText(/Day 3.*Berlenga/)).toBeVisible();
  await expect(page.getByText(/return ferry/)).toBeVisible();
  await expect(page.getByText(/two breakfasts/)).toBeVisible();
  await expect(size).toHaveValue("2");
  await expect(date).toHaveValue("");
  await expect(page.locator("#departure-help")).toContainText("unavailable");
  await date.selectOption({ index: 1 });
  const shared = await date.inputValue();
  await expect(page.getByText("Total · €640.00")).toBeVisible();
  const extra = page.getByRole("checkbox", { name: /Sea cave boat tour/ });
  await extra.press("Space");
  await page.getByRole("button", { name: "Review booking" }).press("Enter");
  const review = page.getByRole("region", { name: "Booking review" });
  await expect(review).toContainText("Sea cave boat tour · €50.00");
  await expect(review).toContainText("Total · €690.00");
  await extra.press("Space");
  await expect(review).toBeHidden();
  await expect(page.getByText("Total · €640.00")).toBeVisible();
  await page.getByRole("radio", { name: /Coast and island/ }).press("ArrowLeft");
  await expect(date).toHaveValue(shared);
  await expect(page.getByText(/Day 3/)).toHaveCount(0);
});
