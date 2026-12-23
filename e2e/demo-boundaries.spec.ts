import { test, expect } from "@playwright/test";
import { Keypair } from "@stellar/stellar-sdk";
import { mockSupabaseBackend, mockWallet, signUpAndReachDashboard } from "./helpers";

test.describe("Demo mode boundaries (#518)", () => {
  test("blocks wallet signing, pool deposits, receipt uploads, and account deletion in demo mode, then recovers after exiting and signing in", async ({
    page,
  }) => {
    test.skip(
      process.env.E2E_PRODUCTION_MODE === "1",
      "Development demo is only available in development builds.",
    );

    test.setTimeout(90_000);
    const serverMutations: string[] = [];

    const keypair = await mockWallet(page, Keypair.random());
    await mockSupabaseBackend(page);

    // Wrap the injected E2E wallet to record every signXDR attempt.
    await page.addInitScript(() => {
      const original = (
        window as unknown as {
          __E2E_WALLET__?: { address: string; signXDR: (xdr: string) => Promise<string> };
        }
      ).__E2E_WALLET__;
      if (!original) return;
      (window as unknown as { __DEMO_WALLET_LOG__: { signCalls: number } }).__DEMO_WALLET_LOG__ = {
        signCalls: 0,
      };
      (window as unknown as { __E2E_WALLET__: unknown }).__E2E_WALLET__ = {
        address: original.address,
        signXDR: (xdr: string) => {
          (window as unknown as { __DEMO_WALLET_LOG__: { signCalls: number } }).__DEMO_WALLET_LOG__.signCalls += 1;
          return original.signXDR(xdr);
        },
      };
    });

    await page.route("**/api/receipts**", async (route) => {
      serverMutations.push(`${route.request().method()} ${route.request().url()}`);
      await route.fulfill({ status: 500, body: "{}" });
    });
    await page.route("**/api/account/**", async (route) => {
      serverMutations.push(`${route.request().method()} ${route.request().url()}`);
      await route.fulfill({ status: 500, body: "{}" });
    });
    await page.route("**/api/invitations/**", async (route) => {
      serverMutations.push(`${route.request().method()} ${route.request().url()}`);
      await route.fulfill({ status: 500, body: "{}" });
    });

    // Enter demo mode without signing in.
    await page.goto("/auth");
    await page.getByRole("button", { name: /try demo/i }).click();
    await page.waitForURL("**/dashboard");

    // Seed a demo expense whose share matches the simulated wallet address.
    await page.evaluate((walletAddress) => {
      const payerAddress = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
      const members = [
        { id: "m-payer", name: "Alice", walletAddress: payerAddress },
        { id: "m-me", name: "Me", walletAddress },
      ];
      sessionStorage.setItem(
        "StellarStar:demoExpenses",
        JSON.stringify([
          {
            id: "demo-boundary-expense",
            title: "Sample Ferry",
            totalAmount: "20.0000000",
            currency: "XLM",
            settlementAsset: "native",
            splitMode: "equal",
            paidByMemberId: "m-payer",
            members,
            shares: [
              { memberId: "m-payer", name: "Alice", walletAddress: payerAddress, amount: "10.0000000", paid: true },
              {
                memberId: "m-me",
                name: "Me",
                walletAddress,
                amount: "10.0000000",
                paid: false,
              },
            ],
            createdAt: "2026-10-01T00:00:00.000Z",
            settled: false,
          },
        ]),
      );
    }, keypair.publicKey());

    // Wallet button on /expenses shows demo boundary rather than connecting.
    await page.goto("/expenses");
    await page.getByRole("button", { name: /demo mode wallet status/i }).click();
    await expect(page.getByText(/wallet connection disabled in demo/i)).toBeVisible();
    await expect(page.getByRole("button", { name: /^exit demo$/i }).first()).toBeVisible();

    // Expand the demo expense card and inspect payment, pool deposit, and receipt upload controls.
    await page.getByText("Sample Ferry").click();
    await expect(
      page.getByText(/on-chain payments, pool deposits, and private receipt uploads/i),
    ).toBeVisible();

    await expect(page.getByRole("button", { name: /pay.*10\.00/i })).toBeDisabled();
    await expect(page.getByRole("button", { name: /deposit to pool/i })).toBeDisabled();
    await expect(
      page.getByRole("button", { name: /take a photo of the receipt/i }),
    ).toBeDisabled();
    await expect(page.getByRole("button", { name: /choose a receipt file/i })).toBeDisabled();

    // Visit /privacy in demo mode and verify export & account deletion are blocked.
    await page.goto("/privacy");
    await expect(
      page.getByText(/account data export and account deletion/i),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /download data archive/i })).toBeDisabled();
    await expect(page.getByRole("button", { name: /request account deletion/i })).toBeDisabled();

    const signCallsDuringDemo = await page.evaluate(
      () =>
        (window as unknown as { __DEMO_WALLET_LOG__?: { signCalls: number } })
          .__DEMO_WALLET_LOG__?.signCalls ?? 0,
    );
    expect(signCallsDuringDemo).toBe(0);
    expect(serverMutations).toEqual([]);

    // Exit demo, sign in through the normal E2E wallet flow, and confirm controls recover without sample records.
    await page.getByRole("button", { name: /^exit demo$/i }).first().click();
    await page.waitForURL("**/auth");

    await signUpAndReachDashboard(page, "Real User");

    await page.goto("/expenses");
    await expect(page.getByText("Sample Ferry")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /connected wallet/i })).toBeVisible();

    await page.goto("/privacy");
    await expect(page.getByRole("button", { name: /download data archive/i })).toBeEnabled();
    await expect(page.getByRole("button", { name: /request account deletion/i })).toBeEnabled();
  });

  test("production builds ignore stored demo flags", async ({ page }) => {
    test.skip(
      process.env.E2E_PRODUCTION_MODE !== "1",
      "Only runs against production builds.",
    );

    await page.addInitScript(() => {
      sessionStorage.setItem("StellarStar:developmentDemo", "1");
    });

    await page.goto("/dashboard");
    await expect(page.getByRole("button", { name: /^exit demo$/i })).toHaveCount(0);
    await expect(page.getByText(/connect.*wallet/i).first()).toBeVisible();
  });
});
