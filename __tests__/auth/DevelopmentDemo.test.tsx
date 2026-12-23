/** @jest-environment jsdom */

import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DevelopmentDemo, DemoButton } from "@/components/auth/DevelopmentDemo";
import { DEMO_TRIPS_STORAGE_KEY } from "@/components/auth/DemoTrips";
import { AuthGuard } from "@/components/auth/AuthGuard";
import { TripProvider } from "@/context/TripContext";
import { LocaleProvider } from "@/context/LocaleContext";
import { useTrip, useTripSearch } from "@/hooks/useTrip";
import TripsPage from "@/app/trips/page";
import TripDetailPage from "@/app/trips/[id]/page";
import * as supabaseQueries from "@/lib/supabase/queries";
import * as supabaseClient from "@/lib/supabase/client";

const mockRouter = { replace: jest.fn(), push: jest.fn() };
let mockParams: { id?: string } = {};
let mockToken: string | null = null;
let mockLoading = false;
let mockPublicKey: string | null = null;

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
  useAccessToken: () => mockToken,
  useSessionWallet: () => (mockToken ? mockPublicKey : null),
  useSession: () => ({
    sessionToken: mockToken,
    walletAddress: mockToken ? mockPublicKey : null,
    isAuthenticated: Boolean(mockToken),
  }),
}));

jest.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ isAuthenticated: false, user: null, isLoading: mockLoading }),
}));

jest.mock("@/hooks/useWallet", () => ({
  useWallet: () => ({
    publicKey: mockPublicKey,
    isConnected: Boolean(mockPublicKey),
    isConnecting: false,
  }),
}));

jest.mock("@/context/WalletContext", () => ({
  useWalletContext: () => ({
    publicKey: mockPublicKey,
    isConnected: Boolean(mockPublicKey),
    isConnecting: false,
  }),
}));

jest.mock("@/hooks/useExpense", () => ({
  useExpense: () => ({ expenses: [], isLoading: false, isOffline: false }),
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
    insertTrip: jest.fn(),
    createTripFromCopyRow: jest.fn(),
    updateTripRow: jest.fn(),
    deleteTripRow: jest.fn(),
    addExpenseIdToTrip: jest.fn(),
    appendTripChoreCompletionRow: jest.fn(),
    fetchTripTemplates: jest.fn(async () => []),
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

function preview() {
  return (
    <DevelopmentDemo>
      <DemoButton />
      <AuthGuard>Protected page</AuthGuard>
    </DevelopmentDemo>
  );
}

function renderWithProviders(ui: React.ReactNode) {
  return render(
    <LocaleProvider>
      <TripProvider>
        <DevelopmentDemo>
          <DemoButton />
          {ui}
        </DevelopmentDemo>
      </TripProvider>
    </LocaleProvider>,
  );
}

function assertNoSupabaseTripWrites() {
  expect(supabaseQueries.insertTrip).not.toHaveBeenCalled();
  expect(supabaseQueries.createTripFromCopyRow).not.toHaveBeenCalled();
  expect(supabaseQueries.updateTripRow).not.toHaveBeenCalled();
  expect(supabaseQueries.deleteTripRow).not.toHaveBeenCalled();
  expect(supabaseQueries.addExpenseIdToTrip).not.toHaveBeenCalled();
  expect(supabaseQueries.appendTripChoreCompletionRow).not.toHaveBeenCalled();
  expect(supabaseClient.requireAuthenticatedClient).not.toHaveBeenCalled();
}

beforeEach(() => {
  jest.replaceProperty(process, "env", { ...process.env, NODE_ENV: "development" });
  mockToken = null;
  mockLoading = false;
  mockPublicKey = null;
  mockParams = {};
  jest.clearAllMocks();
  sessionStorage.clear();
  localStorage.clear();
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it("opens guarded pages without credentials, survives reload and exits", () => {
  const first = render(preview());
  expect(mockRouter.push).toHaveBeenCalledWith("/auth");
  fireEvent.click(screen.getByText("Try demo"));
  expect(mockRouter.replace).toHaveBeenCalledWith("/dashboard");
  expect(screen.getByText("Protected page")).toBeTruthy();
  first.unmount();
  mockRouter.push.mockClear();
  mockLoading = true;
  const second = render(preview());
  mockLoading = false;
  second.rerender(preview());
  expect(screen.getByText("Protected page")).toBeTruthy();
  expect(mockRouter.push).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Exit demo"));
  expect(screen.queryByText("Protected page")).toBeNull();
  expect(sessionStorage.getItem("StellarStar:developmentDemo")).toBeNull();
  expect(mockRouter.replace).toHaveBeenCalledWith("/auth");
});

it("ignores saved demo state in production", () => {
  jest.replaceProperty(process, "env", { ...process.env, NODE_ENV: "production" });
  sessionStorage.setItem("StellarStar:developmentDemo", "1");
  render(preview());
  expect(screen.queryByText("Try demo")).toBeNull();
  expect(screen.queryByText("Protected page")).toBeNull();
  expect(mockRouter.push).toHaveBeenCalledWith("/auth");
});

it("retires the demo when a wallet session appears", () => {
  const view = render(preview());
  fireEvent.click(screen.getByText("Try demo"));
  mockToken = "session";
  view.rerender(preview());
  expect(screen.queryByText("Exit demo")).toBeNull();
  expect(sessionStorage.getItem("StellarStar:developmentDemo")).toBeNull();
});

describe("DemoTrips collection and trip lifecycle", () => {
  it("validates, creates, retains dates/preferences/members, opens by ID after refresh, and never hits Supabase or localStorage", async () => {
    const view = renderWithProviders(<TripsPage />);
    fireEvent.click(screen.getByText("Try demo"));

    expect(screen.getByText("No trips yet")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /new trip/i }));

    // Trigger normal TripForm validation before filling valid fields.
    fireEvent.submit(screen.getByRole("button", { name: "Create Trip" }).closest("form")!);
    expect(screen.getByText("Trip name is required")).toBeTruthy();
    expect(screen.getByText("Add at least 2 members")).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/^Trip name/), { target: { value: "Kyoto Autumn" } });
    fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Temples and ramen" } });
    fireEvent.change(screen.getByLabelText(/^Member 1 name/), { target: { value: "Suman" } });
    fireEvent.change(screen.getByLabelText(/^Member 2 name/), { target: { value: "Asha" } });
    fireEvent.change(screen.getByLabelText("Starts on"), { target: { value: "2026-10-10" } });
    fireEvent.change(screen.getByLabelText("Ends on"), { target: { value: "2026-10-08" } });

    fireEvent.submit(screen.getByRole("button", { name: "Create Trip" }).closest("form")!);
    expect(screen.getByText("End date must be on or after the start date")).toBeTruthy();

    // Fix dates and customize preferences.
    fireEvent.change(screen.getByLabelText("Ends on"), { target: { value: "2026-10-15" } });
    const addExpensesToggle = screen.getByLabelText(/Members can add expenses/i) as HTMLInputElement;
    const inviteToggle = screen.getByLabelText(/Members can invite people/i) as HTMLInputElement;
    fireEvent.click(addExpensesToggle);
    fireEvent.click(inviteToggle);
    expect(addExpensesToggle.checked).toBe(false);
    expect(inviteToggle.checked).toBe(false);

    fireEvent.submit(screen.getByRole("button", { name: "Create Trip" }).closest("form")!);

    const tripCardLink = screen.getByText("Kyoto Autumn").closest("a");
    expect(tripCardLink).toBeTruthy();
    const href = tripCardLink!.getAttribute("href") ?? "";
    const createdId = href.replace("/trips/", "");
    expect(createdId.length).toBeGreaterThan(0);

    // Separate from wallet caches and offline sync.
    expect(localStorage.length).toBe(0);
    const saved = JSON.parse(sessionStorage.getItem(DEMO_TRIPS_STORAGE_KEY) || "[]");
    expect(saved).toHaveLength(1);
    expect(saved[0].id).toBe(createdId);
    expect(saved[0].startsOn).toBe("2026-10-10");
    expect(saved[0].endsOn).toBe("2026-10-15");
    expect(saved[0].permissions).toEqual({
      membersCanAddExpenses: false,
      membersCanInvite: false,
    });
    expect(saved[0].members.map((m: { name: string }) => m.name)).toEqual(["Suman", "Asha"]);

    // Open the created trip immediately on TripDetailPage and verify itinerary screen works.
    mockParams = { id: createdId };
    view.unmount();
    const detailFirst = renderWithProviders(<TripDetailPage />);
    expect(screen.getByRole("heading", { name: "Kyoto Autumn" })).toBeTruthy();
    expect(screen.getByText("2026-10-10 → 2026-10-15")).toBeTruthy();
    expect(screen.getByText("Suman")).toBeTruthy();
    expect(screen.getByText("Asha")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /workspace/i }));
    expect(await screen.findByText("Shared Travel Workspace")).toBeTruthy();

    // Simulate a full browser refresh and reopen by ID.
    detailFirst.unmount();
    renderWithProviders(<TripDetailPage />);
    expect(screen.getByRole("heading", { name: "Kyoto Autumn" })).toBeTruthy();
    expect(screen.getByText("2026-10-10 → 2026-10-15")).toBeTruthy();

    assertNoSupabaseTripWrites();
    expect(localStorage.length).toBe(0);
  });

  it("renames a trip while a search filter is active without losing other trips", async () => {
    renderWithProviders(<TripsPage />);
    fireEvent.click(screen.getByText("Try demo"));

    const createTrip = async (name: string) => {
      const trigger = screen.queryByRole("button", { name: /new trip/i }) ??
        screen.getByRole("button", { name: /^new$/i });
      fireEvent.click(trigger);
      fireEvent.change(screen.getByLabelText(/^Trip name/), { target: { value: name } });
      fireEvent.change(screen.getByLabelText(/^Member 1 name/), { target: { value: "Suman" } });
      fireEvent.change(screen.getByLabelText(/^Member 2 name/), { target: { value: "Asha" } });
      await act(async () => {
        fireEvent.submit(screen.getByRole("button", { name: "Create Trip" }).closest("form")!);
      });
    };

    await createTrip("Kyoto Autumn");
    await createTrip("Goa Beach");

    const searchInput = screen.getByRole("searchbox", { name: /search trips/i });
    fireEvent.change(searchInput, { target: { value: "Kyoto" } });
    await waitFor(() => expect(screen.queryByText("Goa Beach")).toBeNull());
    expect(screen.getByText("Kyoto Autumn")).toBeTruthy();

    // Rename the active match so it drops out of the current search filter.
    fireEvent.click(screen.getByRole("button", { name: /edit/i }));
    fireEvent.change(screen.getByLabelText(/^Trip name/), { target: { value: "Osaka Spring" } });
    await act(async () => {
      fireEvent.submit(screen.getByRole("button", { name: "Save changes" }).closest("form")!);
    });

    expect(screen.queryByText("Kyoto Autumn")).toBeNull();
    expect(screen.getByText("No trips match your search.")).toBeTruthy();
    expect(screen.getByText("2 trips")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /clear trip search/i }));
    expect(screen.getByText("Osaka Spring")).toBeTruthy();
    expect(screen.getByText("Goa Beach")).toBeTruthy();
    assertNoSupabaseTripWrites();
  });

  it("deletes the currently selected trip and shows a clear recovery link for an old bookmark", async () => {
    let tripApi!: ReturnType<typeof useTrip>;
    function Probe() {
      tripApi = useTrip();
      return null;
    }

    const view = renderWithProviders(
      <>
        <Probe />
        <TripDetailPage />
      </>,
    );
    fireEvent.click(screen.getByText("Try demo"));

    await act(async () => {
      await tripApi.addTrip({
        id: "demo-bookmark-1",
        name: "Alpine Hut",
        members: [
          { id: "m1", name: "Suman" },
          { id: "m2", name: "Asha" },
        ],
        expenseIds: [],
        createdAt: "2026-10-01T00:00:00.000Z",
        settled: false,
      });
    });
    act(() => {
      tripApi.setActiveTripId("demo-bookmark-1");
    });

    mockParams = { id: "demo-bookmark-1" };
    view.rerender(
      <LocaleProvider>
        <TripProvider>
          <DevelopmentDemo>
            <DemoButton />
            <Probe />
            <TripDetailPage />
          </DevelopmentDemo>
        </TripProvider>
      </LocaleProvider>,
    );

    expect(screen.getByRole("heading", { name: "Alpine Hut" })).toBeTruthy();
    expect(tripApi.activeTripId).toBe("demo-bookmark-1");

    // Delete from the detail header and confirm.
    fireEvent.click(screen.getByRole("button", { name: /delete/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Delete trip" }));
    });

    expect(tripApi.activeTripId).toBeNull();
    expect(screen.getByText("Trip not found.")).toBeTruthy();
    const recoveryLink = screen.getByRole("link", { name: /back to trips/i });
    expect(recoveryLink.getAttribute("href")).toBe("/trips");

    // Visiting an unknown / stale bookmark ID shows the same recovery link.
    mockParams = { id: "stale-bookmark-999" };
    view.rerender(
      <LocaleProvider>
        <TripProvider>
          <DevelopmentDemo>
            <DemoButton />
            <Probe />
            <TripDetailPage />
          </DevelopmentDemo>
        </TripProvider>
      </LocaleProvider>,
    );
    expect(screen.getByText("Trip not found.")).toBeTruthy();
    expect(screen.getByRole("link", { name: /back to trips/i }).getAttribute("href")).toBe("/trips");

    assertNoSupabaseTripWrites();
  });

  it("preserves in-memory navigation and warns the developer when browser storage is unavailable", async () => {
    jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Storage disabled");
    });
    jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("Storage disabled");
    });

    let activeView: "list" | "detail" = "list";
    function Navigator() {
      const { trips } = useTripSearch("");
      return (
        <div>
          {activeView === "list" ? (
            <TripsPage />
          ) : (
            <TripDetailPage />
          )}
          <span data-testid="demo-trip-count">{trips.length}</span>
        </div>
      );
    }

    const view = renderWithProviders(<Navigator />);
    fireEvent.click(screen.getByText("Try demo"));

    expect(screen.getByRole("status").textContent).toMatch(/storage is unavailable/i);
    expect(screen.getByRole("status").textContent).toMatch(/refresh will clear/i);

    fireEvent.click(screen.getByRole("button", { name: /new trip/i }));
    fireEvent.change(screen.getByLabelText(/^Trip name/), { target: { value: "Memory Only Trip" } });
    fireEvent.change(screen.getByLabelText(/^Member 1 name/), { target: { value: "Suman" } });
    fireEvent.change(screen.getByLabelText(/^Member 2 name/), { target: { value: "Asha" } });
    fireEvent.submit(screen.getByRole("button", { name: "Create Trip" }).closest("form")!);

    expect(screen.getByTestId("demo-trip-count").textContent).toBe("1");
    const link = screen.getByText("Memory Only Trip").closest("a")!;
    const tripId = (link.getAttribute("href") ?? "").replace("/trips/", "");

    // Navigate to detail screen while staying in memory.
    mockParams = { id: tripId };
    activeView = "detail";
    view.rerender(
      <LocaleProvider>
        <TripProvider>
          <DevelopmentDemo>
            <DemoButton />
            <Navigator />
          </DevelopmentDemo>
        </TripProvider>
      </LocaleProvider>,
    );

    expect(screen.getByRole("heading", { name: "Memory Only Trip" })).toBeTruthy();
    assertNoSupabaseTripWrites();
  });

  it("clears demo trips on exit or real sign-in even when a wallet is already connected", async () => {
    mockPublicKey = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

    let tripApi!: ReturnType<typeof useTrip>;
    function Probe() {
      tripApi = useTrip();
      return null;
    }

    const view = renderWithProviders(
      <>
        <Probe />
        <TripsPage />
      </>,
    );

    fireEvent.click(screen.getByText("Try demo"));
    await act(async () => {
      await tripApi.addTrip({
        id: "wallet-connected-demo-trip",
        name: "Lisbon Summit",
        members: [
          { id: "m1", name: "Suman", walletAddress: mockPublicKey! },
          { id: "m2", name: "Asha" },
        ],
        expenseIds: [],
        createdAt: "2026-10-01T00:00:00.000Z",
        settled: false,
      });
    });

    expect(sessionStorage.getItem(DEMO_TRIPS_STORAGE_KEY)).toContain("Lisbon Summit");
    expect(localStorage.length).toBe(0);

    // Exit demo even while wallet remains connected -> clears demo trips collection.
    fireEvent.click(screen.getByText("Exit demo"));
    expect(sessionStorage.getItem(DEMO_TRIPS_STORAGE_KEY)).toBeNull();
    expect(tripApi.trips).toEqual([]);

    // Re-enter demo, add a trip, then sign in with a real token while wallet is connected.
    fireEvent.click(screen.getByText("Try demo"));
    await act(async () => {
      await tripApi.addTrip({
        id: "wallet-connected-demo-trip-2",
        name: "Porto Escape",
        members: [
          { id: "m1", name: "Suman", walletAddress: mockPublicKey! },
          { id: "m2", name: "Asha" },
        ],
        expenseIds: [],
        createdAt: "2026-10-02T00:00:00.000Z",
        settled: false,
      });
    });
    expect(sessionStorage.getItem(DEMO_TRIPS_STORAGE_KEY)).toContain("Porto Escape");

    mockToken = "real-session-jwt";
    view.rerender(
      <LocaleProvider>
        <TripProvider>
          <DevelopmentDemo>
            <DemoButton />
            <Probe />
            <TripsPage />
          </DevelopmentDemo>
        </TripProvider>
      </LocaleProvider>,
    );

    expect(sessionStorage.getItem(DEMO_TRIPS_STORAGE_KEY)).toBeNull();
    expect(screen.queryByText("Porto Escape")).toBeNull();
  });
});
