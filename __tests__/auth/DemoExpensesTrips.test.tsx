/** @jest-environment jsdom */

import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { DevelopmentDemo, DemoButton } from "@/components/auth/DevelopmentDemo";
import { useDemoTrips } from "@/components/auth/DemoTrips";
import { TripProvider } from "@/context/TripContext";
import { ExpenseProvider } from "@/context/ExpenseContext";
import { LocaleProvider } from "@/context/LocaleContext";
import { useTrip } from "@/hooks/useTrip";
import { useExpense } from "@/hooks/useExpense";
import TripsPage from "@/app/trips/page";
import TripDetailPage from "@/app/trips/[id]/page";
import TripSummaryPage from "@/app/trips/[id]/summary/page";
import ExpensesPage from "@/app/expenses/page";
import * as supabaseQueries from "@/lib/supabase/queries";
import * as supabaseClient from "@/lib/supabase/client";
import type { Expense } from "@/types/expense";
import type { Trip } from "@/types/trip";

const mockRouter = { replace: jest.fn(), push: jest.fn() };
let mockParams: { id?: string } = {};

jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  useParams: () => mockParams,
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
  useAccessToken: () => null,
  useSessionWallet: () => null,
  useSession: () => ({
    sessionToken: null,
    walletAddress: null,
    isAuthenticated: false,
  }),
}));

jest.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ isAuthenticated: false, user: null, isLoading: false }),
}));

jest.mock("@/hooks/useWallet", () => ({
  useWallet: () => ({
    publicKey: null,
    isConnected: false,
    isConnecting: false,
  }),
}));

jest.mock("@/context/WalletContext", () => ({
  useWalletContext: () => ({
    publicKey: null,
    isConnected: false,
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

jest.mock("@/components/ui/Modal", () => ({
  Modal: ({ open, title, children }: any) =>
    open ? (
      <div role="dialog" aria-label={title}>
        {title && <h2>{title}</h2>}
        {children}
      </div>
    ) : null,
  ModalFooter: ({ children }: any) => <div>{children}</div>,
}));

jest.mock("@/lib/supabase/queries", () => {
  const actual = jest.requireActual("@/lib/supabase/queries");
  return {
    ...actual,
    fetchTrips: jest.fn(async () => []),
    fetchExpenses: jest.fn(async () => []),
    insertTrip: jest.fn(),
    createTripFromCopyRow: jest.fn(),
    updateTripRow: jest.fn(),
    deleteTripRow: jest.fn(),
    addExpenseIdToTrip: jest.fn(),
    updateExpenseRow: jest.fn(),
    deleteExpenseRow: jest.fn(),
    detachExpenseFromTrips: jest.fn(),
  };
});

jest.mock("@/lib/contacts/queries", () => ({
  fetchContacts: jest.fn(async () => []),
  fetchWalletChanges: jest.fn(async () => []),
}));

jest.mock("@/lib/supabase/client", () => {
  const actual = jest.requireActual("@/lib/supabase/client");
  return {
    ...actual,
    requireAuthenticatedClient: jest.fn(() => {
      throw new Error("Unexpected Supabase write or read during demo mode");
    }),
  };
});

function renderDemoApp(ui: React.ReactNode) {
  return render(
    <LocaleProvider>
      <WalletAndProviders>{ui}</WalletAndProviders>
    </LocaleProvider>,
  );
}

function WalletAndProviders({ children }: { children: React.ReactNode }) {
  return (
    <ExpenseProvider>
      <TripProvider>
        <DevelopmentDemo>
          <DemoButton />
          {children}
        </DevelopmentDemo>
      </TripProvider>
    </ExpenseProvider>
  );
}

const MEMBERS = [
  { id: "m-suman", name: "Suman", weight: 2 },
  { id: "m-asha", name: "Asha", weight: 1 },
];

const USDC_ASSET = "USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

function assertNoSupabaseWrites() {
  expect(supabaseQueries.insertTrip).not.toHaveBeenCalled();
  expect(supabaseQueries.updateTripRow).not.toHaveBeenCalled();
  expect(supabaseQueries.deleteTripRow).not.toHaveBeenCalled();
  expect(supabaseQueries.addExpenseIdToTrip).not.toHaveBeenCalled();
  expect(supabaseQueries.updateExpenseRow).not.toHaveBeenCalled();
  expect(supabaseQueries.deleteExpenseRow).not.toHaveBeenCalled();
  expect(supabaseQueries.detachExpenseFromTrips).not.toHaveBeenCalled();
  expect(supabaseClient.requireAuthenticatedClient).not.toHaveBeenCalled();
}

beforeEach(() => {
  jest.replaceProperty(process, "env", { ...process.env, NODE_ENV: "development" });
  mockParams = {};
  jest.clearAllMocks();
  sessionStorage.clear();
  localStorage.clear();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("Demo expenses linked to demo trips (#517)", () => {
  it("records lunch on one of two trips, handles unequal shares and mixed assets across card/detail/summary, updates consistently, and detaches on delete", async () => {
    let tripApi!: ReturnType<typeof useTrip>;
    let expenseApi!: ReturnType<typeof useExpense>;
    function Probe() {
      tripApi = useTrip();
      expenseApi = useExpense();
      return null;
    }

    const trip1: Trip = {
      id: "trip-tokyo",
      name: "Tokyo Trip",
      members: MEMBERS,
      expenseIds: [],
      createdAt: "2026-10-01T00:00:00.000Z",
      settled: false,
    };
    const trip2: Trip = {
      id: "trip-cabin",
      name: "Weekend Cabin",
      members: MEMBERS,
      expenseIds: ["exp-firewood"],
      createdAt: "2026-10-02T00:00:00.000Z",
      settled: false,
    };
    const firewood: Expense = {
      id: "exp-firewood",
      title: "Firewood",
      totalAmount: "12.0000000",
      currency: "XLM",
      settlementAsset: "native",
      splitMode: "equal",
      paidByMemberId: "m-suman",
      members: MEMBERS,
      shares: [{ memberId: "m-asha", name: "Asha", amount: "6.0000000", paid: false }],
      createdAt: "2026-10-02T01:00:00.000Z",
      settled: false,
    };

    const view = renderDemoApp(
      <>
        <Probe />
        <TripsPage />
      </>,
    );
    fireEvent.click(screen.getByText("Try demo"));

    await act(async () => {
      await tripApi.addTrip(trip1);
      await tripApi.addTrip(trip2);
      await expenseApi.addExpense(firewood);
    });

    // Record lunch from Tokyo Trip's expense tab with unequal shares (weights 2:1 -> 20 / 10).
    mockParams = { id: "trip-tokyo" };
    view.rerender(
      <LocaleProvider>
        <WalletAndProviders>
          <Probe />
          <TripDetailPage />
        </WalletAndProviders>
      </LocaleProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /add expense/i }));
    fireEvent.change(screen.getByLabelText(/expense title/i), { target: { value: "Lunch" } });
    fireEvent.change(screen.getByLabelText(/total amount/i), { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "custom" }));
    await act(async () => {
      fireEvent.submit(screen.getByRole("button", { name: /create expense/i }).closest("form")!);
    });

    const lunch = expenseApi.expenses.find((e) => e.title === "Lunch")!;
    expect(lunch).toBeTruthy();
    expect(lunch.shares).toHaveLength(1);
    expect(lunch.shares[0].amount).toBe("10.0000000");
    expect(tripApi.getTrip("trip-tokyo")!.expenseIds).toEqual([lunch.id]);
    expect(tripApi.getTrip("trip-cabin")!.expenseIds).toEqual(["exp-firewood"]);

    // Retrying attachment never counts the bill twice.
    await act(async () => {
      await tripApi.addExpenseToTrip("trip-tokyo", lunch.id);
    });
    expect(tripApi.getTrip("trip-tokyo")!.expenseIds).toEqual([lunch.id]);

    // Add a second expense in a different settlement asset (USDC) with unequal shares (weights 2:1 -> 10 / 5).
    const museumUsdc: Expense = {
      id: "exp-museum",
      title: "Museum Tickets",
      totalAmount: "15.0000000",
      currency: "USDC",
      settlementAsset: USDC_ASSET,
      splitMode: "custom",
      paidByMemberId: "m-suman",
      members: MEMBERS,
      shares: [{ memberId: "m-asha", name: "Asha", amount: "5.0000000", paid: false }],
      createdAt: "2026-10-03T01:00:00.000Z",
      settled: false,
    };
    await act(async () => {
      await expenseApi.addExpense(museumUsdc);
      await tripApi.addExpenseToTrip("trip-tokyo", "exp-museum");
    });

    // Change Lunch amount from 30 -> 45 XLM via the single canonical record.
    fireEvent.click(screen.getByText("Lunch"));
    fireEvent.click(screen.getByRole("button", { name: /edit amount/i }));
    fireEvent.change(screen.getByLabelText(/edit amount for lunch/i), {
      target: { value: "45" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /save amount/i }));
    });

    expect(expenseApi.getExpense(lunch.id)!.totalAmount).toBe("45.0000000");

    // Detailed breakdown shows both asset totals (USDC 15 + XLM 45).
    const detailText = document.body.textContent?.replace(/\u00a0/g, " ") ?? "";
    expect(detailText).toContain("USDC 15.0000");
    expect(detailText).toContain("XLM 45.0000");

    // General expense list shows Lunch once (45 XLM) alongside Museum Tickets and Firewood.
    view.rerender(
      <LocaleProvider>
        <WalletAndProviders>
          <Probe />
          <ExpensesPage />
        </WalletAndProviders>
      </LocaleProvider>,
    );
    expect(screen.getAllByText("Lunch")).toHaveLength(1);
    expect(screen.getByText("3 expenses")).toBeTruthy();

    // Trip cards on /trips show Tokyo Trip's updated per-asset totals while Weekend Cabin keeps 12 XLM.
    view.rerender(
      <LocaleProvider>
        <WalletAndProviders>
          <Probe />
          <TripsPage />
        </WalletAndProviders>
      </LocaleProvider>,
    );
    const tokyoCard = screen.getByText("Tokyo Trip").closest("a")!.textContent?.replace(/\u00a0/g, " ");
    const cabinCard = screen.getByText("Weekend Cabin").closest("a")!.textContent?.replace(/\u00a0/g, " ");
    expect(tokyoCard).toContain("USDC 15.0000");
    expect(tokyoCard).toContain("XLM 45.0000");
    expect(cabinCard).toContain("XLM 12.0000");

    // Printable summary renders matching per-asset tables and unequal shares.
    view.rerender(
      <LocaleProvider>
        <WalletAndProviders>
          <Probe />
          <TripSummaryPage />
        </WalletAndProviders>
      </LocaleProvider>,
    );
    expect(screen.getByText(/XLM — total 45\.0000000 XLM/)).toBeTruthy();
    expect(screen.getByText(new RegExp(`${USDC_ASSET} — total 15\\.0000000 ${USDC_ASSET}`))).toBeTruthy();
    expect(screen.getByText(/Lunch — 45\.0000000 XLM/)).toBeTruthy();
    expect(screen.getByText(/Museum Tickets — 15\.0000000/)).toBeTruthy();

    // Removing Lunch detaches its stale reference from Tokyo Trip and removes its XLM contribution everywhere.
    await act(async () => {
      await expenseApi.deleteExpense(lunch.id);
    });
    expect(tripApi.getTrip("trip-tokyo")!.expenseIds).toEqual(["exp-museum"]);
    expect(screen.queryByText(/XLM — total/)).toBeNull();
    expect(screen.getByText(new RegExp(`${USDC_ASSET} — total 15\\.0000000 ${USDC_ASSET}`))).toBeTruthy();

    assertNoSupabaseWrites();
    expect(localStorage.length).toBe(0);
  });

  it("retries an interrupted attachment after refresh and provides recovery when the target trip disappeared", async () => {
    let tripApi!: ReturnType<typeof useTrip>;
    let demoTripsApi!: ReturnType<typeof useDemoTrips>;
    let expenseApi!: ReturnType<typeof useExpense>;
    function Probe() {
      tripApi = useTrip();
      demoTripsApi = useDemoTrips();
      expenseApi = useExpense();
      return null;
    }

    const view = renderDemoApp(
      <>
        <Probe />
        <TripDetailPage />
      </>,
    );
    fireEvent.click(screen.getByText("Try demo"));

    await act(async () => {
      await tripApi.addTrip({
        id: "trip-1",
        name: "First Trip",
        members: MEMBERS,
        expenseIds: [],
        createdAt: "2026-10-01T00:00:00.000Z",
        settled: false,
      });
      await tripApi.addTrip({
        id: "trip-2",
        name: "Backup Trip",
        members: MEMBERS,
        expenseIds: [],
        createdAt: "2026-10-02T00:00:00.000Z",
        settled: false,
      });
      await expenseApi.addExpense({
        id: "exp-train",
        title: "Train Ticket",
        totalAmount: "18.0000000",
        currency: "XLM",
        settlementAsset: "native",
        splitMode: "equal",
        paidByMemberId: "m-suman",
        members: MEMBERS,
        shares: [{ memberId: "m-asha", name: "Asha", amount: "9.0000000", paid: false }],
        createdAt: "2026-10-03T00:00:00.000Z",
        settled: false,
      });
    });

    // Simulate a refresh between saving the expense and recording the trip link.
    act(() => {
      demoTripsApi!.queuePendingTripLink("trip-1", "exp-train", "Train Ticket");
    });

    mockParams = { id: "trip-1" };
    view.unmount();

    renderDemoApp(
      <>
        <Probe />
        <TripDetailPage />
      </>,
    );

    expect(screen.getByText(/“Train Ticket” was saved, but not yet linked to this trip/i)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /retry attachment/i }));
    });
    expect(tripApi.getTrip("trip-1")!.expenseIds).toEqual(["exp-train"]);
    expect(screen.queryByText(/not yet linked to this trip/i)).toBeNull();

    // Now simulate a pending attachment whose target trip disappeared in the meantime.
    await act(async () => {
      await expenseApi.addExpense({
        id: "exp-ferry",
        title: "Ferry Pass",
        totalAmount: "24.0000000",
        currency: "XLM",
        settlementAsset: "native",
        splitMode: "equal",
        paidByMemberId: "m-suman",
        members: MEMBERS,
        shares: [{ memberId: "m-asha", name: "Asha", amount: "12.0000000", paid: false }],
        createdAt: "2026-10-04T00:00:00.000Z",
        settled: false,
      });
    });
    act(() => {
      demoTripsApi!.queuePendingTripLink("trip-1", "exp-ferry", "Ferry Pass");
    });
    await act(async () => {
      await tripApi.deleteTrip("trip-1");
    });

    expect(screen.getByText("Trip not found.")).toBeTruthy();
    expect(screen.getByText(/“Ferry Pass” was saved, but its target trip no longer exists/i)).toBeTruthy();
    expect(screen.getByRole("link", { name: /view in expenses/i }).getAttribute("href")).toBe("/expenses");

    // Recover by attaching the saved expense to Backup Trip.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /attach to trip/i }));
    });
    expect(tripApi.getTrip("trip-2")!.expenseIds).toEqual(["exp-ferry"]);
    assertNoSupabaseWrites();
  });
});
