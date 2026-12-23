import { expect, test, type Locator, type Page } from "@playwright/test";
import { declineAnalytics, mockSupabaseBackend, mockWallet } from "./helpers";

// A cold route compiles on first navigation under next dev.
const navigation = expect.configure({ timeout: 30_000 });

async function visitGuide(page: Page, entry: Locator) {
  const origin = page.url();
  await entry.click();
  await navigation(page).toHaveURL("/trips-view");
  await expect(page.getByRole("heading", { name: "Trips View" })).toBeVisible();
  await page.getByRole("link", { name: "Kyoto" }).click();
  await navigation(page).toHaveURL("/trips-view/kyoto");
  await expect(page.getByRole("heading", { name: "Kyoto" })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Trips View" })).toBeVisible();
  await page.goBack();
  await navigation(page).toHaveURL(origin);
}

for (const mode of ["guest", "traveler", "demo"]) {
  test(`Trips View from dashboard, landing and mobile as ${mode}`, async ({ page }) => {
    test.skip(mode === "demo" && process.env.E2E_PRODUCTION_MODE === "1");
    test.setTimeout(90_000);
    await declineAnalytics(page);
    const tables = await mockSupabaseBackend(page);
    if (mode === "traveler") {
      const wallet = await mockWallet(page);
      const address = wallet.publicKey();
      tables.users.push({ id: "traveler", wallet_address: address, display_name: "Test Traveler" });
      // Exercise an existing session independently of the server's challenge store.
      await page.addInitScript(wallet_address => {
        const claims = { wallet_address, exp: Date.now() / 1000 + 7200 };
        localStorage.setItem("StellarStar:authToken", `mock.${btoa(JSON.stringify(claims))}.mock`);
      }, address);
      await page.goto("/", { waitUntil: "networkidle" });
      await page.locator('header a[href="/auth"]').click();
      const profile = page.waitForResponse(/rest\/v1\/users/);
      await page.getByRole("button", { name: /connect wallet/i }).click();
      await profile;
      await page.goBack();
      await page.locator("header").getByText("Test Traveler").click();
      await page.locator('header a[href="/dashboard"]').click();
      await navigation(page).toHaveURL("/dashboard");
    } else if (mode === "demo") {
      await page.goto("/auth");
      await page.getByRole("button", { name: "Try demo" }).click();
      await page.waitForURL("**/dashboard");
    } else {
      await page.goto("/dashboard");
    }

    const discovery = 'a[href="/trips-view"]';
    await visitGuide(page, page.locator(discovery).first());
    if (mode !== "guest") await visitGuide(page, page.locator("main").locator(discovery));
    await page.locator('nav a[href="/"]').first().click();
    await navigation(page).toHaveURL("/");
    const header = page.locator("header");
    await expect(header.getByRole("link", { name: "My Trips" })).toHaveAttribute("href", "/trips");
    if (mode === "traveler") await expect(header.getByText("Test Traveler")).toBeVisible();
    await visitGuide(page, header.locator(discovery));

    for (const locale of ["de-DE", "qps-ploc", "en-US"]) {
      await page.locator("#locale-selector").selectOption(locale);
      await expect(header.locator(discovery)).toBeInViewport({ ratio: 1 });
      const control = mode === "traveler" ? header.getByText("Test Traveler") : header.locator('a[href="/auth"]');
      await expect(control).toBeInViewport({ ratio: 1 });
      expect(await header.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    }

    await page.setViewportSize({ width: 320, height: 568 });
    const toggle = page.getByRole("button", { name: "Toggle menu" });
    const menu = page.locator("#mobile-navigation");
    await toggle.click();
    await menu.locator(discovery).focus();
    await page.keyboard.press("Escape");
    await expect(toggle).toBeFocused();
    await expect(menu).toBeHidden();
    await toggle.press("Enter");
    await visitGuide(page, menu.locator(discovery));
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    await menu.locator(discovery).click();
    await navigation(page).toHaveURL("/trips-view");
    await expect(page.getByRole("heading", { name: "Trips View" })).toBeVisible();
    await toggle.click();
    await expect(menu.locator(discovery)).toHaveAttribute("aria-current", "page");
    await expect(menu.locator(discovery)).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await menu.locator('a[href="/trips"]').click();
    await navigation(page).toHaveURL(mode === "guest" ? /\/auth$/ : /\/trips$/);
  });
}

test("a signed-out visitor cannot open a private trip bookmark", async ({ page }) => {
  await page.goto("/trips/private-group");
  await navigation(page).toHaveURL(/\/auth$/);
});
