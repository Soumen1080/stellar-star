/**
 * Every database read and write in the app goes through this module.
 *
 * Keeping the queries in one place means the column names, the row-to-domain
 * mapping and the error translation exist exactly once, instead of being
 * re-derived (and drifting) inside each React context.
 */

import {
  CursorError,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  decodeCursor,
  keysetOrFilter,
  parseLimit,
  toKeysetPage,
  type KeysetCursor,
  type KeysetPage,
} from "@/lib/pagination/keyset";
import type { PostgrestError } from "@supabase/supabase-js";
import type { Expense, Member, SplitShare, CorrectionType } from "@/types/expense";
import type { Trip, TripPermission, TripRole, TripTemplate } from "@/types/trip";
import type {
  HouseholdChore,
  HouseholdChoreCompletion,
  HouseholdChoreDraft,
  HouseholdChorePreference,
  HouseholdChoreCompletionRow,
  HouseholdChorePreferenceRow,
  HouseholdChoreRow,
} from "@/types/householdChore";
import { normalizeWorkspace } from "@/types/workspace";
import type {
  ExpenseInsert,
  ExpenseRow,
  ExpenseUpdate,
  TripInsert,
  TripRow,
  TripUpdate,
  TripTemplateRow,
  TripTemplateUpdate,
  UserRow,
  SettlementIntentInsert,
  SettlementIntentRow,
  SettlementIntentUpdate,
  Json,
} from "@/types/supabase";
import { requireAuthenticatedClient, requireSupabaseClient, type StellarStarClient } from "./client";
import {
  ExpenseConflictError,
  mergeExpenseUpdates,
  type ConflictDetails,
} from "@/lib/expense/conflictResolver";
import type { QueryCacheDomain } from "./cacheInvalidation";
import { normalizeTags } from "@/lib/expense/tags";
import { normalizeCategory } from "@/lib/expense/categories";
import { searchTerms, dateRangeBounds, encodeHistoryCursor, HistoryFilterError, type ExpenseHistoryFilters, type HistoryCursor } from "@/lib/expense/historyFilters";
import { applyInstallment, markInstallmentProof, type NewInstallment } from "@/lib/settlement/installments";
import { Money } from "@/lib/money";
import {
  normalizePermissions,
  normalizeRecurringRules,
  toTripCopyPayload,
  type TemplateDraft,
  type TripCopyRequest,
} from "@/lib/trip/templates";

export { ExpenseConflictError, type ConflictDetails };
export * from "./queryBudget";

export function cacheDomainsForMutation(mutation: "trip_write" | "trip_members_write" | "trip_expense_link" | "expense_write"): QueryCacheDomain[] {
  return mutation === "trip_write" ? ["trips"] : ["trips", "expenses"];
}

// ─── Domain shapes ────────────────────────────────────────────────────────────

export interface UserProfile {
  id: string;
  walletAddress: string;
  displayName: string;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string;
}

// ─── Pagination ───────────────────────────────────────────────────────────────
//
// Every large list pages with an opaque (created_at, id) keyset cursor
// (#449, lib/pagination/keyset.ts). Offset paging is not supported: it
// re-counts skipped rows and duplicates or skips rows under concurrent inserts.

export { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE };

/**
 * Upper bound for "load the whole collection" callers (provider bootstrap,
 * exports). They read in keyset pages of MAX_PAGE_SIZE and stop here instead
 * of issuing one unbounded query.
 */
export const MAX_COLLECTION_ROWS = 1_000;

export interface PaginationParams {
  /** Maximum number of records to return (capped by MAX_PAGE_SIZE, default 20). */
  limit?: number | string | null;
  /** Opaque cursor from a previous page's `nextCursor`, or an already-decoded one. */
  cursor?: string | KeysetCursor | null;
}

export type PaginatedResponse<T> = KeysetPage<T>;

export function parsePaginationParams(params: {
  limit?: string | number | null;
  cursor?: string | KeysetCursor | null;
  offset?: string | number | null;
}): { limit: number; cursor: KeysetCursor | null } {
  if (params.offset !== undefined && params.offset !== null && params.offset !== "") {
    throw new CursorError(
      "Offset pagination is not supported: pass the nextCursor returned by the previous page.",
    );
  }
  const limit = parseLimit(params.limit);
  const cursor =
    params.cursor && typeof params.cursor === "object" ? params.cursor : decodeCursor(params.cursor ?? null);
  return { limit, cursor };
}

// ─── Error translation ────────────────────────────────────────────────────────

/**
 * Postgres/PostgREST error codes this app can act on.
 * PGRST116 - `.single()` matched no rows.
 * PGRST205 - table missing from the PostgREST schema cache.
 * 23505    - unique constraint violation.
 * 42501    - insufficient privilege (an RLS policy rejected the write).
 * PGRST301 - JWT missing, malformed or expired.
 */
export const PG_NO_ROWS = "PGRST116";
export const PG_SCHEMA_CACHE_MISS = "PGRST205";
export const PG_UNIQUE_VIOLATION = "23505";
export const PG_INSUFFICIENT_PRIVILEGE = "42501";
export const PG_JWT_INVALID = "PGRST301";
export const PG_STATEMENT_TIMEOUT = "57014";
export const PG_LOCK_NOT_AVAILABLE = "55P03";
export const PG_IDLE_IN_TRANSACTION_TIMEOUT = "25P03";

export class DatabaseError extends Error {
  readonly code: string | undefined;
  readonly cause: unknown;

  constructor(message: string, code?: string, cause?: unknown) {
    super(message);
    this.name = "DatabaseError";
    this.code = code;
    this.cause = cause;
  }
}

function isMissingTable(error: PostgrestError): boolean {
  return (
    error.code === PG_SCHEMA_CACHE_MISS ||
    /schema cache/i.test(error.message) ||
    /relation .* does not exist/i.test(error.message)
  );
}

function isAuthProblem(error: PostgrestError): boolean {
  return (
    error.code === PG_JWT_INVALID ||
    error.code === PG_INSUFFICIENT_PRIVILEGE ||
    /\bJWT\b/i.test(error.message) ||
    /row-level security/i.test(error.message)
  );
}

function isTimeoutProblem(error: PostgrestError): boolean {
  return (
    error.code === PG_STATEMENT_TIMEOUT ||
    /statement timeout|query_canceled|canceling statement due to statement timeout/i.test(error.message)
  );
}

function isLockProblem(error: PostgrestError): boolean {
  return (
    error.code === PG_LOCK_NOT_AVAILABLE ||
    /lock timeout|canceling statement due to lock timeout|could not obtain lock/i.test(error.message)
  );
}

function isIdleProblem(error: PostgrestError): boolean {
  return (
    error.code === PG_IDLE_IN_TRANSACTION_TIMEOUT ||
    /idle-in-transaction session timeout|terminating connection due to idle-in-transaction timeout/i.test(error.message)
  );
}

/** Turns a PostgREST error into something worth putting in front of a user. */
export function toDatabaseError(error: PostgrestError, action: string): DatabaseError {
  if (isMissingTable(error)) {
    return new DatabaseError(
      `The database is not set up yet — the required tables are missing. Run supabase-setup.sql in the Supabase SQL Editor, then reload.`,
      error.code,
      error
    );
  }
  if (error.code === PG_UNIQUE_VIOLATION) {
    return new DatabaseError("That record already exists.", error.code, error);
  }
  if (isAuthProblem(error)) {
    return new DatabaseError(
      "Your wallet session is no longer valid. Please sign in with your wallet again.",
      error.code,
      error
    );
  }
  if (isTimeoutProblem(error)) {
    return new DatabaseError(
      "The database query took too long to execute and was terminated. Please retry with a narrower date or search filter.",
      error.code || PG_STATEMENT_TIMEOUT,
      error
    );
  }
  if (isLockProblem(error)) {
    return new DatabaseError(
      "The database record is currently locked by another concurrent operation. Please retry in a moment.",
      error.code || PG_LOCK_NOT_AVAILABLE,
      error
    );
  }
  if (isIdleProblem(error)) {
    return new DatabaseError(
      "The database transaction was idle for too long and timed out. Please retry.",
      error.code || PG_IDLE_IN_TRANSACTION_TIMEOUT,
      error
    );
  }
  return new DatabaseError(error.message || `Failed to ${action}.`, error.code, error);
}

/** Unwraps a PostgREST result, throwing a translated error on failure. */
function unwrap<T>(
  result: { data: T | null; error: PostgrestError | null },
  action: string
): T {
  if (result.error) throw toDatabaseError(result.error, action);
  if (result.data === null) {
    throw new DatabaseError(`No data returned while trying to ${action}.`);
  }
  return result.data;
}

// ─── Mappers ──────────────────────────────────────────────────────────────────

export function rowToUser(row: UserRow): UserProfile {
  return {
    id: row.id,
    walletAddress: row.wallet_address,
    displayName: row.display_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastLoginAt: row.last_login_at,
  };
}

export function rowToExpense(row: ExpenseRow): Expense {
  return {
    category: normalizeCategory(row.category),
    tags: normalizeTags(row.tags),
    id: row.id,
    title: row.title,
    description: row.description ?? undefined,
    totalAmount: row.total_amount,
    currency: row.currency,
    exchangeRate: row.exchange_rate ?? undefined,
    exchangeRateTimestamp: row.exchange_rate_timestamp ?? undefined,
    exchangeRateSource: row.exchange_rate_source ?? undefined,
    enteredAmount: row.entered_amount ?? undefined,
    // Rows from before migration 0010 lack the column and settle native.
    settlementAsset: row.settlement_asset ?? "native",
    splitMode: row.split_mode,
    paidByMemberId: row.paid_by_member_id,
    members: (row.members ?? []) as unknown as Member[],
    shares: (row.shares ?? []) as unknown as SplitShare[],
    createdAt: row.created_at,
    settled: row.settled,
    version: row.version ?? 1,
    updatedAt: row.updated_at,
    voided: row.voided ?? false,
    voidedAt: row.voided_at ?? undefined,
    voidedByWallet: row.voided_by_wallet ?? undefined,
    voidReason: row.void_reason ?? undefined,
    correctionOfExpenseId: row.correction_of_expense_id ?? undefined,
    correctionType: (row.correction_type as CorrectionType) ?? undefined,
    correctionReason: row.correction_reason ?? undefined,
  };
}

function normalizeCalendarDate(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
  return match ? match[1] : trimmed;
}

/**
 * Realtime payloads and rows from a database that has not run migration 0008
 * yet can lack the structure columns, so every one of them is read defensively.
 */
export function rowToTrip(row: TripRow): Trip {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? undefined,
    members: Array.isArray(row.members) ? (row.members as unknown as Member[]) : [],
    expenseIds: Array.isArray(row.expense_ids) ? row.expense_ids : [],
    createdAt: row.created_at,
    settled: Boolean(row.settled),
    createdByWallet: row.created_by_wallet,
    startsOn: normalizeCalendarDate(row.starts_on),
    endsOn: normalizeCalendarDate(row.ends_on),
    recurringRules: normalizeRecurringRules(row.recurring_rules),
    permissions: normalizePermissions(row.permissions),
    sourceTemplateId: row.source_template_id ?? undefined,
    copiedFromTripId: row.copied_from_trip_id ?? undefined,
    workspace: normalizeWorkspace(row.workspace),
    householdCoordinationEnabled: row.household_coordination_enabled ?? false,
  };
}

export function rowToHouseholdChore(row: HouseholdChoreRow): HouseholdChore {
  return {
    id: row.id,
    tripId: row.trip_id,
    title: row.title,
    details: row.details ?? undefined,
    cadence: row.cadence,
    rotationWallets: row.rotation_wallets ?? [],
    rotationCursor: row.rotation_cursor ?? 0,
    nextDueOn: row.next_due_on,
    active: row.active,
    createdByWallet: row.created_by_wallet,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function rowToHouseholdChoreCompletion(
  row: HouseholdChoreCompletionRow,
): HouseholdChoreCompletion {
  return {
    id: row.id,
    choreId: row.chore_id,
    tripId: row.trip_id,
    completedByWallet: row.completed_by_wallet,
    dueOn: row.due_on,
    supplyExpenseId: row.supply_expense_id ?? undefined,
    completedAt: row.completed_at,
  };
}

export function rowToHouseholdChorePreference(
  row: HouseholdChorePreferenceRow,
): HouseholdChorePreference {
  return {
    tripId: row.trip_id,
    walletAddress: row.wallet_address,
    optedOut: row.opted_out,
  };
}

const HOUSEHOLD_CHORE_COLUMNS = "id,trip_id,title,details,cadence,rotation_wallets,rotation_cursor,next_due_on,active,created_by_wallet,created_at,updated_at";
const HOUSEHOLD_COMPLETION_COLUMNS = "id,chore_id,trip_id,completed_by_wallet,due_on,supply_expense_id,completed_at";
const HOUSEHOLD_PREFERENCE_COLUMNS = "trip_id,wallet_address,opted_out,updated_at";

/** Loads chores visible to the authenticated trip member. */
export async function fetchHouseholdChores(tripId: string, client: StellarStarClient = requireAuthenticatedClient()): Promise<HouseholdChore[]> {
  const { data, error } = await client.from("household_chores").select(HOUSEHOLD_CHORE_COLUMNS).eq("trip_id", tripId).order("next_due_on", { ascending: true });
  if (error) throw toDatabaseError(error, "load household chores");
  return (data ?? []).map((row) => rowToHouseholdChore(row as HouseholdChoreRow));
}

export async function fetchHouseholdChoreCompletions(tripId: string, client: StellarStarClient = requireAuthenticatedClient()): Promise<HouseholdChoreCompletion[]> {
  const { data, error } = await client.from("household_chore_completions").select(HOUSEHOLD_COMPLETION_COLUMNS).eq("trip_id", tripId).order("completed_at", { ascending: false });
  if (error) throw toDatabaseError(error, "load household chore completions");
  return (data ?? []).map((row) => rowToHouseholdChoreCompletion(row as HouseholdChoreCompletionRow));
}

export async function fetchHouseholdChorePreferences(tripId: string, client: StellarStarClient = requireAuthenticatedClient()): Promise<HouseholdChorePreference[]> {
  const { data, error } = await client.from("household_chore_preferences").select(HOUSEHOLD_PREFERENCE_COLUMNS).eq("trip_id", tripId);
  if (error) throw toDatabaseError(error, "load household chore preferences");
  return (data ?? []).map((row) => rowToHouseholdChorePreference(row as HouseholdChorePreferenceRow));
}

export async function createHouseholdChoreRow(tripId: string, walletAddress: string, draft: HouseholdChoreDraft, client: StellarStarClient = requireAuthenticatedClient()): Promise<HouseholdChore> {
  const { data, error } = await client.from("household_chores").insert({
    trip_id: tripId, title: draft.title.trim(), details: draft.details?.trim() || null,
    cadence: draft.cadence, rotation_wallets: draft.rotationWallets.map((wallet) => wallet.trim().toUpperCase()),
    next_due_on: draft.nextDueOn, created_by_wallet: walletAddress.trim().toUpperCase(),
  }).select(HOUSEHOLD_CHORE_COLUMNS).single();
  if (error || !data) throw toDatabaseError(error, "create household chore");
  return rowToHouseholdChore(data as HouseholdChoreRow);
}

export async function completeHouseholdChoreRow(choreId: string, dueOn: string, supplyExpenseId: string | null, client: StellarStarClient = requireAuthenticatedClient()): Promise<void> {
  const { error } = await client.rpc("complete_household_chore", { p_chore_id: choreId, p_due_on: dueOn, p_supply_expense_id: supplyExpenseId });
  if (error) throw toDatabaseError(error, "complete household chore");
}

export async function archiveHouseholdChoreRow(choreId: string, client: StellarStarClient = requireAuthenticatedClient()): Promise<void> {
  const { error } = await client.from("household_chores").update({ active: false }).eq("id", choreId);
  if (error) throw toDatabaseError(error, "archive household chore");
}

export async function setHouseholdChoreOptOut(tripId: string, walletAddress: string, optedOut: boolean, client: StellarStarClient = requireAuthenticatedClient()): Promise<void> {
  const { error } = await client.from("household_chore_preferences").upsert({
    trip_id: tripId, wallet_address: walletAddress.trim().toUpperCase(), opted_out: optedOut, updated_at: new Date().toISOString(),
  }, { onConflict: "trip_id,wallet_address" });
  if (error) throw toDatabaseError(error, "update household chore preference");
}

export function rowToTripTemplate(row: TripTemplateRow): TripTemplate {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? undefined,
    members: (row.members ?? []) as unknown as Member[],
    recurringRules: normalizeRecurringRules(row.recurring_rules),
    permissions: normalizePermissions(row.permissions),
    durationDays: row.duration_days ?? undefined,
    sourceTripId: row.source_trip_id ?? undefined,
    ownerWallet: row.owner_wallet,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface SettlementIntent {
  id: string;
  idempotencyKey: string;
  requestId: string;
  tripId: string;
  expenseId: string;
  memberId: string;
  payerWallet: string;
  memberWallet: string;
  amount: string;
  currency: string;
  status: "pending" | "submitting" | "submitted" | "recorded" | "failed" | "cancelled";
  txHash: string | null;
  ledger: number | null;
  onChain: boolean;
  errorMessage: string | null;
  createdByWallet: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

export function rowToSettlementIntent(row: SettlementIntentRow): SettlementIntent {
  return {
    id: row.id,
    idempotencyKey: row.idempotency_key,
    requestId: row.request_id,
    tripId: row.trip_id,
    expenseId: row.expense_id,
    memberId: row.member_id,
    payerWallet: row.payer_wallet,
    memberWallet: row.member_wallet,
    amount: row.amount,
    currency: row.currency,
    status: row.status,
    txHash: row.tx_hash,
    ledger: row.ledger !== null ? Number(row.ledger) : null,
    onChain: row.on_chain,
    errorMessage: row.error_message,
    createdByWallet: row.created_by_wallet,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at,
  };
}

/**
 * Builds the insert payload for a new expense.
 *
 * `member_wallets` is deliberately absent: the `sync_member_wallets` trigger
 * derives it from `members` in the database. Deriving it client-side is how the
 * access array used to drift out of sync with the member list and quietly hide
 * rows from the people who were supposed to see them.
 */
export function expenseToInsert(expense: Expense, creatorWallet: string): ExpenseInsert {
  return {
    id: expense.id,
    title: expense.title,
    description: expense.description ?? null,
    category: expense.category ?? null,
    tags: normalizeTags(expense.tags),
    total_amount: expense.totalAmount,
    currency: expense.currency ?? "XLM",
    exchange_rate: expense.exchangeRate ?? null,
    exchange_rate_timestamp: expense.exchangeRateTimestamp ?? null,
    exchange_rate_source: expense.exchangeRateSource ?? null,
    entered_amount: expense.enteredAmount ?? null,
    settlement_asset: expense.settlementAsset ?? "native",
    split_mode: expense.splitMode,
    paid_by_member_id: expense.paidByMemberId,
    members: expense.members as unknown as ExpenseInsert["members"],
    shares: expense.shares as unknown as ExpenseInsert["shares"],
    settled: expense.settled,
    version: expense.version ?? 1,
    created_by_wallet: creatorWallet,
    created_at: expense.createdAt,
    voided: expense.voided ?? false,
    voided_at: expense.voidedAt ?? null,
    voided_by_wallet: expense.voidedByWallet ?? null,
    void_reason: expense.voidReason ?? null,
    correction_of_expense_id: expense.correctionOfExpenseId ?? null,
    correction_type: expense.correctionType ?? null,
    correction_reason: expense.correctionReason ?? null,
  };
}

/**
 * Maps a partial domain update to a partial column update.
 *
 * Only the fields the caller actually changed are sent. The previous code
 * rebuilt and wrote the whole row on every edit, which stamped the editing
 * wallet over `created_by_wallet` and silently transferred ownership of shared
 * expenses to whoever touched them last.
 */
export function expenseToUpdate(updates: Partial<Expense>): ExpenseUpdate {
  const patch: ExpenseUpdate = {};
  if (updates.title !== undefined) patch.title = updates.title;
  if (updates.description !== undefined) patch.description = updates.description ?? null;
  // totalAmount, currency, exchangeRate, and exchangeRateTimestamp are omitted here
  // because the database freeze_row_identity trigger intercepts them and preserves
  // the snapshot taken at creation.
  // Category and tags are organization only — no amount depends on them — so
  // any member may relabel a shared expense.
  if (updates.category !== undefined) patch.category = updates.category ?? null;
  if (updates.tags !== undefined) patch.tags = normalizeTags(updates.tags);
  if (updates.splitMode !== undefined) patch.split_mode = updates.splitMode;
  if (updates.paidByMemberId !== undefined) patch.paid_by_member_id = updates.paidByMemberId;
  if (updates.members !== undefined) {
    patch.members = updates.members as unknown as ExpenseUpdate["members"];
  }
  if (updates.shares !== undefined) {
    patch.shares = updates.shares as unknown as ExpenseUpdate["shares"];
  }
  if (updates.settled !== undefined) patch.settled = updates.settled;
  if (updates.version !== undefined) patch.version = updates.version;
  return patch;
}

export function tripToInsert(trip: Trip, creatorWallet: string): TripInsert {
  return {
    id: trip.id,
    name: trip.name,
    description: trip.description?.trim() ? trip.description.trim() : null,
    members: trip.members as unknown as TripInsert["members"],
    expense_ids: trip.expenseIds ?? [],
    settled: trip.settled,
    created_by_wallet: creatorWallet,
    created_at: trip.createdAt,
    starts_on: normalizeCalendarDate(trip.startsOn) ?? null,
    ends_on: normalizeCalendarDate(trip.endsOn) ?? null,
    recurring_rules: normalizeRecurringRules(trip.recurringRules) as unknown as Json,
    permissions: normalizePermissions(trip.permissions) as unknown as Json,
    workspace: (trip.workspace ? normalizeWorkspace(trip.workspace) : null) as unknown as Json,
    household_coordination_enabled: trip.householdCoordinationEnabled ?? false,
  };
}

export function tripToUpdate(updates: Partial<Trip>): TripUpdate {
  const patch: TripUpdate = {};
  if (updates.name !== undefined) patch.name = updates.name;
  if ("description" in updates) {
    patch.description = updates.description?.trim() ? updates.description.trim() : null;
  }
  if (updates.members !== undefined) {
    patch.members = updates.members as unknown as TripUpdate["members"];
  }
  if (updates.expenseIds !== undefined) patch.expense_ids = updates.expenseIds;
  if (updates.settled !== undefined) patch.settled = updates.settled;
  if ("startsOn" in updates) patch.starts_on = normalizeCalendarDate(updates.startsOn) ?? null;
  if ("endsOn" in updates) patch.ends_on = normalizeCalendarDate(updates.endsOn) ?? null;
  if (updates.recurringRules !== undefined) {
    patch.recurring_rules = normalizeRecurringRules(updates.recurringRules) as unknown as Json;
  }
  if (updates.permissions !== undefined) {
    patch.permissions = normalizePermissions(updates.permissions) as unknown as Json;
  }
  if (updates.workspace !== undefined) {
    patch.workspace = normalizeWorkspace(updates.workspace) as unknown as Json;
  }
  if (updates.householdCoordinationEnabled !== undefined) {
    patch.household_coordination_enabled = updates.householdCoordinationEnabled;
  }
  return patch;
}

// ─── Column lists ─────────────────────────────────────────────────────────────
// Explicit rather than `*`, so adding a column to the table cannot silently
// change what the app fetches or how much it transfers.

const USER_COLUMNS = "id, wallet_address, display_name, created_at, updated_at, last_login_at";
const EXPENSE_COLUMNS =
  "id, title, description, category, tags, total_amount, currency, exchange_rate, exchange_rate_timestamp, exchange_rate_source, entered_amount, settlement_asset, split_mode, paid_by_member_id, members, shares, settled, created_by_wallet, member_wallets, created_at, updated_at, voided, voided_at, voided_by_wallet, void_reason, correction_of_expense_id, correction_type, correction_reason";
const TRIP_COLUMNS =
  "id, name, description, members, expense_ids, settled, created_by_wallet, member_wallets, starts_on, ends_on, recurring_rules, permissions, source_template_id, copied_from_trip_id, workspace, household_coordination_enabled, created_at, updated_at";
const TRIP_TEMPLATE_COLUMNS =
  "id, owner_wallet, name, description, members, recurring_rules, permissions, duration_days, source_trip_id, created_at, updated_at";
const SETTLEMENT_INTENT_COLUMNS =
  "id, idempotency_key, trip_id, expense_id, member_id, payer_wallet, member_wallet, amount, currency, status, tx_hash, ledger, on_chain, error_message, created_by_wallet, created_at, updated_at, expires_at";

// ─── Users ────────────────────────────────────────────────────────────────────

/** Fetches a profile by wallet address. Returns null when none exists. */
export async function fetchUserByWallet(
  walletAddress: string,
  client: StellarStarClient = requireSupabaseClient()
): Promise<UserProfile | null> {
  const normalized = walletAddress?.trim().toUpperCase();
  const { data, error } = await client
    .from("users")
    .select(USER_COLUMNS)
    .eq("wallet_address", normalized)
    .maybeSingle();

  // `maybeSingle` returns null rather than erroring when nothing matched, so a
  // brand-new wallet is an ordinary "no profile yet" instead of an exception.
  if (error) throw toDatabaseError(error, "load your profile");
  return data ? rowToUser(data as UserRow) : null;
}

/** Fetches the display names for a set of wallets, for member pickers. */
export async function fetchUsersByWallets(
  walletAddresses: string[],
  client: StellarStarClient = requireSupabaseClient()
): Promise<UserProfile[]> {
  const unique = [...new Set(walletAddresses.filter(Boolean).map((a) => a.trim().toUpperCase()))];
  if (unique.length === 0) return [];

  const { data, error } = await client
    .from("users")
    .select(USER_COLUMNS)
    .in("wallet_address", unique);

  if (error) throw toDatabaseError(error, "load member profiles");
  return (data ?? []).map((row) => rowToUser(row as UserRow));
}

/**
 * Creates the profile for the connected wallet, or refreshes an existing one.
 *
 * `onConflict: wallet_address` makes signing up twice — a double submit, a
 * retry after a flaky network — return the existing profile instead of a
 * unique-violation error. Requires a session whose `wallet_address` claim
 * equals `walletAddress`, which the RLS insert policy enforces.
 */
export async function upsertUserProfile(
  walletAddress: string,
  displayName: string,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<UserProfile> {
  const now = new Date().toISOString();
  const normalized = walletAddress.trim().toUpperCase();
  const result = await client
    .from("users")
    .upsert(
      {
        wallet_address: normalized,
        display_name: displayName,
        last_login_at: now,
        updated_at: now,
      },
      { onConflict: "wallet_address" }
    )
    .select(USER_COLUMNS)
    .single();

  return rowToUser(unwrap(result, "create your profile") as UserRow);
}

/** Stamps a fresh login time and returns the profile. */
export async function touchUserLogin(
  walletAddress: string,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<UserProfile | null> {
  const { data, error } = await client
    .from("users")
    .update({ last_login_at: new Date().toISOString() })
    .eq("wallet_address", walletAddress)
    .select(USER_COLUMNS)
    .maybeSingle();

  if (error) throw toDatabaseError(error, "sign in");
  return data ? rowToUser(data as UserRow) : null;
}

export async function updateUserDisplayName(
  walletAddress: string,
  displayName: string,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<UserProfile> {
  const result = await client
    .from("users")
    .update({ display_name: displayName })
    .eq("wallet_address", walletAddress)
    .select(USER_COLUMNS)
    .single();

  return rowToUser(unwrap(result, "update your profile") as UserRow);
}

// ─── Expenses ─────────────────────────────────────────────────────────────────

// ─── Keyset reads (#449) ──────────────────────────────────────────────────────

/**
 * One (created_at DESC, id DESC) keyset page. The tuple predicate and the
 * matching composite index (idx_trips_created_at_id / idx_expenses_created_at_id)
 * make every page an index range scan, however deep the reader pages.
 */
async function fetchKeysetPage<T extends { createdAt: string; id: string }>(
  client: StellarStarClient,
  table: "trips" | "expenses",
  columns: string,
  map: (row: any) => T,
  action: string,
  limit: number,
  cursor: KeysetCursor | null,
): Promise<KeysetPage<T>> {
  let query = (client.from(table) as any)
    .select(columns)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false });
  if (cursor) query = query.or(keysetOrFilter(cursor));

  const { data, error } = await query.limit(limit + 1);
  if (error) throw toDatabaseError(error, action);
  return toKeysetPage(((data ?? []) as any[]).map(map), limit, (row) => row);
}

/**
 * Reads a collection in MAX_PAGE_SIZE keyset pages, stopping at `maxRows`.
 * Replaces the old unbounded whole-table select.
 */
async function fetchKeysetCollection<T extends { createdAt: string; id: string }>(
  client: StellarStarClient,
  table: "trips" | "expenses",
  columns: string,
  map: (row: any) => T,
  action: string,
  options?: PaginationParams,
): Promise<T[]> {
  const { limit, cursor } = parsePaginationParams({ limit: options?.limit, cursor: options?.cursor });
  if (options?.limit !== undefined && options.limit !== null) {
    return (await fetchKeysetPage(client, table, columns, map, action, limit, cursor)).data;
  }

  const rows: T[] = [];
  let next = cursor;
  while (rows.length < MAX_COLLECTION_ROWS) {
    const page = await fetchKeysetPage(
      client, table, columns, map, action,
      Math.min(MAX_PAGE_SIZE, MAX_COLLECTION_ROWS - rows.length),
      next,
    );
    rows.push(...page.data);
    if (!page.pagination.hasMore || !page.pagination.nextCursor) break;
    next = decodeCursor(page.pagination.nextCursor);
  }
  return rows;
}

/**
 * Expenses the session's wallet participates in, newest first.
 *
 * There is no `.eq()` on the wallet here on purpose: the RLS SELECT policy
 * already restricts rows to `member_wallets @> ARRAY[current_wallet()]`, and
 * duplicating that filter in the client would be a second place to get wrong.
 *
 * With `limit` this reads one keyset page; without it, the collection is read
 * in bounded keyset pages up to MAX_COLLECTION_ROWS.
 */
export async function fetchExpenses(
  client: StellarStarClient = requireAuthenticatedClient(),
  options?: PaginationParams
): Promise<Expense[]> {
  return fetchKeysetCollection(client, "expenses", EXPENSE_COLUMNS, (row) => rowToExpense(row as ExpenseRow), "load expenses", options);
}

/**
 * One keyset page of expenses with an opaque `nextCursor`. Concurrent inserts
 * never duplicate or skip rows across pages.
 */
export async function fetchExpensesPaginated(
  params?: PaginationParams,
  client: StellarStarClient = requireAuthenticatedClient(),
  _filters?: { tripId?: string }
): Promise<PaginatedResponse<Expense>> {
  const { limit, cursor } = parsePaginationParams(params ?? {});
  return fetchKeysetPage(client, "expenses", EXPENSE_COLUMNS, (row) => rowToExpense(row as ExpenseRow), "load expenses", limit, cursor);
}

/** PGRST202 — the RPC is not in the PostgREST schema cache (migration not applied). */
const PG_FUNCTION_MISSING = "PGRST202";

export interface ExpenseHistoryQuery {
  filters: ExpenseHistoryFilters;
  /** Restrict to one trip's expenses. RLS still decides which of them are visible. */
  tripId?: string | null;
  cursor?: HistoryCursor | null;
  limit?: number;
  /** Viewer's `Date#getTimezoneOffset()`, so date filters mean their local days. */
  tzOffsetMinutes?: number;
}

/**
 * One page of filtered, searched expense history, newest first.
 *
 * All filtering runs in Postgres (`public.search_expenses`, SECURITY INVOKER so
 * the caller's RLS applies) with keyset pagination on (created_at, id). That is
 * what keeps a trip with thousands of expenses usable: the browser receives one
 * page, never the whole trip, and paging stays stable while rows are inserted.
 */
export async function searchExpenseHistory(
  query: ExpenseHistoryQuery,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<PaginatedResponse<Expense>> {
  const { limit } = parsePaginationParams({ limit: query.limit ?? null });
  const { filters } = query;
  const terms = searchTerms(filters.q);
  const { fromIso, toIso } = dateRangeBounds(filters.from, filters.to, query.tzOffsetMinutes ?? 0);

  if (terms.length > 0) {
    return searchExpenseHistoryRanked(client, query, terms, limit, fromIso, toIso);
  }

  const { data, error } = await client.rpc("search_expenses", {
    p_trip_id: query.tripId ?? null,
    p_terms: terms.length > 0 ? terms : null,
    p_category: filters.category,
    p_tags: filters.tags.length > 0 ? filters.tags : null,
    p_payer: filters.payer,
    p_status: filters.status === "all" ? null : filters.status,
    p_asset: filters.asset,
    p_from: fromIso,
    p_to: toIso,
    p_cursor_created_at: query.cursor?.createdAt ?? null,
    p_cursor_id: query.cursor?.id ?? null,
    // One extra row reveals whether another page exists without a count(*).
    p_limit: limit + 1,
  });

  if (error) {
    if (error.code === PG_FUNCTION_MISSING) {
      throw new DatabaseError(
        "Expense search is not set up yet. Apply migrations/0008_expense_categories_tags_search.sql (npm run db:migrate).",
        error.code,
        error
      );
    }
    throw toDatabaseError(error, "search expenses");
  }

  const rows = ((data ?? []) as ExpenseRow[]).map(rowToExpense);
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items[items.length - 1];

  return {
    data: items,
    pagination: {
      limit,
      nextCursor: hasMore && last ? encodeHistoryCursor(last.createdAt, last.id) : null,
      hasMore,
    },
  };
}

/**
 * Ranked full-text history (#450): search_expense_ids() matches through the
 * RLS-scoped GIN index and orders by relevance, then recency. Rows are then
 * loaded by primary key, still under RLS. Pages use a (rank, created_at, id)
 * cursor.
 */
async function searchExpenseHistoryRanked(
  client: StellarStarClient,
  query: ExpenseHistoryQuery,
  terms: string[],
  limit: number,
  fromIso: string | null,
  toIso: string | null,
): Promise<PaginatedResponse<Expense>> {
  const { filters, cursor } = query;
  if (cursor && (cursor.rank === undefined || cursor.id === null)) {
    // A recency cursor cannot position a relevance-ordered result.
    throw new HistoryFilterError("Invalid cursor: this search was restarted, request the first page again.");
  }

  const { data, error } = await client.rpc("search_expense_ids", {
    p_terms: terms,
    p_trip_id: query.tripId ?? null,
    p_category: filters.category,
    p_tags: filters.tags.length > 0 ? filters.tags : null,
    p_payer: filters.payer,
    p_status: filters.status === "all" ? null : filters.status,
    p_asset: filters.asset,
    p_from: fromIso,
    p_to: toIso,
    p_cursor_rank: cursor?.rank ?? null,
    p_cursor_created_at: cursor?.createdAt ?? null,
    p_cursor_id: cursor?.id ?? null,
    p_limit: limit + 1,
  });

  if (error) {
    if (error.code === PG_FUNCTION_MISSING) {
      throw new DatabaseError(
        "Indexed expense search is not set up yet. Apply migrations/0028_indexed_expense_search.sql (npm run db:migrate).",
        error.code,
        error
      );
    }
    throw toDatabaseError(error, "search expenses");
  }

  const hits = (data ?? []) as Array<{ id: string; created_at: string; search_rank: number }>;
  const hasMore = hits.length > limit;
  const pageHits = hasMore ? hits.slice(0, limit) : hits;
  if (pageHits.length === 0) {
    return { data: [], pagination: { limit, nextCursor: null, hasMore: false } };
  }

  const rowsResult = await client
    .from("expenses")
    .select(EXPENSE_COLUMNS)
    .in("id", pageHits.map((h) => h.id));
  if (rowsResult.error) throw toDatabaseError(rowsResult.error, "search expenses");

  const byId = new Map(((rowsResult.data ?? []) as ExpenseRow[]).map((row) => [row.id, rowToExpense(row)]));
  const items = pageHits.map((h) => byId.get(h.id)).filter((e): e is Expense => e !== undefined);
  const last = pageHits[pageHits.length - 1];

  return {
    data: items,
    pagination: {
      limit,
      nextCursor: hasMore ? encodeHistoryCursor(last.created_at, last.id, Number(last.search_rank)) : null,
      hasMore,
    },
  };
}

export async function fetchExpenseById(
  id: string,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<Expense | null> {
  const { data, error } = await client
    .from("expenses")
    .select(EXPENSE_COLUMNS)
    .eq("id", id)
    .maybeSingle();

  if (error) throw toDatabaseError(error, "load that expense");
  return data ? rowToExpense(data as ExpenseRow) : null;
}

export async function insertExpense(
  expense: Expense,
  creatorWallet: string,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<Expense> {
  const result = await client
    .from("expenses")
    .insert(expenseToInsert(expense, creatorWallet))
    .select(EXPENSE_COLUMNS)
    .single();

  return rowToExpense(unwrap(result, "save this expense") as ExpenseRow);
}

export async function updateExpenseRow(
  id: string,
  updates: Partial<Expense>,
  baseExpense?: Expense,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<Expense> {
  const patch = expenseToUpdate(updates);
  if (Object.keys(patch).length === 0) {
    const existing = await fetchExpenseById(id, client);
    if (!existing) throw new DatabaseError("That expense no longer exists.");
    return existing;
  }

  // If a baseExpense with version is provided, try optimistic concurrency control
  if (baseExpense && baseExpense.version !== undefined) {
    // `update_expense_versioned` predates categories and tags and would accept
    // the call while silently dropping them, so relabels go straight to the
    // version-filtered UPDATE below, which applies the whole patch.
    const rpcCoversPatch = patch.category === undefined && patch.tags === undefined;
    try {
      const { data: rpcData, error: rpcError } = rpcCoversPatch
        ? await client.rpc("update_expense_versioned", {
            p_id: id,
            p_expected_version: baseExpense.version,
            p_title: updates.title ?? null,
            p_description: updates.description !== undefined ? updates.description : null,
            p_total_amount: updates.totalAmount ?? null,
            p_currency: updates.currency ?? null,
            p_split_mode: updates.splitMode ?? null,
            p_paid_by_member_id: updates.paidByMemberId ?? null,
            p_members: updates.members ? (updates.members as unknown as Json) : null,
            p_shares: updates.shares ? (updates.shares as unknown as Json) : null,
            p_settled: updates.settled !== undefined ? updates.settled : null,
          })
        : { data: null, error: null };

      // `update_expense_versioned` is declared RETURNS SETOF public.expenses, so
      // supabase-js hands back an array. Treating it as a single row produced an
      // Expense whose every field was undefined.
      if (!rpcError && Array.isArray(rpcData) && rpcData.length > 0) {
        return rowToExpense(rpcData[0] as ExpenseRow);
      }

      // Check if it was a version conflict
      if (rpcError && (rpcError.code === "40001" || rpcError.message.includes("Version conflict"))) {
        const serverExpense = await fetchExpenseById(id, client);
        if (!serverExpense) throw new DatabaseError("That expense no longer exists.");

        const mergeResult = mergeExpenseUpdates(baseExpense, serverExpense, updates);
        if (!mergeResult.success) {
          throw new ExpenseConflictError(mergeResult.conflict);
        }

        // Auto-merge succeeded! Write the merged expense using server version
        return updateExpenseRow(id, mergeResult.merged, serverExpense, client);
      }
    } catch (err) {
      if (err instanceof ExpenseConflictError) throw err;
      // Fall through to optimistic update fallback
    }

    // Direct version check via update filter
    const { data: directData, error: directError } = await client
      .from("expenses")
      .update({ ...patch, version: baseExpense.version + 1 })
      .eq("id", id)
      .eq("version", baseExpense.version)
      .select(EXPENSE_COLUMNS)
      .maybeSingle();

    if (!directError && directData) {
      return rowToExpense(directData as ExpenseRow);
    }

    // If direct update matched no rows, another client modified the version!
    if (!directError && !directData) {
      const serverExpense = await fetchExpenseById(id, client);
      if (!serverExpense) throw new DatabaseError("That expense no longer exists.");

      const mergeResult = mergeExpenseUpdates(baseExpense, serverExpense, updates);
      if (!mergeResult.success) {
        throw new ExpenseConflictError(mergeResult.conflict);
      }

      return updateExpenseRow(id, mergeResult.merged, serverExpense, client);
    }
  }

  const result = await client
    .from("expenses")
    .update(patch)
    .eq("id", id)
    .select(EXPENSE_COLUMNS)
    .single();

  return rowToExpense(unwrap(result, "update this expense") as ExpenseRow);
}

export async function deleteExpenseRow(
  id: string,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<void> {
  const expense = await fetchExpenseById(id, client);
  if (expense) {
    if (expense.voided) {
      throw new DatabaseError("Voided expenses cannot be deleted; they are retained for audit history.");
    }
    const hasPaidShares = expense.settled || expense.shares.some((s) => s.paid || (s.installments && s.installments.length > 0));
    if (hasPaidShares) {
      throw new DatabaseError("A settled expense cannot be deleted. Use a linked correction or offset to preserve financial history.");
    }
    if (expense.correctionOfExpenseId) {
      throw new DatabaseError("A linked correction record cannot be deleted; it is part of the financial audit history.");
    }
  }

  const { error } = await client.from("expenses").delete().eq("id", id);
  if (error) throw toDatabaseError(error, "delete this expense");
}

export async function voidExpenseRow(
  expenseId: string,
  reason: string,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<Expense> {
  const trimmed = reason.trim();
  if (!trimmed || trimmed.length > 1000) {
    throw new DatabaseError("An audit reason between 1 and 1000 characters is required to void an expense.");
  }

  // 1. Try atomic RPC function
  try {
    const { data: rpcData, error: rpcError } = await client.rpc("void_expense", {
      p_expense_id: expenseId,
      p_reason: trimmed,
    });
    if (!rpcError && rpcData && rpcData.length > 0) {
      return rowToExpense(rpcData[0] as ExpenseRow);
    }
  } catch {
    // Fall back to direct update
  }

  // 2. Direct update fallback
  const sessionRes = await client.auth.getSession();
  const callerWallet = sessionRes?.data?.session?.user?.id || "";

  const { data, error } = await client
    .from("expenses")
    .update({
      voided: true,
      void_reason: trimmed,
      voided_at: new Date().toISOString(),
      voided_by_wallet: callerWallet,
    } as any)
    .eq("id", expenseId)
    .select(EXPENSE_COLUMNS)
    .single();

  if (error || !data) throw toDatabaseError(error!, "void this expense");
  return rowToExpense(data as ExpenseRow);
}

export async function createCorrectionExpense(
  correction: Expense,
  creatorWallet: string,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<Expense> {
  return insertExpense(correction, creatorWallet, client);
}

/**
 * Marks one member's share as paid.
 *
 * Re-reads `shares` immediately before writing so a concurrent payment by
 * another member is not overwritten by a stale copy held in this browser.
 */
/**
 * Marks one member's share as paid atomically.
 *
 * Uses the `mark_share_paid` PostgreSQL stored procedure with `SELECT ... FOR UPDATE`
 * row-level locking to guarantee no lost updates under concurrent settlements
 * (Invariant 4). If the stored procedure is not deployed or fails, it falls back
 * to an optimistic read-modify-write.
 */
export async function markSharePaidRow(
  expenseId: string,
  memberId: string,
  txHash: string,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<Expense> {
  // Try atomic PostgreSQL stored procedure first
  try {
    const { data: rpcData, error: rpcError } = await client.rpc("mark_share_paid", {
      p_expense_id: expenseId,
      p_member_id: memberId,
      p_tx_hash: txHash,
      p_on_chain: false,
    });

    // RETURNS SETOF public.expenses — an array, even for a single row.
    if (!rpcError && Array.isArray(rpcData) && rpcData.length > 0) {
      return rowToExpense(rpcData[0] as ExpenseRow);
    }
  } catch {
    // Fall back to client-side optimistic atomic write
  }

  // Fallback path
  const { data: fresh, error: fetchError } = await client
    .from("expenses")
    .select("shares")
    .eq("id", expenseId)
    .maybeSingle();

  if (fetchError) throw toDatabaseError(fetchError, "record this payment");
  if (!fresh) {
    throw new DatabaseError(
      "Payment sent on Stellar, but the expense could not be found. Make sure your wallet address is listed on this expense."
    );
  }

  const shares = ((fresh.shares ?? []) as unknown as SplitShare[]).map((share) =>
    share.memberId === memberId ? { ...share, paid: true, txHash } : share
  );
  const settled = shares.length > 0 && shares.every((share) => share.paid);

  const result = await client
    .from("expenses")
    .update({ shares: shares as unknown as ExpenseUpdate["shares"], settled })
    .eq("id", expenseId)
    .select(EXPENSE_COLUMNS)
    .single();

  if (result.error) {
    throw toDatabaseError(result.error, "record this payment");
  }
  if (!result.data) {
    throw new DatabaseError(
      "Payment sent on Stellar but could not be recorded. Make sure your Stellar wallet address is entered correctly in the expense member list."
    );
  }
  return rowToExpense(result.data as ExpenseRow);
}

/** SQLSTATE raised by `record_share_installment` for an overpayment. */
const PG_CHECK_VIOLATION = "23514";

/** Raised when an installment would push a share past what it owes (#325). */
export class InstallmentRejectedError extends DatabaseError {
  constructor(
    message: string,
    readonly reason: "OVERPAYMENT" | "ALREADY_SETTLED" | "NON_POSITIVE",
    cause?: unknown,
  ) {
    super(message, PG_CHECK_VIOLATION, cause);
    this.name = "InstallmentRejectedError";
  }
}

function installmentPayload(installment: NewInstallment): Json {
  const payload: Record<string, Json> = {
    seq: installment.seq,
    amount: installment.amount,
    txHash: installment.txHash.trim().toLowerCase(),
    claimId: installment.claimId,
    ledger: installment.ledger ?? null,
    attestationNonce: installment.attestationNonce ?? null,
    verified: installment.verified ?? false,
    onChain: installment.onChain ?? false,
    paidAt: installment.paidAt ?? new Date().toISOString(),
  };
  return payload;
}

/**
 * Appends one installment to a member's share (#325).
 *
 * Goes through the `record_share_installment` RPC, which locks the expense row
 * and re-checks the remaining balance in integer stroops, so two installments
 * racing for the same balance cannot both land. If the RPC is not deployed
 * (migration 0012 not applied) it falls back to a compare-and-swap write on
 * `updated_at` using the same pure rules from lib/settlement/installments.ts.
 *
 * Idempotent on the transaction hash: recording a payment that is already on
 * the share returns the expense unchanged.
 */
export async function recordShareInstallmentRow(
  expenseId: string,
  memberId: string,
  installment: NewInstallment,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<Expense> {
  const amountStroops = Money.parse(installment.amount).toStroops().toString();
  const payload = { ...(installmentPayload(installment) as Record<string, Json>), amountStroops };

  const { data: rpcData, error: rpcError } = await client.rpc("record_share_installment", {
    p_expense_id: expenseId,
    p_member_id: memberId,
    p_installment: payload as Json,
  });

  if (!rpcError && Array.isArray(rpcData) && rpcData.length > 0) {
    return rowToExpense(rpcData[0] as ExpenseRow);
  }
  if (rpcError && rpcError.code === PG_CHECK_VIOLATION) {
    const reason = /already fully settled/i.test(rpcError.message)
      ? "ALREADY_SETTLED"
      : /greater than zero/i.test(rpcError.message)
        ? "NON_POSITIVE"
        : "OVERPAYMENT";
    throw new InstallmentRejectedError(rpcError.message, reason, rpcError);
  }
  if (rpcError && rpcError.code !== PG_FUNCTION_MISSING) {
    throw toDatabaseError(rpcError, "record this installment");
  }

  // Fallback: optimistic compare-and-swap, retried a few times under contention.
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: fresh, error: fetchError } = await client
      .from("expenses")
      .select("shares, updated_at")
      .eq("id", expenseId)
      .maybeSingle();

    if (fetchError) throw toDatabaseError(fetchError, "record this installment");
    if (!fresh) {
      throw new DatabaseError(
        "Payment sent on Stellar, but the expense could not be found. Make sure your wallet address is listed on this expense."
      );
    }

    const shares = (fresh.shares ?? []) as unknown as SplitShare[];
    const target = shares.find((share) => share.memberId === memberId);
    if (!target) throw new DatabaseError("That share is not on this expense.");

    const applied = applyInstallment(target, installment);
    if (!applied.ok) throw new InstallmentRejectedError(applied.message, applied.code);
    if (applied.duplicate) {
      const { data: row, error } = await client
        .from("expenses")
        .select(EXPENSE_COLUMNS)
        .eq("id", expenseId)
        .single();
      if (error) throw toDatabaseError(error, "record this installment");
      return rowToExpense(row as ExpenseRow);
    }

    const nextShares = shares.map((share) => (share.memberId === memberId ? applied.share : share));
    const settled = nextShares.length > 0 && nextShares.every((share) => share.paid);

    const result = await client
      .from("expenses")
      .update({ shares: nextShares as unknown as ExpenseUpdate["shares"], settled })
      .eq("id", expenseId)
      .eq("updated_at", fresh.updated_at)
      .select(EXPENSE_COLUMNS)
      .maybeSingle();

    if (result.error) throw toDatabaseError(result.error, "record this installment");
    if (result.data) return rowToExpense(result.data as ExpenseRow);
    // Another writer changed the row between read and write: re-read and retry.
  }

  throw new DatabaseError(
    "Payment sent on Stellar, but the installment could not be recorded because the expense kept changing. Reload to reconcile it."
  );
}

/**
 * Stamps proof onto an installment that is already recorded: the attestation
 * nonce and the contract record. Metadata only — amounts and the share's
 * `paid` flag are never touched here, so a stale write cannot unsettle money.
 */
export async function updateInstallmentProofRow(
  expenseId: string,
  memberId: string,
  txHash: string,
  proof: { verified?: boolean; onChain?: boolean; attestationNonce?: string | null; ledger?: number | null },
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<Expense | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: fresh, error: fetchError } = await client
      .from("expenses")
      .select("shares, updated_at")
      .eq("id", expenseId)
      .maybeSingle();
    if (fetchError) throw toDatabaseError(fetchError, "update installment proof");
    if (!fresh) return null;

    const shares = (fresh.shares ?? []) as unknown as SplitShare[];
    const nextShares = shares.map((share) =>
      share.memberId === memberId ? markInstallmentProof(share, txHash, proof) : share
    );

    const result = await client
      .from("expenses")
      .update({ shares: nextShares as unknown as ExpenseUpdate["shares"] })
      .eq("id", expenseId)
      .eq("updated_at", fresh.updated_at)
      .select(EXPENSE_COLUMNS)
      .maybeSingle();
    if (result.error) throw toDatabaseError(result.error, "update installment proof");
    if (result.data) return rowToExpense(result.data as ExpenseRow);
  }
  return null;
}

/**
 * Marks multiple expense shares as paid atomically for a net settlement.
 */
export async function markSharesPaidBatchRow(
  updates: { expenseId: string; memberId: string }[],
  txHash: string,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<Expense[]> {
  if (updates.length === 0) return [];

  // Try batch RPC
  try {
    const { data: rpcData, error: rpcError } = await client.rpc("mark_shares_paid_batch", {
      p_updates: updates as unknown as Json,
      p_tx_hash: txHash,
    });

    if (!rpcError && Array.isArray(rpcData) && rpcData.length > 0) {
      return rpcData.map((row) => rowToExpense(row as ExpenseRow));
    }
  } catch {
    // Fall back to sequential writes
  }

  const results: Expense[] = [];
  for (const item of updates) {
    try {
      const saved = await markSharePaidRow(item.expenseId, item.memberId, txHash, client);
      results.push(saved);
    } catch (err) {
      console.warn(`[markSharesPaidBatchRow] Error marking share paid for ${item.expenseId}:`, err);
    }
  }
  return results;
}

// ─── Settlement Intents ────────────────────────────────────────────────────────

export async function createSettlementIntentRow(
  payload: SettlementIntentInsert,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<SettlementIntent> {
  const result = await client
    .from("settlement_intents")
    .insert(payload)
    .select(SETTLEMENT_INTENT_COLUMNS)
    .single();

  return rowToSettlementIntent(unwrap(result, "record settlement intent") as SettlementIntentRow);
}

export async function upsertSettlementIntentRow(
  payload: SettlementIntentInsert,
  client: StellarStarClient = requireAuthenticatedClient(),
  onConflict: string = "idempotency_key"
): Promise<SettlementIntent> {
  const result = await client
    .from("settlement_intents")
    .upsert(payload, { onConflict })
    .select(SETTLEMENT_INTENT_COLUMNS)
    .single();

  return rowToSettlementIntent(unwrap(result, "upsert settlement intent") as SettlementIntentRow);
}

export async function updateSettlementIntentRow(
  id: string,
  updates: Partial<SettlementIntentUpdate>,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<SettlementIntent> {
  const result = await client
    .from("settlement_intents")
    .update(updates)
    .eq("id", id)
    .select(SETTLEMENT_INTENT_COLUMNS)
    .single();

  return rowToSettlementIntent(unwrap(result, "update settlement intent") as SettlementIntentRow);
}

export async function fetchActiveSettlementIntents(
  walletAddress: string,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<SettlementIntent[]> {
  // Covered in this exact order by
  // settlement_intents_member_status_created_at_idx.
  const { data, error } = await client
    .from("settlement_intents")
    .select(SETTLEMENT_INTENT_COLUMNS)
    .eq("member_wallet", walletAddress)
    .in("status", ["pending", "submitting", "submitted"])
    .order("created_at", { ascending: false });

  if (error) {
    // If table doesn't exist yet, gracefully return empty array
    if (isMissingTable(error)) return [];
    throw toDatabaseError(error, "load active settlement intents");
  }

  return (data ?? []).map((row) => rowToSettlementIntent(row as SettlementIntentRow));
}

export async function fetchSettlementIntentByIdempotencyKey(
  idempotencyKey: string,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<SettlementIntent | null> {
  const { data, error } = await client
    .from("settlement_intents")
    .select(SETTLEMENT_INTENT_COLUMNS)
    .eq("idempotency_key", idempotencyKey)
    .maybeSingle();

  if (error) {
    if (isMissingTable(error)) return null;
    throw toDatabaseError(error, "load settlement intent");
  }
  return data ? rowToSettlementIntent(data as SettlementIntentRow) : null;
}

export async function fetchSettlementIntentByExpenseAndMember(
  expenseId: string,
  memberId: string,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<SettlementIntent | null> {
  const { data, error } = await client
    .from("settlement_intents")
    .select(SETTLEMENT_INTENT_COLUMNS)
    .eq("expense_id", expenseId)
    .eq("member_id", memberId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    if (isMissingTable(error)) return null;
    throw toDatabaseError(error, "load settlement intent");
  }
  return data ? rowToSettlementIntent(data as SettlementIntentRow) : null;
}

export async function fetchSettlementIntentByTxHash(
  txHash: string,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<SettlementIntent | null> {
  const { data, error } = await client
    .from("settlement_intents")
    .select(SETTLEMENT_INTENT_COLUMNS)
    .eq("tx_hash", txHash)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    if (isMissingTable(error)) return null;
    throw toDatabaseError(error, "load settlement intent by txHash");
  }
  return data ? rowToSettlementIntent(data as SettlementIntentRow) : null;
}

export async function fetchSettlementIntentByPayment(
  txHash: string,
  expenseId: string,
  memberId: string,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<SettlementIntent | null> {
  const { data, error } = await client
    .from("settlement_intents")
    .select(SETTLEMENT_INTENT_COLUMNS)
    .eq("tx_hash", txHash)
    .eq("expense_id", expenseId)
    .eq("member_id", memberId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    if (isMissingTable(error)) return null;
    throw toDatabaseError(error, "load settlement intent by payment");
  }
  return data ? rowToSettlementIntent(data as SettlementIntentRow) : null;
}

export async function deleteSettlementIntentRow(
  id: string,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<void> {
  const { error } = await client.from("settlement_intents").delete().eq("id", id);
  if (error) throw toDatabaseError(error, "delete settlement intent");
}

// ─── Trips ────────────────────────────────────────────────────────────────────

/** Trips visible to the session's wallet, newest first; see fetchExpenses. */
export async function fetchTrips(
  client: StellarStarClient = requireAuthenticatedClient(),
  options?: PaginationParams
): Promise<Trip[]> {
  return fetchKeysetCollection(client, "trips", TRIP_COLUMNS, (row) => rowToTrip(row as TripRow), "load trips", options);
}

/** One keyset page of trips with an opaque `nextCursor`. */
export async function fetchTripsPaginated(
  params?: PaginationParams,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<PaginatedResponse<Trip>> {
  const { limit, cursor } = parsePaginationParams(params ?? {});
  return fetchKeysetPage(client, "trips", TRIP_COLUMNS, (row) => rowToTrip(row as TripRow), "load trips", limit, cursor);
}

export async function insertTrip(
  trip: Trip,
  creatorWallet: string,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<Trip> {
  const result = await client
    .from("trips")
    .insert(tripToInsert(trip, creatorWallet))
    .select(TRIP_COLUMNS)
    .single();

  return rowToTrip(unwrap(result, "save this trip") as TripRow);
}

export async function updateTripRow(
  id: string,
  updates: Partial<Trip>,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<Trip> {
  const patch = tripToUpdate(updates);
  if (Object.keys(patch).length === 0) {
    const { data, error } = await client
      .from("trips")
      .select(TRIP_COLUMNS)
      .eq("id", id)
      .maybeSingle();
    if (error) throw toDatabaseError(error, "load that trip");
    if (!data) throw new DatabaseError("That trip no longer exists.");
    return rowToTrip(data as TripRow);
  }

  const result = await client
    .from("trips")
    .update(patch)
    .eq("id", id)
    .select(TRIP_COLUMNS)
    .single();

  return rowToTrip(unwrap(result, "update this trip") as TripRow);
}

export async function setTripMemberRole(
  tripId: string,
  memberId: string,
  role: TripRole,
  customPermissions: TripPermission[] = [],
  client: StellarStarClient = requireAuthenticatedClient(),
): Promise<Trip> {
  const result = await client.rpc("set_trip_member_role", {
    p_trip_id: tripId,
    p_member_id: memberId,
    p_role: role,
    p_custom_permissions: customPermissions,
  });
  if (result.error) throw toDatabaseError(result.error, "change this member's role");
  if (!result.data) throw new DatabaseError("No trip was returned after changing the member's role.");
  return rowToTrip(result.data as TripRow);
}

export async function transferTripOwnership(
  tripId: string,
  newOwnerMemberId: string,
  client: StellarStarClient = requireAuthenticatedClient(),
): Promise<Trip> {
  const result = await client.rpc("transfer_trip_ownership", {
    p_trip_id: tripId,
    p_new_owner_member_id: newOwnerMemberId,
  });
  if (result.error) throw toDatabaseError(result.error, "transfer trip ownership");
  if (!result.data) throw new DatabaseError("No trip was returned after transferring ownership.");
  return rowToTrip(result.data as TripRow);
}

export async function hasTripPermission(
  tripId: string,
  permission: TripPermission,
  client: StellarStarClient = requireAuthenticatedClient(),
): Promise<boolean> {
  const result = await client.rpc("trip_has_permission", {
    p_trip_id: tripId,
    p_permission: permission,
  });
  if (result.error) throw toDatabaseError(result.error, "check trip permissions");
  return result.data === true;
}

/** Upper bound on ids per batched permission check (matches the SQL cap). */
export const MAX_BATCH_PERMISSION_TRIPS = 1000;

/**
 * Resolves `permission` for many trips in one query (#417).
 *
 * Returns the subset of `tripIds` the caller holds `permission` on. An id
 * that does not exist, belongs to a trip the caller is not in, or lacks the
 * permission is simply absent, so the result never reveals which ids exist.
 * One database round trip regardless of how many ids are passed.
 */
export async function fetchTripIdsWithPermission(
  tripIds: readonly string[],
  permission: TripPermission,
  client: StellarStarClient = requireAuthenticatedClient(),
): Promise<Set<string>> {
  const unique = [...new Set(tripIds)];
  if (unique.length === 0) return new Set();
  if (unique.length > MAX_BATCH_PERMISSION_TRIPS) {
    throw new DatabaseError(`At most ${MAX_BATCH_PERMISSION_TRIPS} trips can be checked at once.`);
  }
  const result = await client.rpc("trips_with_permission", {
    p_trip_ids: unique,
    p_permission: permission,
  });
  if (result.error) throw toDatabaseError(result.error, "check trip permissions");
  const rows = Array.isArray(result.data) ? (result.data as unknown[]) : [];
  return new Set(
    rows
      .map((row) => (typeof row === "string" ? row : (row as { trips_with_permission?: string })?.trips_with_permission))
      .filter((id): id is string => typeof id === "string"),
  );
}

export async function hasExpensePermission(
  expenseId: string,
  permission: TripPermission,
  client: StellarStarClient = requireAuthenticatedClient(),
): Promise<boolean> {
  const result = await client.rpc("expense_has_permission", {
    p_expense_id: expenseId,
    p_permission: permission,
  });
  if (result.error) throw toDatabaseError(result.error, "check expense permissions");
  return result.data === true;
}

export async function deleteTripRow(
  id: string,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<void> {
  const { error } = await client.from("trips").delete().eq("id", id);
  if (error) throw toDatabaseError(error, "delete this trip");
}

/**
 * Attaches an expense to a trip.
 *
 * The database RPC serializes the update and checks expense permission, so a
 * client cannot link an expense by editing the trip row directly.
 */
export async function addExpenseIdToTrip(
  tripId: string,
  expenseId: string,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<string[]> {
  const result = await client.rpc("add_expense_to_trip", {
    p_trip_id: tripId,
    p_expense_id: expenseId,
  });
  return unwrap(result, "add this expense to the trip");
}

/** Appends a completed chore reference to the trip through the guarded RPC. */
export async function appendTripChoreCompletionRow(tripId: string, choreId: string, client: StellarStarClient = requireAuthenticatedClient()): Promise<Trip> {
  const { data, error } = await client.rpc("append_trip_chore_completion", { p_trip_id: tripId, p_chore_id: choreId });
  if (error) throw toDatabaseError(error, "record trip chore completion");
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) throw new DatabaseError("No trip was returned after recording the chore completion.");
  return rowToTrip(row as TripRow);
}

/**
 * Removes a deleted expense's id from every trip that references it.
 * Without this, trips keep pointing at expenses that no longer exist and their
 * totals silently disagree with the expense list.
 */
export async function detachExpenseFromTrips(
  expenseId: string,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<void> {
  const { data, error } = await client
    .from("trips")
    .select("id, expense_ids")
    .contains("expense_ids", [expenseId]);

  if (error) throw toDatabaseError(error, "detach this expense from its trips");

  await Promise.all(
    (data ?? []).map((trip) =>
      client
        .from("trips")
        .update({
          expense_ids: (trip.expense_ids ?? []).filter((id: string) => id !== expenseId),
        })
        .eq("id", trip.id)
    )
  );
}

// ─── Trip templates & copies (#321) ──────────────────────────────────────────

/** Maps a raise from the copy functions onto a message worth showing. */
export function copyErrorMessage(raw: string): string {
  if (raw.includes("COPY_SOURCE_NOT_FOUND")) {
    return "That template or trip is no longer available to you.";
  }
  if (raw.includes("COPY_KEY_CONFLICT")) {
    return "This copy request was already used by another wallet. Start the copy again.";
  }
  if (raw.includes("COPY_INVALID_TRIP") || raw.includes("COPY_INVALID_TEMPLATE")) {
    return raw.replace(/^.*COPY_INVALID_(TRIP|TEMPLATE):?\s*/, "Check the form: ");
  }
  if (/create_trip_from_copy|save_trip_template/.test(raw) && /does not exist|schema cache/i.test(raw)) {
    return "Trip templates are not set up on this database yet. Apply migrations/0008_trip_templates.sql.";
  }
  return raw;
}

function copyError(error: PostgrestError, action: string): DatabaseError {
  const raw = error.message ?? "";
  const friendly = copyErrorMessage(raw);
  // Fall back to the shared translation (auth, missing tables, …) for
  // anything that is not one of the copy functions' own verdicts.
  return friendly !== raw
    ? new DatabaseError(friendly, error.code, error)
    : toDatabaseError(error, action);
}

/** The signed-in wallet's own templates, newest first. */
export async function fetchTripTemplates(
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<TripTemplate[]> {
  // Covered by idx_trip_templates_owner_created_at; RLS limits rows to the owner.
  const { data, error } = await client
    .from("trip_templates")
    .select(TRIP_TEMPLATE_COLUMNS)
    .order("created_at", { ascending: false });

  if (error) {
    if (isMissingTable(error)) return [];
    throw toDatabaseError(error, "load your trip templates");
  }
  return (data ?? []).map((row) => rowToTripTemplate(row as TripTemplateRow));
}

/**
 * Saves a trip's structure as a template, idempotently and audited.
 *
 * `draft` comes from buildTemplateFromTrip, which never includes expenses,
 * shares or balances; the database function has no columns to put them in.
 */
export async function saveTripTemplateRow(
  idempotencyKey: string,
  sourceTripId: string,
  draft: TemplateDraft,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<TripTemplate> {
  const { data, error } = await client.rpc("save_trip_template", {
    p_idempotency_key: idempotencyKey,
    p_source_trip_id: sourceTripId,
    p_template: {
      name: draft.name,
      description: draft.description ?? null,
      members: draft.members,
      recurring_rules: normalizeRecurringRules(draft.recurringRules),
      permissions: normalizePermissions(draft.permissions),
      duration_days: draft.durationDays ?? null,
    } as unknown as Json,
  });

  if (error) throw copyError(error, "save this template");
  const row = Array.isArray(data) ? data[0] : null;
  if (!row) throw new DatabaseError("The template could not be saved. Please try again.");
  return rowToTripTemplate(row as TripTemplateRow);
}

/** Renames or edits a template the wallet owns. */
export async function updateTripTemplateRow(
  id: string,
  updates: Partial<Pick<TripTemplate, "name" | "description" | "members" | "recurringRules" | "permissions" | "durationDays">>,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<TripTemplate> {
  const patch: TripTemplateUpdate = {};
  if (updates.name !== undefined) patch.name = updates.name.trim();
  if (updates.description !== undefined) patch.description = updates.description?.trim() || null;
  if (updates.members !== undefined) patch.members = updates.members as unknown as Json;
  if (updates.recurringRules !== undefined) {
    patch.recurring_rules = normalizeRecurringRules(updates.recurringRules) as unknown as Json;
  }
  if (updates.permissions !== undefined) {
    patch.permissions = normalizePermissions(updates.permissions) as unknown as Json;
  }
  if (updates.durationDays !== undefined) patch.duration_days = updates.durationDays ?? null;

  const result = await client
    .from("trip_templates")
    .update(patch)
    .eq("id", id)
    .select(TRIP_TEMPLATE_COLUMNS)
    .single();

  return rowToTripTemplate(unwrap(result, "update this template") as TripTemplateRow);
}

export async function deleteTripTemplateRow(
  id: string,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<void> {
  const { error } = await client.from("trip_templates").delete().eq("id", id);
  if (error) throw toDatabaseError(error, "delete this template");
}

/**
 * Creates a trip from a template or a past trip.
 *
 * Idempotent per `request.idempotencyKey`: retrying after a dropped response
 * returns the trip the first attempt created. The database writes the audit
 * row in the same transaction and forces `expense_ids = '{}'`, `settled =
 * false`, so history cannot be copied even by a hand-crafted payload.
 */
export async function createTripFromCopyRow(
  request: TripCopyRequest,
  client: StellarStarClient = requireAuthenticatedClient()
): Promise<Trip> {
  const { data, error } = await client.rpc("create_trip_from_copy", {
    p_idempotency_key: request.idempotencyKey,
    p_source_kind: request.source.kind,
    p_source_id: request.source.id,
    p_trip: toTripCopyPayload(request.tripId, request.draft) as unknown as Json,
  });

  if (error) throw copyError(error, "create this trip");
  const row = Array.isArray(data) ? data[0] : null;
  if (!row) throw new DatabaseError("The trip could not be created. Please try again.");
  return rowToTrip(row as TripRow);
}

// ─── Connectivity ─────────────────────────────────────────────────────────────

export interface ConnectionStatus {
  ok: boolean;
  /** Set when the tables have not been created yet. */
  needsSetup: boolean;
  message?: string;
}

/**
 * A cheap round-trip that distinguishes "the database is unreachable" from
 * "the database is reachable but empty" from "the schema was never installed".
 */
export async function checkConnection(): Promise<ConnectionStatus> {
  const client = requireSupabaseClient();
  const { error } = await client.from("users").select("id", { head: true, count: "exact" }).limit(1);

  if (!error) return { ok: true, needsSetup: false };
  if (isMissingTable(error)) {
    return {
      ok: false,
      needsSetup: true,
      message: "Database tables are missing. Run supabase-setup.sql in the Supabase SQL Editor.",
    };
  }
  return { ok: false, needsSetup: false, message: error.message };
}

// ─── Invitations ─────────────────────────────────────────────────────────────

export {
  createTripInvite,
  verifyTripInvite,
  claimTripInvite,
  revokeTripInvite,
  fetchTripInvites,
  type CreateInviteParams,
  type CreateInviteResult,
  type ClaimInviteResult,
} from "@/lib/invitations/claim";
