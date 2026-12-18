"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import Link from "next/link";
import type { TripContextType } from "@/context/TripContext";
import type { Expense, Member } from "@/types/expense";
import type { Trip } from "@/types/trip";
import {
  normalizePermissions,
  normalizeRecurringRules,
  type TripCopyRequest,
} from "@/lib/trip/templates";
import { normalizeWalletAddress } from "@/lib/trip/members";
import {
  chorePeriodKey,
  createEmptyWorkspace,
  currentChoreAssignee,
  normalizeWorkspace,
} from "@/types/workspace";

export const DEMO_TRIPS_STORAGE_KEY = "StellarStar:demoTrips";
export const DEMO_PENDING_LINKS_STORAGE_KEY = "StellarStar:demoPendingTripLinks";
const STORAGE_PROBE_KEY = "StellarStar:demoTripsProbe";

export interface PendingDemoTripLink {
  tripId: string;
  expenseId: string;
  expenseTitle?: string;
  createdAt: string;
}

function isSessionStorageWritable(): boolean {
  try {
    if (typeof window === "undefined" || !window.sessionStorage) return false;
    window.sessionStorage.setItem(STORAGE_PROBE_KEY, "1");
    window.sessionStorage.removeItem(STORAGE_PROBE_KEY);
    return true;
  } catch {
    return false;
  }
}

function normalizeMember(raw: unknown): Member | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<Member>;
  const name = typeof candidate.name === "string" ? candidate.name.trim() : "";
  if (!name) return null;
  const wallet = normalizeWalletAddress(candidate.walletAddress);
  return {
    id: typeof candidate.id === "string" && candidate.id.trim() ? candidate.id.trim() : crypto.randomUUID(),
    name,
    ...(wallet ? { walletAddress: wallet } : {}),
    ...(candidate.weight !== undefined ? { weight: candidate.weight } : {}),
    ...(candidate.role !== undefined ? { role: candidate.role } : {}),
    ...(Array.isArray(candidate.customPermissions)
      ? { customPermissions: candidate.customPermissions }
      : {}),
  };
}

export function normalizeDemoTrip(raw: unknown): Trip | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<Trip>;
  const name = typeof candidate.name === "string" ? candidate.name.trim() : "";
  if (!name) return null;

  const members = Array.isArray(candidate.members)
    ? candidate.members.map(normalizeMember).filter((m): m is Member => m !== null)
    : [];

  const expenseIds = Array.isArray(candidate.expenseIds)
    ? [...new Set(candidate.expenseIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0))]
    : [];

  return {
    id: typeof candidate.id === "string" && candidate.id.trim() ? candidate.id.trim() : crypto.randomUUID(),
    name,
    description:
      typeof candidate.description === "string" && candidate.description.trim()
        ? candidate.description.trim()
        : undefined,
    members,
    expenseIds,
    createdAt:
      typeof candidate.createdAt === "string" && candidate.createdAt
        ? candidate.createdAt
        : new Date().toISOString(),
    settled: Boolean(candidate.settled),
    createdByWallet:
      typeof candidate.createdByWallet === "string" && candidate.createdByWallet.trim()
        ? candidate.createdByWallet.trim()
        : undefined,
    startsOn:
      typeof candidate.startsOn === "string" && candidate.startsOn.trim()
        ? candidate.startsOn.trim()
        : undefined,
    endsOn:
      typeof candidate.endsOn === "string" && candidate.endsOn.trim()
        ? candidate.endsOn.trim()
        : undefined,
    recurringRules:
      candidate.recurringRules !== undefined
        ? normalizeRecurringRules(candidate.recurringRules)
        : undefined,
    permissions:
      candidate.permissions !== undefined
        ? normalizePermissions(candidate.permissions)
        : undefined,
    sourceTemplateId:
      typeof candidate.sourceTemplateId === "string" && candidate.sourceTemplateId.trim()
        ? candidate.sourceTemplateId.trim()
        : undefined,
    copiedFromTripId:
      typeof candidate.copiedFromTripId === "string" && candidate.copiedFromTripId.trim()
        ? candidate.copiedFromTripId.trim()
        : undefined,
    workspace:
      candidate.workspace !== undefined ? normalizeWorkspace(candidate.workspace) : undefined,
    householdCoordinationEnabled:
      typeof candidate.householdCoordinationEnabled === "boolean"
        ? candidate.householdCoordinationEnabled
        : undefined,
  };
}

function readDemoTripsFromStorage(): { trips: Trip[]; storageAvailable: boolean } {
  if (!isSessionStorageWritable()) {
    return { trips: [], storageAvailable: false };
  }
  try {
    const raw = window.sessionStorage.getItem(DEMO_TRIPS_STORAGE_KEY);
    if (!raw) return { trips: [], storageAvailable: true };
    try {
      const parsed = JSON.parse(raw);
      const trips = Array.isArray(parsed)
        ? parsed.map(normalizeDemoTrip).filter((trip): trip is Trip => trip !== null)
        : [];
      return { trips, storageAvailable: true };
    } catch {
      return { trips: [], storageAvailable: true };
    }
  } catch {
    return { trips: [], storageAvailable: false };
  }
}

function writeDemoTripsToStorage(trips: Trip[]): boolean {
  try {
    if (typeof window === "undefined" || !window.sessionStorage) return false;
    window.sessionStorage.setItem(DEMO_TRIPS_STORAGE_KEY, JSON.stringify(trips));
    return true;
  } catch {
    return false;
  }
}

/** Removes the tab-local demo trips collection from sessionStorage. */
export function clearDemoTripsStorage(): void {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      window.sessionStorage.removeItem(DEMO_TRIPS_STORAGE_KEY);
      window.sessionStorage.removeItem(DEMO_PENDING_LINKS_STORAGE_KEY);
    }
  } catch {
    /* Storage may be unavailable; in-memory state is cleared separately. */
  }
}

function normalizePendingLink(raw: unknown): PendingDemoTripLink | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<PendingDemoTripLink>;
  const tripId = typeof candidate.tripId === "string" ? candidate.tripId.trim() : "";
  const expenseId = typeof candidate.expenseId === "string" ? candidate.expenseId.trim() : "";
  if (!tripId || !expenseId) return null;
  return {
    tripId,
    expenseId,
    expenseTitle:
      typeof candidate.expenseTitle === "string" && candidate.expenseTitle.trim()
        ? candidate.expenseTitle.trim()
        : undefined,
    createdAt:
      typeof candidate.createdAt === "string" && candidate.createdAt
        ? candidate.createdAt
        : new Date().toISOString(),
  };
}

function readPendingLinksFromStorage(): {
  links: PendingDemoTripLink[];
  storageAvailable: boolean;
} {
  if (!isSessionStorageWritable()) {
    return { links: [], storageAvailable: false };
  }
  try {
    const raw = window.sessionStorage.getItem(DEMO_PENDING_LINKS_STORAGE_KEY);
    if (!raw) return { links: [], storageAvailable: true };
    try {
      const parsed = JSON.parse(raw);
      const links = Array.isArray(parsed)
        ? parsed
            .map(normalizePendingLink)
            .filter((link): link is PendingDemoTripLink => link !== null)
        : [];
      return { links, storageAvailable: true };
    } catch {
      return { links: [], storageAvailable: true };
    }
  } catch {
    return { links: [], storageAvailable: false };
  }
}

function writePendingLinksToStorage(links: PendingDemoTripLink[]): boolean {
  try {
    if (typeof window === "undefined" || !window.sessionStorage) return false;
    if (links.length === 0) {
      window.sessionStorage.removeItem(DEMO_PENDING_LINKS_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(DEMO_PENDING_LINKS_STORAGE_KEY, JSON.stringify(links));
    }
    return true;
  } catch {
    return false;
  }
}

export interface DemoTripsContextValue extends TripContextType {
  storageUnavailable: boolean;
  clearDemoTrips: () => void;
  detachExpenseFromAllTrips: (expenseId: string) => void;
  pendingTripLinks: PendingDemoTripLink[];
  queuePendingTripLink: (tripId: string, expenseId: string, expenseTitle?: string) => void;
  dismissPendingTripLink: (tripId: string, expenseId: string) => void;
  removePendingLinksForExpense: (expenseId: string) => void;
}

const DemoTripsContext = createContext<DemoTripsContextValue | null>(null);
DemoTripsContext.displayName = "DemoTripsContext";

interface DemoTripsProviderProps {
  active: boolean;
  onStorageUnavailable?: () => void;
  children: ReactNode;
}

/**
 * Tab-local trip collection for development demo mode.
 *
 * Stores trips in `sessionStorage` (with an in-memory fallback when browser
 * storage is unavailable) and never writes to wallet `localStorage` caches,
 * offline sync queues, or Supabase.
 */
export function DemoTripsProvider({
  active,
  onStorageUnavailable,
  children,
}: DemoTripsProviderProps) {
  const [trips, setTrips] = useState<Trip[]>([]);
  const [pendingTripLinks, setPendingTripLinks] = useState<PendingDemoTripLink[]>([]);
  const [activeTripId, setActiveTripIdState] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [storageUnavailable, setStorageUnavailable] = useState(false);

  const tripsRef = useRef<Trip[]>(trips);
  tripsRef.current = trips;
  const pendingLinksRef = useRef<PendingDemoTripLink[]>(pendingTripLinks);
  pendingLinksRef.current = pendingTripLinks;
  const activeTripIdRef = useRef<string | null>(activeTripId);
  activeTripIdRef.current = activeTripId;
  const prevActiveRef = useRef(active);
  const onStorageUnavailableRef = useRef(onStorageUnavailable);
  onStorageUnavailableRef.current = onStorageUnavailable;

  const notifyStorageUnavailable = useCallback(() => {
    setStorageUnavailable(true);
    onStorageUnavailableRef.current?.();
  }, []);

  useEffect(() => {
    if (active) {
      if (!prevActiveRef.current || !hydrated) {
        const { trips: stored, storageAvailable } = readDemoTripsFromStorage();
        const pending = readPendingLinksFromStorage();
        if (!storageAvailable || !pending.storageAvailable) {
          notifyStorageUnavailable();
        } else {
          setStorageUnavailable(false);
          setTrips(stored);
          tripsRef.current = stored;
          setPendingTripLinks(pending.links);
          pendingLinksRef.current = pending.links;
        }
        setHydrated(true);
      }
    } else if (prevActiveRef.current) {
      tripsRef.current = [];
      pendingLinksRef.current = [];
      activeTripIdRef.current = null;
      setTrips([]);
      setPendingTripLinks([]);
      setActiveTripIdState(null);
      setHydrated(false);
      clearDemoTripsStorage();
    }
    prevActiveRef.current = active;
  }, [active, hydrated, notifyStorageUnavailable]);

  const commitTrips = useCallback(
    (updater: (previous: Trip[]) => Trip[]): Trip[] => {
      const next = updater(tripsRef.current);
      tripsRef.current = next;
      setTrips(next);
      if (!writeDemoTripsToStorage(next)) {
        notifyStorageUnavailable();
      }
      return next;
    },
    [notifyStorageUnavailable],
  );

  const commitPendingLinks = useCallback(
    (updater: (previous: PendingDemoTripLink[]) => PendingDemoTripLink[]) => {
      const next = updater(pendingLinksRef.current);
      pendingLinksRef.current = next;
      setPendingTripLinks(next);
      if (!writePendingLinksToStorage(next)) {
        notifyStorageUnavailable();
      }
    },
    [notifyStorageUnavailable],
  );

  const clearDemoTrips = useCallback(() => {
    tripsRef.current = [];
    pendingLinksRef.current = [];
    activeTripIdRef.current = null;
    setTrips([]);
    setPendingTripLinks([]);
    setActiveTripIdState(null);
    clearDemoTripsStorage();
  }, []);

  const queuePendingTripLink = useCallback(
    (tripId: string, expenseId: string, expenseTitle?: string) => {
      commitPendingLinks((previous) => {
        if (previous.some((link) => link.tripId === tripId && link.expenseId === expenseId)) {
          return previous;
        }
        return [
          ...previous,
          {
            tripId,
            expenseId,
            expenseTitle: expenseTitle?.trim() || undefined,
            createdAt: new Date().toISOString(),
          },
        ];
      });
    },
    [commitPendingLinks],
  );

  const dismissPendingTripLink = useCallback(
    (tripId: string, expenseId: string) => {
      commitPendingLinks((previous) =>
        previous.filter((link) => !(link.tripId === tripId && link.expenseId === expenseId)),
      );
    },
    [commitPendingLinks],
  );

  const removePendingLinksForExpense = useCallback(
    (expenseId: string) => {
      commitPendingLinks((previous) =>
        previous.filter((link) => link.expenseId !== expenseId),
      );
    },
    [commitPendingLinks],
  );

  const detachExpenseFromAllTrips = useCallback(
    (expenseId: string) => {
      commitTrips((previous) =>
        previous.map((trip) =>
          trip.expenseIds.includes(expenseId)
            ? { ...trip, expenseIds: trip.expenseIds.filter((id) => id !== expenseId) }
            : trip,
        ),
      );
      removePendingLinksForExpense(expenseId);
    },
    [commitTrips, removePendingLinksForExpense],
  );

  const setActiveTripId = useCallback((id: string | null) => {
    activeTripIdRef.current = id;
    setActiveTripIdState(id);
  }, []);

  const isTripActive = useCallback(
    (id: string): boolean => {
      if (!id) return false;
      if (activeTripId !== null && activeTripId !== id) return false;
      const trip = trips.find((t) => t.id === id);
      if (trip) return !trip.settled;
      return activeTripId === id;
    },
    [activeTripId, trips],
  );

  const addTrip = useCallback(
    async (trip: Trip) => {
      const normalized = normalizeDemoTrip({
        ...trip,
        id: trip.id?.trim() || crypto.randomUUID(),
        createdAt: trip.createdAt || new Date().toISOString(),
        settled: Boolean(trip.settled),
        expenseIds: trip.expenseIds ?? [],
      });
      if (!normalized) {
        throw new Error("Trip name is required.");
      }
      commitTrips((previous) =>
        previous.some((t) => t.id === normalized.id) ? previous : [normalized, ...previous],
      );
    },
    [commitTrips],
  );

  const copyTrip = useCallback(
    async (request: TripCopyRequest): Promise<Trip> => {
      const existing = tripsRef.current.find((t) => t.id === request.tripId);
      if (existing) return existing;

      const created = normalizeDemoTrip({
        id: request.tripId?.trim() || crypto.randomUUID(),
        name: request.draft.name,
        description: request.draft.description || undefined,
        members: request.draft.members,
        expenseIds: [],
        createdAt: new Date().toISOString(),
        settled: false,
        startsOn: request.draft.startsOn || undefined,
        endsOn: request.draft.endsOn || undefined,
        recurringRules: normalizeRecurringRules(request.draft.recurringRules),
        permissions: normalizePermissions(request.draft.permissions),
        sourceTemplateId: request.source.kind === "template" ? request.source.id : undefined,
        copiedFromTripId: request.source.kind === "trip" ? request.source.id : undefined,
      });
      if (!created) {
        throw new Error("Trip name is required.");
      }
      commitTrips((previous) =>
        previous.some((t) => t.id === created.id)
          ? previous.map((t) => (t.id === created.id ? created : t))
          : [created, ...previous],
      );
      return created;
    },
    [commitTrips],
  );

  const updateTrip = useCallback(
    async (id: string, updates: Partial<Trip>) => {
      const existing = tripsRef.current.find((t) => t.id === id);
      if (!existing) {
        throw new Error("That trip no longer exists.");
      }
      const merged = normalizeDemoTrip({
        ...existing,
        ...updates,
        id: existing.id,
        description:
          updates.description !== undefined
            ? updates.description?.trim() || undefined
            : existing.description,
        startsOn:
          updates.startsOn !== undefined ? updates.startsOn || undefined : existing.startsOn,
        endsOn:
          updates.endsOn !== undefined ? updates.endsOn || undefined : existing.endsOn,
        recurringRules:
          updates.recurringRules !== undefined
            ? normalizeRecurringRules(updates.recurringRules)
            : existing.recurringRules,
        permissions:
          updates.permissions !== undefined
            ? normalizePermissions(updates.permissions)
            : existing.permissions,
        workspace:
          updates.workspace !== undefined
            ? normalizeWorkspace(updates.workspace)
            : existing.workspace,
      });
      if (!merged) {
        throw new Error("Trip name is required.");
      }
      commitTrips((previous) => previous.map((t) => (t.id === id ? merged : t)));
    },
    [commitTrips],
  );

  const appendChoreCompletion = useCallback(
    async (tripId: string, choreId: string): Promise<Trip> => {
      const existing = tripsRef.current.find((t) => t.id === tripId);
      if (!existing) {
        throw new Error("That trip no longer exists.");
      }
      const workspace = existing.workspace
        ? normalizeWorkspace(existing.workspace)
        : createEmptyWorkspace();
      const nextChores = workspace.chores.map((chore) => {
        if (chore.id !== choreId) return chore;
        const assignedMemberId = currentChoreAssignee(chore) ?? chore.rotationMemberIds[0] ?? "";
        return {
          ...chore,
          completionHistory: [
            ...chore.completionHistory,
            {
              completedAt: new Date().toISOString(),
              completedByWallet: existing.createdByWallet ?? "DEMO",
              assignedMemberId,
              periodKey: chorePeriodKey(chore.cadence),
            },
          ],
        };
      });
      const updatedTrip: Trip = {
        ...existing,
        workspace: {
          ...workspace,
          chores: nextChores,
          updatedAt: new Date().toISOString(),
        },
      };
      commitTrips((previous) => previous.map((t) => (t.id === tripId ? updatedTrip : t)));
      return updatedTrip;
    },
    [commitTrips],
  );

  const deleteTrip = useCallback(
    async (id: string) => {
      if (activeTripIdRef.current === id) {
        setActiveTripId(null);
      }
      commitTrips((previous) => previous.filter((t) => t.id !== id));
    },
    [commitTrips, setActiveTripId],
  );

  const addExpenseToTrip = useCallback(
    async (tripId: string, expenseId: string) => {
      const existing = tripsRef.current.find((t) => t.id === tripId);
      if (!existing) {
        throw new Error("That trip no longer exists.");
      }
      commitTrips((previous) =>
        previous.map((t) =>
          t.id === tripId
            ? {
                ...t,
                expenseIds: t.expenseIds.includes(expenseId)
                  ? t.expenseIds
                  : [...t.expenseIds, expenseId],
              }
            : t,
        ),
      );
      dismissPendingTripLink(tripId, expenseId);
    },
    [commitTrips, dismissPendingTripLink],
  );

  const settleTrip = useCallback(
    async (id: string) => {
      await updateTrip(id, { settled: true });
    },
    [updateTrip],
  );

  const getTrip = useCallback(
    (id: string) => trips.find((t) => t.id === id),
    [trips],
  );

  const refresh = useCallback(async () => {
    const { trips: stored, storageAvailable } = readDemoTripsFromStorage();
    const pending = readPendingLinksFromStorage();
    if (!storageAvailable || !pending.storageAvailable) {
      notifyStorageUnavailable();
      return;
    }
    setStorageUnavailable(false);
    tripsRef.current = stored;
    pendingLinksRef.current = pending.links;
    setTrips(stored);
    setPendingTripLinks(pending.links);
  }, [notifyStorageUnavailable]);

  const value = useMemo<DemoTripsContextValue>(
    () => ({
      trips,
      addTrip,
      copyTrip,
      updateTrip,
      appendChoreCompletion,
      deleteTrip,
      addExpenseToTrip,
      settleTrip,
      getTrip,
      activeTripId,
      setActiveTripId,
      isTripActive,
      isLoading: active && !hydrated,
      isOffline: false,
      error: null,
      needsSetup: false,
      refresh,
      storageUnavailable,
      clearDemoTrips,
      detachExpenseFromAllTrips,
      pendingTripLinks,
      queuePendingTripLink,
      dismissPendingTripLink,
      removePendingLinksForExpense,
    }),
    [
      trips,
      addTrip,
      copyTrip,
      updateTrip,
      appendChoreCompletion,
      deleteTrip,
      addExpenseToTrip,
      settleTrip,
      getTrip,
      activeTripId,
      setActiveTripId,
      isTripActive,
      active,
      hydrated,
      refresh,
      storageUnavailable,
      clearDemoTrips,
      detachExpenseFromAllTrips,
      pendingTripLinks,
      queuePendingTripLink,
      dismissPendingTripLink,
      removePendingLinksForExpense,
    ],
  );

  return (
    <DemoTripsContext.Provider value={active ? value : null}>
      {children}
    </DemoTripsContext.Provider>
  );
}

export function useDemoTrips(): DemoTripsContextValue | null {
  return useContext(DemoTripsContext);
}

interface OrphanedDemoTripAttachmentsProps {
  expenses: Expense[];
  missingTripId?: string;
}

/**
 * Recovery UI shown when a saved demo expense was queued for attachment to a
 * trip that disappeared before the link could be recorded.
 */
export function OrphanedDemoTripAttachments({
  expenses,
  missingTripId,
}: OrphanedDemoTripAttachmentsProps) {
  const demoTrips = useDemoTrips();
  const [selectedTargets, setSelectedTargets] = useState<Record<string, string>>({});

  if (!demoTrips) return null;

  const tripIds = new Set(demoTrips.trips.map((trip) => trip.id));
  const orphaned = demoTrips.pendingTripLinks.filter((link) => {
    if (missingTripId && link.tripId !== missingTripId) return false;
    return !tripIds.has(link.tripId);
  });

  if (orphaned.length === 0) return null;

  return (
    <div
      role="status"
      className="mb-6 w-full max-w-lg rounded-2xl border border-amber-200 bg-amber-50 p-4 text-left text-sm text-amber-950"
    >
      <p className="font-bold">Some saved demo expenses need a trip</p>
      <ul className="mt-2 space-y-3">
        {orphaned.map((link) => {
          const expense = expenses.find((item) => item.id === link.expenseId);
          const label = expense?.title ?? link.expenseTitle ?? "Saved expense";
          const fallbackTarget = demoTrips.trips[0]?.id ?? "";
          const targetId = selectedTargets[link.expenseId] ?? fallbackTarget;
          return (
            <li
              key={`${link.tripId}:${link.expenseId}`}
              className="rounded-xl border border-amber-200 bg-white p-3 text-xs"
            >
              <p className="font-semibold text-[#0F0F14]">
                “{label}” was saved, but its target trip no longer exists.
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {demoTrips.trips.length > 0 && (
                  <>
                    <select
                      aria-label={`Attach ${label} to another trip`}
                      value={targetId}
                      onChange={(event) =>
                        setSelectedTargets((prev) => ({
                          ...prev,
                          [link.expenseId]: event.target.value,
                        }))
                      }
                      className="rounded-lg border border-[#DDD] bg-white px-2 py-1 text-xs text-[#0F0F14]"
                    >
                      {demoTrips.trips.map((trip) => (
                        <option key={trip.id} value={trip.id}>
                          {trip.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => {
                        if (!targetId) return;
                        void demoTrips.addExpenseToTrip(targetId, link.expenseId).then(() => {
                          demoTrips.dismissPendingTripLink(link.tripId, link.expenseId);
                        });
                      }}
                      className="rounded-lg bg-[#0F0F14] px-3 py-1 font-bold text-[#2DD4BF]"
                    >
                      Attach to trip
                    </button>
                  </>
                )}
                <Link
                  href="/expenses"
                  className="rounded-lg border border-[#E5E5E5] px-2.5 py-1 font-semibold text-[#0F0F14] hover:bg-[#F5F5F5]"
                >
                  View in Expenses
                </Link>
                <button
                  type="button"
                  onClick={() => demoTrips.dismissPendingTripLink(link.tripId, link.expenseId)}
                  className="px-2 py-1 font-semibold text-amber-800 underline"
                >
                  Dismiss
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
