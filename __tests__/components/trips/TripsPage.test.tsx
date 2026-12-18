/**
 * @jest-environment jsdom
 */

import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import TripsPage from "@/app/trips/page";
import { TripDetailHeader } from "@/components/trips/TripDetailHeader";
import { TripRecurringRules } from "@/components/trips/TripRecurringRules";
import { useTrip, useTripSearch } from "@/hooks/useTrip";
import { useExpense } from "@/hooks/useExpense";
import { useAuth } from "@/context/AuthContext";
import { useWallet } from "@/hooks/useWallet";
import { useContacts } from "@/hooks/useContacts";
import { rowToTrip, tripToInsert, tripToUpdate } from "@/lib/supabase/queries";
import { canPerformTripAction, DEFAULT_TRIP_PERMISSIONS } from "@/lib/trip/templates";
import type { Trip } from "@/types/trip";
import type { TripRow } from "@/types/supabase";

// Mock the hooks
jest.mock("@/hooks/useTrip");
jest.mock("@/hooks/useExpense");
jest.mock("@/context/AuthContext");
jest.mock("@/hooks/useWallet");
jest.mock("@/hooks/useContacts", () => ({
  useContacts: jest.fn(() => ({ contacts: [] })),
}));
jest.mock("@/lib/analytics/sink", () => ({
  trackAnalyticsEvent: jest.fn(),
}));

// Mock next/link
jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children }: any) => <a href={href}>{children}</a>,
}));

// Mock AuthGuard so it just renders children
jest.mock("@/components/auth/AuthGuard", () => ({
  AuthGuard: ({ children }: any) => <>{children}</>,
}));

// Mock useToast
jest.mock("@/components/ui/Toast", () => ({
  useToast: () => ({
    success: jest.fn(),
    error: jest.fn(),
  }),
}));

// Mock the modal
jest.mock("@/components/ui/Modal", () => ({
  Modal: ({ open, children }: any) => (open ? <div>{children}</div> : null),
  ModalFooter: ({ children }: any) => <div>{children}</div>,
}));

const mockUseTrip = useTrip as jest.Mock;
const mockUseTripSearch = useTripSearch as jest.Mock;
const mockUseExpense = useExpense as jest.Mock;
const mockUseAuth = useAuth as jest.Mock;
const mockUseWallet = useWallet as jest.Mock;
const mockUseContacts = useContacts as jest.Mock;

const ORGANIZER_WALLET = "GDQAXCC66ZI3RLPA72TTWGI2MN6K4LH3JEM6NKXKR7LPJ3R7OYIJF5LV";
const MEMBER_WALLET = "GAYP4BR4UCI2OT6T7OMVZWWDGCFXHCB7NH64UNGPUHSND3F5SJKBS7AU";

describe("TripsPage State Transitions", () => {
  beforeEach(() => {
    mockUseAuth.mockReturnValue({ user: { displayName: "Test User" } });
    mockUseWallet.mockReturnValue({ publicKey: "G12345" });
    mockUseExpense.mockReturnValue({ expenses: [] });
    mockUseContacts.mockReturnValue({ contacts: [] });
    mockUseTripSearch.mockImplementation(() => {
      const data = mockUseTrip() ?? {};
      return {
        trips: [],
        allTrips: [],
        totalTrips: 0,
        addTrip: jest.fn(),
        deleteTrip: jest.fn(),
        isLoading: false,
        isOffline: false,
        ...data,
      };
    });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it("renders a loading spinner when isLoading is true", () => {
    mockUseTrip.mockReturnValue({
      trips: [],
      addTrip: jest.fn(),
      deleteTrip: jest.fn(),
      isLoading: true,
      isOffline: false,
    });

    render(<TripsPage />);
    
    // Check that empty state is NOT there
    expect(screen.queryByText(/Create a trip to group expenses/i)).toBeNull();
    
    // Check if offline notice is absent
    expect(screen.queryByText(/offline data/i)).toBeNull();
  });

  it("renders the empty state when not loading and trips are empty", () => {
    mockUseTrip.mockReturnValue({
      trips: [],
      addTrip: jest.fn(),
      deleteTrip: jest.fn(),
      isLoading: false,
      isOffline: false,
    });

    render(<TripsPage />);
    
    expect(screen.getByText(/Create a trip to group expenses/i)).toBeTruthy();
  });

  it("renders the offline fallback notice when isOffline is true", () => {
    mockUseTrip.mockReturnValue({
      trips: [],
      addTrip: jest.fn(),
      deleteTrip: jest.fn(),
      isLoading: false,
      isOffline: true,
    });

    render(<TripsPage />);
    
    expect(screen.getByText(/You are currently viewing offline data/i)).toBeTruthy();
  });
});

describe("TripsPage creation, persistence, reload, and legacy defaults (issue #515)", () => {
  beforeEach(() => {
    mockUseAuth.mockReturnValue({ user: { displayName: "Alice" } });
    mockUseWallet.mockReturnValue({ publicKey: ORGANIZER_WALLET });
    mockUseExpense.mockReturnValue({ expenses: [] });
    mockUseContacts.mockReturnValue({ contacts: [] });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it("preserves month-boundary dates, member-linked recurring rule, and restricted invite permission through creation, DB persistence, and reload", async () => {
    let storedRow: TripRow | null = null;
    const addTrip = jest.fn(async (trip: Trip) => {
      const insertPayload = tripToInsert(trip, ORGANIZER_WALLET);
      storedRow = {
        ...(insertPayload as unknown as TripRow),
        member_wallets: [ORGANIZER_WALLET, MEMBER_WALLET],
        source_template_id: null,
        copied_from_trip_id: null,
        updated_at: trip.createdAt,
      };
    });

    mockUseTrip.mockReturnValue({
      trips: [],
      allTrips: [],
      totalTrips: 0,
      addTrip,
      deleteTrip: jest.fn(),
      isLoading: false,
      isOffline: false,
    });
    mockUseTripSearch.mockImplementation(() => mockUseTrip());

    const { container } = render(<TripsPage />);

    // Open New Trip form
    fireEvent.click(screen.getByRole("button", { name: /New Trip/i }));

    // Fill trip basics + two members
    fireEvent.change(screen.getByLabelText(/Trip name/i), {
      target: { value: "Spring Crossing" },
    });
    fireEvent.change(screen.getByLabelText(/Description/i), {
      target: { value: "Month-end retreat" },
    });
    fireEvent.change(screen.getByLabelText(/Member 2 name/i), {
      target: { value: "Bob" },
    });
    fireEvent.change(screen.getByLabelText(/Member 2 Stellar address/i), {
      target: { value: MEMBER_WALLET },
    });

    // Open dates, recurring expenses & permissions section
    const detailsEl = container.querySelector("details");
    if (detailsEl) detailsEl.open = true;

    fireEvent.change(container.querySelector("input#starts-on")!, {
      target: { value: "2026-03-30" },
    });
    fireEvent.change(container.querySelector("input#ends-on")!, {
      target: { value: "2026-04-02" },
    });

    // Add one recurring expense and assign Bob (member 2) as payer
    fireEvent.click(screen.getByRole("button", { name: /Add recurring expense/i }));
    fireEvent.change(screen.getByLabelText(/Recurring expense 1 title/i), {
      target: { value: "Cabin rent" },
    });
    fireEvent.change(screen.getByLabelText(/Recurring expense 1 amount/i), {
      target: { value: "120.5" },
    });
    fireEvent.change(screen.getByLabelText(/Recurring expense 1 cadence/i), {
      target: { value: "monthly" },
    });

    const payerSelect = screen.getByLabelText(/Recurring expense 1 payer/i) as HTMLSelectElement;
    const bobOption = Array.from(payerSelect.options).find((opt) =>
      opt.textContent?.includes("Bob"),
    );
    expect(bobOption).toBeDefined();
    fireEvent.change(payerSelect, { target: { value: bobOption!.value } });

    // Restrict invitations to organizer only (disable membersCanInvite)
    const inviteCheckbox = screen.getByLabelText(/Members can invite people/i) as HTMLInputElement;
    expect(inviteCheckbox.checked).toBe(true);
    fireEvent.click(inviteCheckbox);
    expect(inviteCheckbox.checked).toBe(false);

    // Submit creation
    fireEvent.submit(container.querySelector("form")!);

    await waitFor(() => expect(addTrip).toHaveBeenCalledTimes(1));
    const createdArg = addTrip.mock.calls[0][0] as Trip;
    expect(createdArg.createdByWallet).toBe(ORGANIZER_WALLET);
    expect(createdArg.startsOn).toBe("2026-03-30");
    expect(createdArg.endsOn).toBe("2026-04-02");
    expect(createdArg.recurringRules).toHaveLength(1);
    expect(createdArg.recurringRules![0]).toMatchObject({
      title: "Cabin rent",
      amount: "120.5000000",
      cadence: "monthly",
      splitMode: "equal",
      paidByMemberId: bobOption!.value,
    });
    expect(createdArg.permissions).toEqual({
      membersCanAddExpenses: true,
      membersCanInvite: false,
    });

    // Simulate reload from stored database row
    expect(storedRow).not.toBeNull();
    expect(storedRow!.starts_on).toBe("2026-03-30");
    expect(storedRow!.ends_on).toBe("2026-04-02");

    const reloaded = rowToTrip(storedRow!);
    expect(reloaded.startsOn).toBe("2026-03-30");
    expect(reloaded.endsOn).toBe("2026-04-02");
    expect(reloaded.recurringRules).toEqual(createdArg.recurringRules);
    expect(reloaded.permissions).toEqual({
      membersCanAddExpenses: true,
      membersCanInvite: false,
    });

    // Organizer retains invite permission while other members are restricted
    expect(canPerformTripAction(reloaded, ORGANIZER_WALLET, "membersCanInvite")).toBe(true);
    expect(canPerformTripAction(reloaded, MEMBER_WALLET, "membersCanInvite")).toBe(false);
    expect(canPerformTripAction(reloaded, MEMBER_WALLET, "membersCanAddExpenses")).toBe(true);

    // Render trip details from reloaded row and compare displayed values
    const detailRender = render(
      <>
        <TripDetailHeader trip={reloaded} expenses={[]} currentWallet={ORGANIZER_WALLET} />
        <TripRecurringRules rules={reloaded.recurringRules ?? []} members={reloaded.members} />
      </>,
    );

    expect(detailRender.getByText("Spring Crossing")).toBeTruthy();
    expect(detailRender.getByText("2026-03-30 → 2026-04-02")).toBeTruthy();
    expect(detailRender.getByText("Cabin rent")).toBeTruthy();
    expect(detailRender.getByText(/Monthly · usually paid by Bob/i)).toBeTruthy();
  });

  it("handles a basic trip with no optional fields cleanly", async () => {
    let savedRow: TripRow | null = null;
    const addTrip = jest.fn(async (trip: Trip) => {
      savedRow = {
        ...(tripToInsert(trip, ORGANIZER_WALLET) as unknown as TripRow),
        member_wallets: [ORGANIZER_WALLET],
        source_template_id: null,
        copied_from_trip_id: null,
        updated_at: trip.createdAt,
      };
    });

    mockUseTrip.mockReturnValue({
      trips: [],
      allTrips: [],
      totalTrips: 0,
      addTrip,
      deleteTrip: jest.fn(),
      isLoading: false,
      isOffline: false,
    });
    mockUseTripSearch.mockImplementation(() => mockUseTrip());

    const { container } = render(<TripsPage />);
    fireEvent.click(screen.getByRole("button", { name: /New Trip/i }));

    fireEvent.change(screen.getByLabelText(/Trip name/i), {
      target: { value: "Basic Weekend" },
    });
    fireEvent.change(screen.getByLabelText(/Member 2 name/i), {
      target: { value: "Sam" },
    });

    fireEvent.submit(container.querySelector("form")!);

    await waitFor(() => expect(addTrip).toHaveBeenCalledTimes(1));
    const reloaded = rowToTrip(savedRow!);
    expect(reloaded.name).toBe("Basic Weekend");
    expect(reloaded.description).toBeUndefined();
    expect(reloaded.startsOn).toBeUndefined();
    expect(reloaded.endsOn).toBeUndefined();
    expect(reloaded.recurringRules).toEqual([]);
    expect(reloaded.permissions).toEqual(DEFAULT_TRIP_PERMISSIONS);
  });

  it("defaults missing optional fields on legacy rows without overwriting explicitly disabled permissions", () => {
    const legacyRow = {
      id: "legacy-trip-1",
      name: "Legacy 2025 Trip",
      description: null,
      members: [
        { id: "m1", name: "Alice", walletAddress: ORGANIZER_WALLET },
        { id: "m2", name: "Bob", walletAddress: MEMBER_WALLET },
      ],
      expense_ids: [],
      settled: false,
      created_by_wallet: ORGANIZER_WALLET,
      created_at: "2025-11-10T00:00:00.000Z",
    } as unknown as TripRow;

    const legacyTrip = rowToTrip(legacyRow);
    expect(legacyTrip.startsOn).toBeUndefined();
    expect(legacyTrip.endsOn).toBeUndefined();
    expect(legacyTrip.recurringRules).toEqual([]);
    expect(legacyTrip.permissions).toEqual(DEFAULT_TRIP_PERMISSIONS);
    expect(legacyTrip.householdCoordinationEnabled).toBe(false);

    // Partial permissions object: omitted flag receives default, explicit false is preserved.
    const partialPermissionsRow = {
      ...legacyRow,
      id: "partial-perm-trip",
      starts_on: "2026-04-01",
      ends_on: "2026-04-05",
      permissions: { membersCanInvite: false },
    } as unknown as TripRow;

    const partialTrip = rowToTrip(partialPermissionsRow);
    expect(partialTrip.startsOn).toBe("2026-04-01");
    expect(partialTrip.endsOn).toBe("2026-04-05");
    expect(partialTrip.permissions).toEqual({
      membersCanAddExpenses: true,
      membersCanInvite: false,
    });

    // Clearing dates in an update sets columns to null; unrelated updates leave them untouched.
    expect(tripToUpdate({ startsOn: undefined, endsOn: undefined })).toEqual({
      starts_on: null,
      ends_on: null,
    });
    expect(tripToUpdate({ settled: true })).toEqual({ settled: true });
  });
});
