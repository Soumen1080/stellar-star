/** @jest-environment jsdom */

import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import AuthPage from "@/app/auth/page";
import { AuthAccountForm } from "@/components/auth/AuthAccountForm";
import { DevelopmentDemo } from "@/components/auth/DevelopmentDemo";
import { AuthProvider } from "@/context/AuthContext";
import { clearSession, getAccessToken } from "@/lib/supabase/session";
import { signXDR } from "@/lib/freighter";

const mockRouter = { replace: jest.fn(), push: jest.fn() };
const mockConnect = jest.fn();
const mockDisconnect = jest.fn();
let mockWalletPublicKey: string | null = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
}));

jest.mock("@/context/WalletContext", () => ({
  useWalletContext: () => ({
    publicKey: mockWalletPublicKey,
    isConnected: Boolean(mockWalletPublicKey),
    isHydrated: true,
    connect: mockConnect,
    disconnect: mockDisconnect,
  }),
}));

jest.mock("@/components/ui/Toast", () => ({
  useToast: () => ({
    success: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
    toast: jest.fn(),
  }),
}));

jest.mock("@/lib/freighter", () => ({
  signXDR: jest.fn(),
}));

const WALLET_A = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const WALLET_B = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

function renderAuthPage() {
  return render(
    <DevelopmentDemo>
      <AuthProvider>
        <AuthPage />
      </AuthProvider>
    </DevelopmentDemo>,
  );
}

beforeEach(() => {
  jest.replaceProperty(process, "env", { ...process.env, NODE_ENV: "development" });
  mockWalletPublicKey = WALLET_A;
  jest.clearAllMocks();
  clearSession();
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("AuthAccountForm", () => {
  it("shows a disconnect action and calls the handler when clicked", () => {
    const onDisconnect = jest.fn();

    render(
      <AuthAccountForm
        publicKey="GBTEST123"
        displayName=""
        isSignUpMode={true}
        isSubmitting={false}
        isLoading={false}
        error=""
        onDisplayNameChange={jest.fn()}
        onModeChange={jest.fn()}
        onSubmit={jest.fn()}
        onDisconnect={onDisconnect}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /disconnect wallet/i }));

    expect(onDisconnect).toHaveBeenCalledTimes(1);
  });

  it("offers demo entry only in development", () => {
    const devView = render(
      <DevelopmentDemo>
        <AuthAccountForm
          publicKey={WALLET_A}
          displayName="Suman"
          isSignUpMode={true}
          isSubmitting={false}
          isLoading={false}
          error=""
          onDisplayNameChange={jest.fn()}
          onModeChange={jest.fn()}
          onSubmit={jest.fn()}
        />
      </DevelopmentDemo>,
    );
    expect(screen.getByRole("button", { name: /try demo/i })).toBeTruthy();
    devView.unmount();

    jest.replaceProperty(process, "env", { ...process.env, NODE_ENV: "production" });
    render(
      <DevelopmentDemo>
        <AuthAccountForm
          publicKey={WALLET_A}
          displayName="Suman"
          isSignUpMode={true}
          isSubmitting={false}
          isLoading={false}
          error=""
          onDisplayNameChange={jest.fn()}
          onModeChange={jest.fn()}
          onSubmit={jest.fn()}
        />
      </DevelopmentDemo>,
    );
    expect(screen.queryByRole("button", { name: /try demo/i })).toBeNull();
  });
});

describe("Wallet challenge failure recovery (#519)", () => {
  it("distinguishes missing server configuration safely without leaking config details", async () => {
    jest.spyOn(global, "fetch" as any).mockResolvedValueOnce({
      ok: false,
      status: 503,
      headers: new Headers(),
      json: async () => ({
        error: "Wallet authentication is not configured on this server.",
        code: "AUTH_NOT_CONFIGURED",
        secretLeak: "JWT_SIGNING_KEYS=supersecret",
      }),
    });

    renderAuthPage();
    fireEvent.change(screen.getByPlaceholderText("Enter your full name"), {
      target: { value: "Suman" },
    });
    fireEvent.click(screen.getByRole("button", { name: /create account/i }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/server setup required/i);
    expect(alert.textContent).toMatch(/not configured/i);
    expect(alert.textContent).not.toMatch(/JWT_SIGNING_KEYS|supersecret|SUPABASE_JWT_SECRET/i);
    expect((screen.getByPlaceholderText("Enter your full name") as HTMLInputElement).value).toBe("Suman");
    expect(document.activeElement).toBe(alert);
    expect(screen.getByRole("button", { name: /try demo/i })).toBeTruthy();
  });

  it("shows a live countdown when rate limited and restores focus once retry becomes available", async () => {
    jest.useFakeTimers();
    jest.spyOn(global, "fetch" as any).mockResolvedValueOnce({
      ok: false,
      status: 429,
      headers: new Headers({ "Retry-After": "3" }),
      json: async () => ({
        error: "Rate limit exceeded",
        code: "RATE_LIMITED",
        retryAfterSeconds: 3,
      }),
    });

    renderAuthPage();
    fireEvent.change(screen.getByPlaceholderText("Enter your full name"), {
      target: { value: "Suman" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /create account/i }));
    });

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/retry available in 3s/i);
    const retryBtn = screen.getByRole("button", { name: /try again/i }) as HTMLButtonElement;
    expect(retryBtn.disabled).toBe(true);
    expect(document.activeElement).toBe(alert);

    act(() => {
      jest.advanceTimersByTime(3100);
    });

    expect(screen.getByText(/you can retry now/i)).toBeTruthy();
    expect(retryBtn.disabled).toBe(false);
    expect(document.activeElement).toBe(retryBtn);
  });

  it("handles network failure, preserves display name, prevents duplicate submits, and succeeds on retry", async () => {
    const claims = { wallet_address: WALLET_A, exp: Math.floor(Date.now() / 1000) + 3600 };
    const token = "test." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".test";
    let resolvePendingFetch!: (res: any) => void;
    const fetchMock = jest
      .spyOn(global, "fetch" as any)
      // 1st attempt: network error
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      // 2nd attempt (deferred to test duplicate submit guard)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePendingFetch = resolve;
          }),
      )
      // 2nd attempt verify
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          token,
          user: {
            id: "u1",
            walletAddress: WALLET_A,
            displayName: "Suman",
            createdAt: "2026-10-01T00:00:00.000Z",
            updatedAt: "2026-10-01T00:00:00.000Z",
            lastLoginAt: "2026-10-01T00:00:00.000Z",
          },
        }),
      });

    (signXDR as jest.Mock).mockResolvedValue("SIGNED_XDR");

    renderAuthPage();
    fireEvent.change(screen.getByPlaceholderText("Enter your full name"), {
      target: { value: "Suman" },
    });
    fireEvent.click(screen.getByRole("button", { name: /create account/i }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toMatch(/connection interrupted/i);
    });
    expect((screen.getByPlaceholderText("Enter your full name") as HTMLInputElement).value).toBe("Suman");
    const retryBtn = screen.getByRole("button", { name: /try again/i });
    expect(document.activeElement).toBe(retryBtn);

    // Click Try again twice rapidly; duplicate submission must be ignored while waiting.
    fireEvent.click(retryBtn);
    const submitBtn = screen.getByRole("button", { name: /processing/i }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
    fireEvent.submit(submitBtn.closest("form")!);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolvePendingFetch({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          xdr: "AAAA_SECRET_CHALLENGE_XDR",
          nonce: "nonce-1",
          expiration: Date.now() + 60_000,
          signature: "sig-1",
        }),
      });
    });

    await waitFor(() => {
      expect(mockRouter.push).toHaveBeenCalledWith("/dashboard");
    });
    expect(getAccessToken()).toBe(token);
  });

  it("explains a declined wallet signature without hiding challenge contents or claiming success", async () => {
    jest.spyOn(global, "fetch" as any).mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({
        xdr: "AAAA_PRIVATE_CHALLENGE_PAYLOAD",
        nonce: "secret-nonce-value",
        expiration: Date.now() + 60_000,
        signature: "secret-hmac-sig",
      }),
    });
    (signXDR as jest.Mock).mockRejectedValueOnce(new Error("User rejected the request (AAAA_PRIVATE_CHALLENGE_PAYLOAD)"));

    renderAuthPage();
    fireEvent.change(screen.getByPlaceholderText("Enter your full name"), {
      target: { value: "Suman" },
    });
    fireEvent.click(screen.getByRole("button", { name: /create account/i }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/wallet signature cancelled/i);
    expect(alert.textContent).toMatch(/no account changes were made/i);
    expect(alert.textContent).not.toMatch(/AAAA_PRIVATE_CHALLENGE_PAYLOAD|secret-nonce-value|secret-hmac-sig/);
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(getAccessToken()).toBeNull();

    const retrySignBtn = screen.getByRole("button", { name: /try signing again/i });
    expect(document.activeElement).toBe(retrySignBtn);
  });

  it("discards a late challenge/verify response when the user switches wallets mid-flight", async () => {
    let resolveChallenge!: (res: any) => void;
    jest.spyOn(global, "fetch" as any).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveChallenge = resolve;
        }),
    );

    const view = renderAuthPage();
    fireEvent.change(screen.getByPlaceholderText("Enter your full name"), {
      target: { value: "Suman" },
    });
    fireEvent.click(screen.getByRole("button", { name: /create account/i }));

    // Switch wallet while the challenge request for WALLET_A is still pending.
    mockWalletPublicKey = WALLET_B;
    view.rerender(
      <DevelopmentDemo>
        <AuthProvider>
          <AuthPage />
        </AuthProvider>
      </DevelopmentDemo>,
    );

    await act(async () => {
      resolveChallenge({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          xdr: "AAAA_XDR_WALLET_A",
          nonce: "n-a",
          expiration: Date.now() + 60_000,
          signature: "s-a",
        }),
      });
    });

    // Neither signXDR nor /dashboard navigation nor session storage should run for WALLET_A.
    expect(signXDR).not.toHaveBeenCalled();
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(getAccessToken()).toBeNull();
  });
});
