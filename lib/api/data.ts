import { isServerSupabaseConfigured, createServiceRoleClient } from "@/lib/supabase/server";
import {
  compareKeysetDesc,
  decodeCursor,
  isAfterCursor,
  keysetOrFilter,
  toKeysetPage,
} from "@/lib/pagination/keyset";
import type { Trip } from "@/types/trip";
import type { Expense } from "@/types/expense";
import {
  DatabaseRowMappingError,
  parseDatabaseExpenseRow,
  parseDatabaseTripRow,
} from "@/lib/api/validators";

declare global {
  var stellarStarSandboxTrips: Trip[] | undefined;
  var stellarStarSandboxExpenses: Expense[] | undefined;
}

const sandboxTrips: Trip[] = globalThis.stellarStarSandboxTrips ?? [];
globalThis.stellarStarSandboxTrips = sandboxTrips;

const sandboxExpenses: Expense[] = globalThis.stellarStarSandboxExpenses ?? [];
globalThis.stellarStarSandboxExpenses = sandboxExpenses;

export async function fetchPermittedTrips(
  walletAddress: string,
  limit = 20,
  cursor?: string | null
): Promise<{ trips: Trip[]; hasMore: boolean; nextCursor: string | null }> {
  const normalized = walletAddress.trim().toUpperCase();
  // Opaque (created_at, id) keyset cursor (#449); throws CursorError on garbage.
  const keyset = decodeCursor(cursor);

  if (isServerSupabaseConfigured()) {
    const client = createServiceRoleClient();
    if (client) {
      let query = client
        .from("trips")
        .select("*")
        .contains("member_wallets", [normalized])
        .order("created_at", { ascending: false })
        .order("id", { ascending: false });

      if (keyset) {
        query = query.or(keysetOrFilter(keyset));
      }

      const { data, error } = await query.limit(limit + 1);
      if (error) {
        throw error;
      }
      if (Array.isArray(data)) {
        const hasMore = data.length > limit;
        const sliced = data.slice(0, limit);
        const mapped: Trip[] = sliced.map((row: unknown) => parseDatabaseTripRow(row));

        const page = toKeysetPage(mapped, limit, (t) => t);
        return { trips: page.data, hasMore, nextCursor: page.pagination.nextCursor };
      }
      throw new DatabaseRowMappingError("Unexpected non-array response from trips query.");
    }
  }

  // Fallback to sandbox in-memory store
  let filtered = sandboxTrips.filter(
    (t) =>
      t.createdByWallet?.toUpperCase() === normalized ||
      t.members.some((m) => m.walletAddress?.toUpperCase() === normalized)
  );

  if (keyset) {
    filtered = filtered.filter((t) => isAfterCursor(t, keyset));
  }

  filtered.sort(compareKeysetDesc);
  const page = toKeysetPage(filtered.slice(0, limit + 1), limit, (t) => t);
  return { trips: page.data, hasMore: page.pagination.hasMore, nextCursor: page.pagination.nextCursor };
}

export async function fetchTripById(
  tripId: string,
  walletAddress: string
): Promise<Trip | null> {
  const normalized = walletAddress.trim().toUpperCase();

  if (isServerSupabaseConfigured()) {
    const client = createServiceRoleClient();
    if (client) {
      const { data, error } = await client
        .from("trips")
        .select("*")
        .eq("id", tripId)
        .single();

      if (error) {
        if ((error as { code?: string }).code === "PGRST116") return null;
        throw error;
      }
      if (!data) return null;

      const rowRecord = data as Record<string, unknown>;
      const createdByWallet =
        typeof rowRecord.created_by_wallet === "string" ? rowRecord.created_by_wallet : "";
      const memberWallets = Array.isArray(rowRecord.member_wallets)
        ? rowRecord.member_wallets.filter((w): w is string => typeof w === "string")
        : [];
      const isMember =
        createdByWallet.toUpperCase() === normalized ||
        memberWallets.map((w) => w.toUpperCase()).includes(normalized);

      if (!isMember) return null;

      return parseDatabaseTripRow(data);
    }
  }

  const found = sandboxTrips.find((t) => t.id === tripId);
  if (!found) return null;

  const isMember =
    found.createdByWallet?.toUpperCase() === normalized ||
    found.members.some((m) => m.walletAddress?.toUpperCase() === normalized);

  return isMember ? { ...found } : null;
}

export async function insertTrip(trip: Trip): Promise<Trip> {
  if (isServerSupabaseConfigured()) {
    const client = createServiceRoleClient();
    if (client) {
      const memberWallets = trip.members
        .map((m) => m.walletAddress?.trim().toUpperCase())
        .filter((w): w is string => Boolean(w));

      const insertPayload: Record<string, unknown> = {
        id: trip.id,
        name: trip.name,
        description: trip.description || null,
        members: trip.members,
        expense_ids: trip.expenseIds,
        starts_on: trip.startsOn || null,
        ends_on: trip.endsOn || null,
        settled: trip.settled,
        created_by_wallet: trip.createdByWallet?.toUpperCase() || "",
        member_wallets: memberWallets,
      };
      const tripsTable = client.from("trips") as unknown as {
        insert: (values: Record<string, unknown>) => Promise<{ error: unknown }>;
      };
      const { error } = await tripsTable.insert(insertPayload);
      if (error) {
        throw error;
      }
    }
  }

  sandboxTrips.unshift(trip);
  return trip;
}

export async function fetchExpensesForTrip(
  tripId: string,
  walletAddress: string,
  limit = 20
): Promise<{ expenses: Expense[]; hasMore: boolean }> {
  // Authorization check first
  const trip = await fetchTripById(tripId, walletAddress);
  if (!trip) return { expenses: [], hasMore: false };

  if (isServerSupabaseConfigured()) {
    const client = createServiceRoleClient();
    if (client) {
      const { data, error } = await client
        .from("expenses")
        .select("*")
        .in("id", trip.expenseIds)
        .limit(limit);

      if (error) {
        throw error;
      }
      if (Array.isArray(data)) {
        const mapped: Expense[] = data.map((row: unknown) => parseDatabaseExpenseRow(row));
        return { expenses: mapped, hasMore: false };
      }
      throw new DatabaseRowMappingError("Unexpected non-array response from expenses query.");
    }
  }

  const expenses = sandboxExpenses.filter((e) => trip.expenseIds.includes(e.id)).slice(0, limit);
  return { expenses, hasMore: false };
}

export async function insertExpense(expense: Expense, tripId: string): Promise<Expense> {
  const trip = sandboxTrips.find((t) => t.id === tripId);
  if (trip) {
    trip.expenseIds.push(expense.id);
  }
  sandboxExpenses.unshift(expense);
  return expense;
}

export function clearSandboxData(): void {
  sandboxTrips.length = 0;
  sandboxExpenses.length = 0;
}
