/** @jest-environment jsdom */

import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { DevelopmentDemo, DemoButton } from "@/components/auth/DevelopmentDemo";
import { ConnectWalletButton } from "@/components/wallet/ConnectWalletButton";
import { ExpenseCard } from "@/components/expenses/ExpenseCard";
import PrivacyPage from "@/app/privacy/page";
import { LocaleProvider } from "@/context/LocaleContext";
import { ExpenseProvider } from "@/context/ExpenseContext";
import { TripProvider } from "@/context/TripContext";
import { signXDR } from "@/lib/freighter";
import * as contract from "@/lib/stellar/contract";
import * as receiptsClient from "@/lib/receipts/client";
import type { Expense } from "@/types/expense";

const mockRouter = { replace: jest.fn(), push: jest.fn() };
const mockConnect = jest.fn();
const mockDisconnect = jest.fn();
const mockRefreshBalance = jest.fn();
const mockClearError = jest.fn();
let mockToken: string | null = null;
let mockPublicKey: string | null = null;

jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  useParams: () => ({}),
}));

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: any) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

jest.mock("@/lib/supabase/useSession", () => ({
  useAccessToken: () => mockToken,
  useSessionWallet: () => (mockToken ? mockPublicKey : null),
  useSession: () => ({
    sessionToken: mockToken,
    walletAddress: mockToken ? mockPublicKey : null,
    isAuthenticated: Boolean(mockToken),
  }),
}));

jest.mock("@/context/AuthContext", () => ({
  useAuth: () => ({
    isAuthenticated: Boolean(mockToken),
    user: null,
    isLoading: false,
    signOut: jest.fn(),
  }),
}));

jest.mock("@/hooks/useWallet", () => ({
  useWallet: () => ({
    publicKey: mockPublicKey,
    balance: mockPublicKey ? "100.0000000" : null,
    network: "TESTNET",
    isConnected: Boolean(mockPublicKey),
    isConnecting: false,
    isLoadingBalance: false,
    error: null,
    connect: mockConnect,
    disconnect: mockDisconnect,
    refreshBalance: mockRefreshBalance,
    clearError: mockClearError,
  }),
}));

jest.mock("@/context/WalletContext", () => ({
  useWalletContext: () => ({
    publicKey: mockPublicKey,
    isConnected: Boolean(mockPublicKey),
    isConnecting: false,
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

jest.mock("@/components/layout/Header", () => ({
  __esModule: true,
  default: () => <header>Header</header>,
}));

jest.mock("@/components/layout/Footer", () => ({
  __esModule: true,
  default: () => <footer>Footer</footer>,
}));

jest.mock("@/lib/freighter", () => ({
  signXDR: jest.fn(),
}));

jest.mock("@/lib/stellar/contract", () => ({
  recordPaymentOnChain: jest.fn(),
  checkIsPaid: jest.fn(),
  precheckPoolBalance: jest.fn(),
  getPoolBalanceStroops: jest.fn(),
  depositPoolBalance: jest.fn(),
  stroopsToXlm: jest.fn(() => "0"),
}));

jest.mock("@/lib/receipts/client", () => {
  const actual = jest.requireActual("@/lib/receipts/client");
  return {
    ...actual,
    listExpenseReceipts: jest.fn(async () => []),
    uploadExpenseReceipt: jest.fn(),
    removeExpenseReceipt: jest.fn(),
  };
});

function wrap(ui: React.ReactNode) {
  return (
    <LocaleProvider>
      <ExpenseProvider>
        <TripProvider>
          <DevelopmentDemo>
            <DemoButton />
            {ui}
          </DevelopmentDemo>
        </TripProvider>
      </ExpenseProvider>
    </LocaleProvider>
  );
}

const CONNECTED_KEY = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const PAYER_KEY = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

const SAMPLE_EXPENSE: Expense = {
  id: "demo-exp-1",
  title: "Demo Dinner",
  totalAmount: "20.0000000",
  currency: "XLM",
  settlementAsset: "native",
  splitMode: "equal",
  paidByMemberId: "m-payer",
  members: [
    { id: "m-payer", name: "Alice", walletAddress: PAYER_KEY },
    { id: "m-me", name: "Bob", walletAddress: CONNECTED_KEY },
  ],
  shares: [
    { memberId: "m-payer", name: "Alice", walletAddress: PAYER_KEY, amount: "10.0000000", paid: true },
    { memberId: "m-me", name: "Bob", walletAddress: CONNECTED_KEY, amount: "10.0000000", paid: false },
  ],
  createdAt: "2026-10-01T00:00:00.000Z",
  settled: false,
};

beforeEach(() => {
  jest.replaceProperty(process, "env", { ...process.env, NODE_ENV: "development" });
  mockToken = null;
  mockPublicKey = null;
  jest.clearAllMocks();
  sessionStorage.clear();
  localStorage.clear();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("Demo mode boundaries (#518)", () => {
  it("pauses wallet connection and connected wallet menu actions during demo mode with an exit option", () => {
    // Disconnected state in demo mode.
    const view = render(wrap(<ConnectWalletButton />));
    fireEvent.click(screen.getByText("Try demo"));

    const demoWalletTrigger = screen.getByRole("button", { name: /demo mode wallet status/i });
    fireEvent.click(demoWalletTrigger);
    expect(mockConnect).not.toHaveBeenCalled();
    expect(screen.getByText(/wallet connection disabled in demo/i)).toBeTruthy();

    // Connected wallet already present when entering demo mode.
    mockPublicKey = CONNECTED_KEY;
    view.rerender(wrap(<ConnectWalletButton />));

    const pausedTrigger = screen.getByRole("button", { name: /demo mode wallet paused/i });
    fireEvent.click(pausedTrigger);
    expect(screen.getByText(/wallet paused \(demo\)/i)).toBeTruthy();
    expect(screen.getByText(/wallet signing and live actions are unavailable/i)).toBeTruthy();

    const disconnectBtn = screen.getByRole("button", { name: /disconnect wallet/i }) as HTMLButtonElement;
    expect(disconnectBtn.disabled).toBe(true);
    expect(screen.getByRole("button", { name: /exit demo to use real wallet/i })).toBeTruthy();
  });

  it("blocks payments, pool deposits, and private receipt uploads inside an expanded demo expense even with a connected wallet", () => {
    mockPublicKey = CONNECTED_KEY;

    render(wrap(<ExpenseCard expense={SAMPLE_EXPENSE} currentUserPublicKey={CONNECTED_KEY} />));
    // Ignore the connected wallet's initial read, but count all calls from demo activation.
    jest.mocked(contract.getPoolBalanceStroops).mockClear();
    fireEvent.click(screen.getByText("Try demo"));
    // Expand the expense card.
    fireEvent.click(screen.getByText("Demo Dinner"));

    expect(screen.getByText(/on-chain payments, pool deposits, and private receipt uploads/i)).toBeTruthy();

    const payBtn = screen.getByRole("button", { name: /pay.*10\.00/i }) as HTMLButtonElement;
    const depositBtn = screen.getByRole("button", { name: /deposit to pool/i }) as HTMLButtonElement;
    const photoBtn = screen.getByRole("button", { name: /take a photo of the receipt/i }) as HTMLButtonElement;
    const fileBtn = screen.getByRole("button", { name: /choose a receipt file/i }) as HTMLButtonElement;

    expect(payBtn.disabled).toBe(true);
    expect(depositBtn.disabled).toBe(true);
    expect(photoBtn.disabled).toBe(true);
    expect(fileBtn.disabled).toBe(true);

    // No wallet or receipt server requests should have fired.
    expect(signXDR).not.toHaveBeenCalled();
    expect(contract.depositPoolBalance).not.toHaveBeenCalled();
    expect(contract.getPoolBalanceStroops).not.toHaveBeenCalled();
    expect(receiptsClient.listExpenseReceipts).not.toHaveBeenCalled();
    expect(receiptsClient.uploadExpenseReceipt).not.toHaveBeenCalled();
  });

  it("disables account export and account deletion on the privacy page during demo mode and never mutates the server", () => {
    const fetchSpy = jest.spyOn(global, "fetch" as any).mockResolvedValue({ ok: true, json: async () => ({}) });

    render(wrap(<PrivacyPage />));
    fireEvent.click(screen.getByText("Try demo"));

    expect(screen.getByText(/account data export and account deletion/i)).toBeTruthy();
    const exportBtn = screen.getByRole("button", { name: /download data archive/i }) as HTMLButtonElement;
    const deleteBtn = screen.getByRole("button", { name: /request account deletion/i }) as HTMLButtonElement;

    expect(exportBtn.disabled).toBe(true);
    expect(deleteBtn.disabled).toBe(true);

    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
