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
import type { ExpenseContextType } from "@/context/ExpenseContext";
import { useDemoTrips } from "@/components/auth/DemoTrips";
import { applyInstallment, type NewInstallment } from "@/lib/settlement/installments";
import { normalizeCategory } from "@/lib/expense/categories";
import { normalizeTags } from "@/lib/expense/tags";
import { settlementAssetOf } from "@/lib/settlement/expenseAsset";
import type { Expense } from "@/types/expense";

export const DEMO_EXPENSES_STORAGE_KEY = "StellarStar:demoExpenses";
const STORAGE_PROBE_KEY = "StellarStar:demoExpensesProbe";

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

export function normalizeDemoExpense(raw: unknown): Expense | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<Expense>;
  const title = typeof candidate.title === "string" ? candidate.title.trim() : "";
  if (!title) return null;

  return {
    id:
      typeof candidate.id === "string" && candidate.id.trim()
        ? candidate.id.trim()
        : crypto.randomUUID(),
    title,
    description:
      typeof candidate.description === "string" && candidate.description.trim()
        ? candidate.description.trim()
        : undefined,
    totalAmount:
      typeof candidate.totalAmount === "string" ? candidate.totalAmount : String(candidate.totalAmount ?? "0"),
    currency: typeof candidate.currency === "string" && candidate.currency ? candidate.currency : "XLM",
    enteredAmount:
      typeof candidate.enteredAmount === "string" ? candidate.enteredAmount : undefined,
    exchangeRate:
      typeof candidate.exchangeRate === "string" ? candidate.exchangeRate : undefined,
    exchangeRateTimestamp:
      typeof candidate.exchangeRateTimestamp === "string"
        ? candidate.exchangeRateTimestamp
        : undefined,
    exchangeRateSource:
      typeof candidate.exchangeRateSource === "string"
        ? candidate.exchangeRateSource
        : undefined,
    settlementAsset: settlementAssetOf(candidate as Expense),
    category: normalizeCategory(candidate.category),
    tags: normalizeTags(candidate.tags),
    splitMode: candidate.splitMode === "custom" ? "custom" : "equal",
    paidByMemberId: typeof candidate.paidByMemberId === "string" ? candidate.paidByMemberId : "",
    members: Array.isArray(candidate.members) ? candidate.members : [],
    shares: Array.isArray(candidate.shares) ? candidate.shares : [],
    createdAt:
      typeof candidate.createdAt === "string" && candidate.createdAt
        ? candidate.createdAt
        : new Date().toISOString(),
    settled: Boolean(candidate.settled),
    version: typeof candidate.version === "number" ? candidate.version : 1,
    updatedAt:
      typeof candidate.updatedAt === "string"
        ? candidate.updatedAt
        : undefined,
    voided: Boolean(candidate.voided),
    voidedAt: typeof candidate.voidedAt === "string" ? candidate.voidedAt : undefined,
    voidedByWallet:
      typeof candidate.voidedByWallet === "string" ? candidate.voidedByWallet : undefined,
    voidReason: typeof candidate.voidReason === "string" ? candidate.voidReason : undefined,
    correctionOfExpenseId:
      typeof candidate.correctionOfExpenseId === "string"
        ? candidate.correctionOfExpenseId
        : undefined,
    correctionType: candidate.correctionType,
    correctionReason:
      typeof candidate.correctionReason === "string" ? candidate.correctionReason : undefined,
  };
}

function readDemoExpensesFromStorage(): { expenses: Expense[]; storageAvailable: boolean } {
  if (!isSessionStorageWritable()) {
    return { expenses: [], storageAvailable: false };
  }
  try {
    const raw = window.sessionStorage.getItem(DEMO_EXPENSES_STORAGE_KEY);
    if (!raw) return { expenses: [], storageAvailable: true };
    try {
      const parsed = JSON.parse(raw);
      const expenses = Array.isArray(parsed)
        ? parsed
            .map(normalizeDemoExpense)
            .filter((expense): expense is Expense => expense !== null)
        : [];
      return { expenses, storageAvailable: true };
    } catch {
      return { expenses: [], storageAvailable: true };
    }
  } catch {
    return { expenses: [], storageAvailable: false };
  }
}

function writeDemoExpensesToStorage(expenses: Expense[]): boolean {
  try {
    if (typeof window === "undefined" || !window.sessionStorage) return false;
    window.sessionStorage.setItem(DEMO_EXPENSES_STORAGE_KEY, JSON.stringify(expenses));
    return true;
  } catch {
    return false;
  }
}

/** Removes the tab-local demo expenses collection from sessionStorage. */
export function clearDemoExpensesStorage(): void {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      window.sessionStorage.removeItem(DEMO_EXPENSES_STORAGE_KEY);
    }
  } catch {
    /* Storage may be unavailable; in-memory state is cleared separately. */
  }
}

const DemoExpensesContext = createContext<ExpenseContextType | null>(null);
DemoExpensesContext.displayName = "DemoExpensesContext";

interface DemoExpensesProviderProps {
  active: boolean;
  onStorageUnavailable?: () => void;
  children: ReactNode;
}

/**
 * Tab-local expense collection for development demo mode.
 *
 * Holds a single canonical copy of each demo expense in `sessionStorage` (with
 * an in-memory fallback when browser storage is unavailable). Trips reference
 * expenses by ID, and deleting an expense detaches stale IDs from all demo trips.
 */
export function DemoExpensesProvider({
  active,
  onStorageUnavailable,
  children,
}: DemoExpensesProviderProps) {
  const demoTrips = useDemoTrips();
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [hydrated, setHydrated] = useState(false);

  const expensesRef = useRef<Expense[]>(expenses);
  expensesRef.current = expenses;
  const prevActiveRef = useRef(active);
  const onStorageUnavailableRef = useRef(onStorageUnavailable);
  onStorageUnavailableRef.current = onStorageUnavailable;
  const demoTripsRef = useRef(demoTrips);
  demoTripsRef.current = demoTrips;

  const notifyStorageUnavailable = useCallback(() => {
    onStorageUnavailableRef.current?.();
  }, []);

  useEffect(() => {
    if (active) {
      if (!prevActiveRef.current || !hydrated) {
        const { expenses: stored, storageAvailable } = readDemoExpensesFromStorage();
        if (!storageAvailable) {
          notifyStorageUnavailable();
        } else {
          setExpenses(stored);
          expensesRef.current = stored;
        }
        setHydrated(true);
      }
    } else if (prevActiveRef.current) {
      expensesRef.current = [];
      setExpenses([]);
      setHydrated(false);
      clearDemoExpensesStorage();
    }
    prevActiveRef.current = active;
  }, [active, hydrated, notifyStorageUnavailable]);

  const commitExpenses = useCallback(
    (updater: (previous: Expense[]) => Expense[]) => {
      const next = updater(expensesRef.current);
      expensesRef.current = next;
      setExpenses(next);
      if (!writeDemoExpensesToStorage(next)) {
        notifyStorageUnavailable();
      }
    },
    [notifyStorageUnavailable],
  );

  const addExpense = useCallback(
    async (expense: Expense): Promise<{ queued: boolean }> => {
      const normalized = normalizeDemoExpense({
        ...expense,
        id: expense.id?.trim() || crypto.randomUUID(),
        createdAt: expense.createdAt || new Date().toISOString(),
        settled: Boolean(expense.settled),
      });
      if (!normalized) {
        throw new Error("Expense title is required.");
      }
      commitExpenses((previous) =>
        previous.some((e) => e.id === normalized.id) ? previous : [normalized, ...previous],
      );
      return { queued: false };
    },
    [commitExpenses],
  );

  const updateExpense = useCallback(
    async (id: string, updates: Partial<Expense>) => {
      const existing = expensesRef.current.find((e) => e.id === id);
      if (!existing) {
        throw new Error("That expense no longer exists.");
      }
      const merged = normalizeDemoExpense({
        ...existing,
        ...updates,
        id: existing.id,
        updatedAt: new Date().toISOString(),
      });
      if (!merged) {
        throw new Error("Expense title is required.");
      }
      commitExpenses((previous) => previous.map((e) => (e.id === id ? merged : e)));
    },
    [commitExpenses],
  );

  const deleteExpense = useCallback(
    async (id: string) => {
      commitExpenses((previous) => previous.filter((e) => e.id !== id));
      demoTripsRef.current?.detachExpenseFromAllTrips(id);
    },
    [commitExpenses],
  );

  const voidExpense = useCallback(
    async (id: string, reason: string): Promise<Expense> => {
      const existing = expensesRef.current.find((e) => e.id === id);
      if (!existing) {
        throw new Error("That expense no longer exists.");
      }
      const next: Expense = {
        ...existing,
        voided: true,
        voidReason: reason,
        voidedAt: new Date().toISOString(),
        voidedByWallet: "DEMO",
        updatedAt: new Date().toISOString(),
      };
      commitExpenses((previous) => previous.map((e) => (e.id === id ? next : e)));
      return next;
    },
    [commitExpenses],
  );

  const createCorrection = useCallback(
    async (correction: Expense): Promise<Expense> => {
      const normalized = normalizeDemoExpense({
        ...correction,
        id: correction.id?.trim() || crypto.randomUUID(),
        createdAt: correction.createdAt || new Date().toISOString(),
      });
      if (!normalized) {
        throw new Error("Correction title is required.");
      }
      commitExpenses((previous) => [normalized, ...previous]);
      return normalized;
    },
    [commitExpenses],
  );

  const markSharePaid = useCallback(
    async (expenseId: string, memberId: string, txHash: string) => {
      const existing = expensesRef.current.find((e) => e.id === expenseId);
      if (!existing) {
        throw new Error("That expense no longer exists.");
      }
      const nextShares = existing.shares.map((share) =>
        share.memberId === memberId ? { ...share, paid: true, txHash } : share,
      );
      const allPaid = nextShares.length > 0 && nextShares.every((share) => share.paid);
      const next: Expense = {
        ...existing,
        shares: nextShares,
        settled: allPaid,
        updatedAt: new Date().toISOString(),
      };
      commitExpenses((previous) => previous.map((e) => (e.id === expenseId ? next : e)));
    },
    [commitExpenses],
  );

  const recordShareInstallment = useCallback(
    async (
      expenseId: string,
      memberId: string,
      installment: NewInstallment,
    ): Promise<Expense> => {
      const existing = expensesRef.current.find((e) => e.id === expenseId);
      if (!existing) {
        throw new Error("That expense no longer exists.");
      }
      const nextShares = existing.shares.map((share) => {
        if (share.memberId !== memberId) return share;
        const applied = applyInstallment(share, installment);
        if (!applied.ok) {
          throw new Error(applied.message);
        }
        return applied.share;
      });
      const allPaid = nextShares.length > 0 && nextShares.every((share) => share.paid);
      const next: Expense = {
        ...existing,
        shares: nextShares,
        settled: allPaid,
        updatedAt: new Date().toISOString(),
      };
      commitExpenses((previous) => previous.map((e) => (e.id === expenseId ? next : e)));
      return next;
    },
    [commitExpenses],
  );

  const getExpense = useCallback(
    (id: string) => expensesRef.current.find((e) => e.id === id),
    [],
  );

  const syncExpenseDrafts = useCallback(async () => {}, []);
  const discardExpenseDraft = useCallback(() => {}, []);

  const refresh = useCallback(async () => {
    const { expenses: stored, storageAvailable } = readDemoExpensesFromStorage();
    if (!storageAvailable) {
      notifyStorageUnavailable();
      return;
    }
    expensesRef.current = stored;
    setExpenses(stored);
  }, [notifyStorageUnavailable]);

  const value = useMemo<ExpenseContextType>(
    () => ({
      expenses,
      addExpense,
      expenseDrafts: [],
      syncExpenseDrafts,
      discardExpenseDraft,
      updateExpense,
      deleteExpense,
      voidExpense,
      createCorrection,
      markSharePaid,
      recordShareInstallment,
      getExpense,
      isLoading: active && !hydrated,
      isOffline: false,
      error: null,
      needsSetup: false,
      refresh,
    }),
    [
      expenses,
      addExpense,
      syncExpenseDrafts,
      discardExpenseDraft,
      updateExpense,
      deleteExpense,
      voidExpense,
      createCorrection,
      markSharePaid,
      recordShareInstallment,
      getExpense,
      active,
      hydrated,
      refresh,
    ],
  );

  return (
    <DemoExpensesContext.Provider value={active ? value : null}>
      {children}
    </DemoExpensesContext.Provider>
  );
}

export function useDemoExpenses(): ExpenseContextType | null {
  return useContext(DemoExpensesContext);
}
