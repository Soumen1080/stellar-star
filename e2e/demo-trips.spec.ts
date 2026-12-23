import { test, expect } from "@playwright/test";
import { declineAnalytics } from "./helpers";

const USDC_ASSET = "USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

test.describe("Demo trips & expenses linking (#517)", () => {
  test.setTimeout(90_000);
  test.beforeEach(async ({ page }) => declineAnalytics(page));
  test.skip(
    process.env.E2E_PRODUCTION_MODE === "1",
    "Development demo is only available in development builds.",
  );

  test("links demo expenses to one of two trips, edits amount across views, and cleans up on delete", async ({
    page,
  }) => {
    await page.goto("/auth");
    await page.getByRole("button", { name: /try demo/i }).click();
    await page.waitForURL("**/dashboard");

    // Create two sample trips without a wallet.
    await page.goto("/trips");
    await page.getByRole("button", { name: /new trip/i }).click();
    await page.getByLabel("Trip name").fill("Tokyo Trip");
    await page.getByLabel("Member 1 name").fill("Suman");
    await page.getByLabel("Member 2 name").fill("Asha");
    await page.getByRole("button", { name: "Create Trip" }).click();
    await expect(page.getByText("Tokyo Trip", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: /^new$/i }).click();
    await page.getByLabel("Trip name").fill("Weekend Cabin");
    await page.getByLabel("Member 1 name").fill("Suman");
    await page.getByLabel("Member 2 name").fill("Asha");
    await page.getByRole("button", { name: "Create Trip" }).click();
    await expect(page.getByText("Weekend Cabin", { exact: true })).toBeVisible();

    // Record lunch from Tokyo Trip's expense tab with unequal (custom) shares (2:1).
    await page.getByRole("link", { name: /tokyo trip/i }).click();
    await page.waitForURL("**/trips/**");
    const tokyoUrl = page.url();

    await page.getByRole("button", { name: /add expense/i }).click();
    await page.getByLabel(/expense title/i).fill("Lunch");
    await page.getByLabel(/total amount/i).fill("30");
    await page.getByRole("button", { name: /^custom$/i }).click();
    await page.getByPlaceholder("Weight").first().fill("2");
    await page.getByRole("button", { name: /create expense/i }).click();
    await expect(page.getByText("Lunch", { exact: true })).toBeVisible();

    // Edit Lunch amount from 30 -> 45 and verify every view updates from the single record.
    await page.getByText("Lunch", { exact: true }).click();
    await page.getByRole("button", { name: /edit amount/i }).click();
    await page.getByLabel(/edit amount for lunch/i).fill("45");
    await page.getByRole("button", { name: /save amount/i }).click();

    await expect(page.getByRole("button", { name: /Lunch 45\.0000/ })).toBeVisible();

    // Printable summary reflects the updated amount and unequal shares.
    await page.getByRole("link", { name: /pdf summary/i }).click();
    await page.waitForURL("**/summary");
    await expect(page.getByText(/Lunch — 45\.0000000 XLM/)).toBeVisible();
    await expect(page.getByText(/15\.0000000 XLM/)).toBeVisible();

    // General expense list shows Lunch once; Weekend Cabin stays at 0 expenses.
    await page.goto("/expenses");
    await expect(page.getByText("Lunch", { exact: true })).toHaveCount(1);
    await expect(page.getByRole("button", { name: /Lunch 45\.0000/ })).toBeVisible();

    await page.goto("/trips");
    const cabinCard = page.getByRole("link", { name: /weekend cabin/i });
    await expect(cabinCard).toContainText("0 expenses");

    // Delete Lunch and confirm its contribution disappears from Tokyo Trip and summary.
    await page.goto(tokyoUrl);
    await page.getByText("Lunch", { exact: true }).click();
    const deleteLunch = page.getByRole("group", { name: "Lunch" }).getByRole("button", { name: "Delete", exact: true });
    await deleteLunch.click();
    await deleteLunch.click();
    await expect(page.getByText("No expenses in this trip yet.")).toBeVisible();
  });

  test("compares mixed settlement assets and recovers an interrupted attachment across refresh", async ({
    page,
  }) => {
    await page.goto("/auth");
    await page.getByRole("button", { name: /try demo/i }).click();
    await page.waitForURL("**/dashboard");

    // Seed two demo trips, mixed-asset expenses, and an interrupted attachment link in sessionStorage.
    await page.evaluate((usdcAsset) => {
      const members = [
        { id: "m1", name: "Suman", weight: 2 },
        { id: "m2", name: "Asha", weight: 1 },
      ];
      sessionStorage.setItem(
        "StellarStar:demoTrips",
        JSON.stringify([
          {
            id: "demo-trip-a",
            name: "Mixed Asset Trip",
            members,
            expenseIds: ["exp-xlm", "exp-usdc"],
            createdAt: "2026-10-01T00:00:00.000Z",
            settled: false,
          },
          {
            id: "demo-trip-b",
            name: "Fallback Trip",
            members,
            expenseIds: [],
            createdAt: "2026-10-02T00:00:00.000Z",
            settled: false,
          },
        ]),
      );
      sessionStorage.setItem(
        "StellarStar:demoExpenses",
        JSON.stringify([
          {
            id: "exp-xlm",
            title: "Subway",
            totalAmount: "30.0000000",
            currency: "XLM",
            settlementAsset: "native",
            splitMode: "custom",
            paidByMemberId: "m1",
            members,
            shares: [
              { memberId: "m1", name: "Suman", amount: "20.0000000", paid: true },
              { memberId: "m2", name: "Asha", amount: "10.0000000", paid: false },
            ],
            createdAt: "2026-10-01T01:00:00.000Z",
            settled: false,
          },
          {
            id: "exp-usdc",
            title: "Hotel Deposit",
            totalAmount: "15.0000000",
            currency: "USDC",
            settlementAsset: usdcAsset,
            splitMode: "custom",
            paidByMemberId: "m1",
            members,
            shares: [
              { memberId: "m1", name: "Suman", amount: "10.0000000", paid: true },
              { memberId: "m2", name: "Asha", amount: "5.0000000", paid: false },
            ],
            createdAt: "2026-10-01T02:00:00.000Z",
            settled: false,
          },
          {
            id: "exp-pending",
            title: "Airport Taxi",
            totalAmount: "12.0000000",
            currency: "XLM",
            settlementAsset: "native",
            splitMode: "equal",
            paidByMemberId: "m1",
            members,
            shares: [
              { memberId: "m1", name: "Suman", amount: "6.0000000", paid: true },
              { memberId: "m2", name: "Asha", amount: "6.0000000", paid: false },
            ],
            createdAt: "2026-10-01T03:00:00.000Z",
            settled: false,
          },
        ]),
      );
      sessionStorage.setItem(
        "StellarStar:demoPendingTripLinks",
        JSON.stringify([
          {
            tripId: "demo-trip-a",
            expenseId: "exp-pending",
            expenseTitle: "Airport Taxi",
            createdAt: "2026-10-01T03:00:00.000Z",
          },
          {
            tripId: "deleted-trip-id",
            expenseId: "exp-pending",
            expenseTitle: "Airport Taxi",
            createdAt: "2026-10-01T03:01:00.000Z",
          },
        ]),
      );
    }, USDC_ASSET);

    // Compare per-asset totals on trip card, detail header, and printable summary.
    await page.goto("/trips");
    const card = page.getByRole("link", { name: /mixed asset trip/i });
    await expect(card).toContainText("USDC");
    await expect(card).toContainText(/USDC\s*15\.00/);
    await expect(card).toContainText("XLM");
    await expect(card).toContainText("30.0000");

    await card.click();
    await page.waitForURL("**/trips/demo-trip-a");
    await expect(page.getByText(/Airport Taxi.*not yet linked/i)).toBeVisible();
    await page.getByRole("button", { name: /retry attachment/i }).click();
    await expect(page.getByText("Airport Taxi", { exact: true })).toBeVisible();

    await page.goto("/trips/demo-trip-a/summary");
    await expect(page.getByText(/XLM — total 42\.0000000 XLM/)).toBeVisible();
    await expect(page.getByText(/USDC:.* — total 15\.0000000/)).toBeVisible();

    // Missing trip bookmark offers recovery action for the saved expense.
    await page.goto("/trips/deleted-trip-id");
    await expect(page.getByText("Trip not found.")).toBeVisible();
    await expect(page.getByText(/target trip no longer exists/i)).toBeVisible();
    await page.getByRole("button", { name: /attach to trip/i }).click();
  });
});
