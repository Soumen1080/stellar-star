/**
 * lib/api/validators.ts
 *
 * Runtime request and database-row validators for the Developer API v1 (#514).
 * Replaces unchecked casts (`any`, `as unknown as`) with structured validation,
 * field-level 400 errors, exact BigInt monetary parsing, and sanitized database
 * row mapping errors.
 *
 * ---------------------------------------------------------------------------
 * Valid API Requests & Produced Database Rows
 * ---------------------------------------------------------------------------
 *
 * 1. Create Trip (`POST /api/v1/trips`)
 *    Request body:
 *    ```json
 *    {
 *      "name": "Kyoto Summit 2026",
 *      "description": "",
 *      "starts_on": "2026-11-01",
 *      "ends_on": "2026-11-07",
 *      "members": [
 *        { "id": "m-alice", "name": "Alice", "wallet_address": "GA7Q...", "weight": 1 },
 *        { "name": "Guest Bob" }
 *      ]
 *    }
 *    ```
 *    - Required: `name` (non-empty string), `members` (non-empty array of member objects, each with non-empty `name`).
 *    - Omittable: `description`, `starts_on`, `ends_on`, `members[].id` (generated UUID when omitted),
 *      `members[].wallet_address`, `members[].weight`, `members[].role`.
 *    - Explicitly empty allowed: `description: ""`, `starts_on: ""`, `ends_on: ""`, `members[].wallet_address: ""`.
 *    - Produced `trips` DB row:
 *      `{ id, name, description: string | null, members: Member[], expense_ids: [], starts_on: string | null, ends_on: string | null, settled: false, created_by_wallet, member_wallets: string[], created_at }`.
 *
 * 2. Create Expense (`POST /api/v1/expenses`)
 *    Request body (equal split):
 *    ```json
 *    {
 *      "trip_id": "trip-uuid",
 *      "title": "Coworking Space Pass",
 *      "description": "",
 *      "total_amount": "80.0000000",
 *      "currency": "EUR",
 *      "split_mode": "equal",
 *      "paid_by_member_id": "m-alice"
 *    }
 *    ```
 *    Request body (custom split):
 *    ```json
 *    {
 *      "trip_id": "trip-uuid",
 *      "title": "Team Dinner",
 *      "total_amount": "120.50",
 *      "currency": "XLM",
 *      "split_mode": "custom",
 *      "paid_by_member_id": "m-alice",
 *      "members": [
 *        { "id": "m-alice", "name": "Alice", "weight": 2 },
 *        { "id": "m-bob", "name": "Bob", "weight": 1 }
 *      ]
 *    }
 *    ```
 *    - Required: `trip_id` (non-empty string), `title` (non-empty string), `total_amount` (positive decimal string, <= 7 fractional digits).
 *    - Omittable: `description`, `currency` (defaults to `"XLM"`), `split_mode` (defaults to `"equal"`),
 *      `paid_by_member_id` (defaults to caller's trip member or first trip member when omitted; if supplied, must exist in `members`),
 *      `members` (defaults to trip's member list; required to supply positive `weight`s—via `members[].weight` or `weights` map—when `split_mode` is `"custom"`).
 *    - Explicitly empty allowed: `description: ""`. (Explicitly empty `paid_by_member_id: ""`, `currency: ""`, or `split_mode: ""` is rejected.)
 *    - Produced `expenses` DB row:
 *      `{ id, trip_id, title, description: string | null, total_amount: "80.0000000", currency, settled: false, paid_by_member_id, split_mode, members: Member[], shares: SplitShare[], created_at }`.
 */

import { DECIMALS, Money } from "@/lib/money";
import type { Expense, Member, SplitMode, SplitShare, TripRole } from "@/types/expense";
import type { Trip } from "@/types/trip";

export interface FieldError {
  field: string;
  message: string;
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: FieldError[]; message: string };

export interface ValidatedTripInput {
  name: string;
  description: string;
  startsOn?: string;
  endsOn?: string;
  members: Member[];
}

export interface ValidatedExpenseInput {
  tripId: string;
  title: string;
  description?: string;
  totalAmountMoney: Money;
  totalAmount: string;
  currency: string;
  splitMode: SplitMode;
  paidByMemberId: string;
  members: Member[];
}

/**
 * Thrown when a persisted database row fails runtime schema validation.
 * Intentionally NOT a PublicApiError so `toPublicErrorResponse` logs the
 * internal cause server-side and returns a sanitized 500 error to callers.
 */
export class DatabaseRowMappingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DatabaseRowMappingError";
  }
}

const VALID_SPLIT_MODES: ReadonlySet<string> = new Set<SplitMode>(["equal", "custom"]);
const VALID_TRIP_ROLES: ReadonlySet<string> = new Set<TripRole>([
  "owner",
  "organizer",
  "contributor",
  "viewer",
  "custom",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail<T>(errors: FieldError[], summary?: string): ValidationResult<T> {
  const message =
    summary ??
    (errors.length === 1
      ? errors[0].message
      : `Validation failed on ${errors.map((e) => e.field).join(", ")}.`);
  return { ok: false, errors, message };
}

function parseIsoDateOnly(
  value: unknown,
  field: string,
  errors: FieldError[],
): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    errors.push({ field, message: `${field} must be a YYYY-MM-DD date string.` });
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    errors.push({ field, message: `${field} must be formatted as YYYY-MM-DD.` });
    return undefined;
  }
  const parsed = new Date(`${trimmed}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== trimmed) {
    errors.push({ field, message: `${field} is not a valid calendar date.` });
    return undefined;
  }
  return trimmed;
}

/**
 * Parses a positive decimal monetary string without floating-point arithmetic.
 * Enforces <= 7 decimal places (ledger stroop precision).
 */
export function parsePositiveMoneyString(
  raw: unknown,
  field = "total_amount",
): { ok: true; money: Money; formatted: string } | { ok: false; error: FieldError } {
  if (typeof raw !== "string") {
    return {
      ok: false,
      error: { field, message: `${field} must be a positive decimal string.` },
    };
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: { field, message: `${field} is required.` },
    };
  }

  const match = /^(-)?(\d+)(?:\.(\d*))?$/.exec(trimmed);
  if (!match) {
    return {
      ok: false,
      error: { field, message: `${field} must be a valid decimal number string.` },
    };
  }

  if (match[1] === "-") {
    return {
      ok: false,
      error: { field, message: `${field} must be greater than zero.` },
    };
  }

  const fraction = match[3] ?? "";
  if (match[3] !== undefined && fraction.length === 0) {
    return {
      ok: false,
      error: { field, message: `${field} must include digits after the decimal point.` },
    };
  }

  if (fraction.length > DECIMALS) {
    return {
      ok: false,
      error: {
        field,
        message: `${field} must have at most ${DECIMALS} decimal places.`,
      },
    };
  }

  const parsed = Money.tryParse(trimmed);
  if (!parsed) {
    return {
      ok: false,
      error: { field, message: `${field} exceeds supported monetary precision or range.` },
    };
  }

  if (parsed.stroops <= 0n) {
    return {
      ok: false,
      error: { field, message: `${field} must be greater than zero.` },
    };
  }

  return { ok: true, money: parsed, formatted: parsed.format(DECIMALS) };
}

function validateMemberList(
  rawMembers: unknown,
  options: { requireIds: boolean; requirePositiveWeight: boolean },
  errors: FieldError[],
): Member[] {
  if (!Array.isArray(rawMembers) || rawMembers.length === 0) {
    errors.push({ field: "members", message: "members must be a non-empty array." });
    return [];
  }

  const members: Member[] = [];
  const seenIds = new Map<string, number>();
  const seenWallets = new Map<string, number>();

  rawMembers.forEach((item, index) => {
    const prefix = `members[${index}]`;
    if (!isPlainObject(item)) {
      errors.push({ field: prefix, message: `${prefix} must be an object.` });
      return;
    }

    let id: string;
    if (item.id === undefined) {
      if (options.requireIds) {
        errors.push({ field: `${prefix}.id`, message: `${prefix}.id is required.` });
        return;
      }
      id = crypto.randomUUID();
    } else if (typeof item.id !== "string" || !item.id.trim()) {
      errors.push({ field: `${prefix}.id`, message: `${prefix}.id must be a non-empty string.` });
      return;
    } else {
      id = item.id.trim();
    }

    const existingIdIdx = seenIds.get(id);
    if (existingIdIdx !== undefined) {
      errors.push({
        field: `${prefix}.id`,
        message: `Duplicate member id '${id}' (already used at members[${existingIdIdx}]).`,
      });
    } else {
      seenIds.set(id, index);
    }

    if (typeof item.name !== "string" || !item.name.trim()) {
      errors.push({ field: `${prefix}.name`, message: `${prefix}.name is required.` });
      return;
    }
    const name = item.name.trim();

    let walletAddress: string | undefined;
    const rawWallet = item.wallet_address ?? item.walletAddress;
    if (rawWallet !== undefined && rawWallet !== null) {
      if (typeof rawWallet !== "string") {
        errors.push({
          field: `${prefix}.wallet_address`,
          message: `${prefix}.wallet_address must be a string.`,
        });
      } else {
        const trimmedWallet = rawWallet.trim();
        if (trimmedWallet !== "") {
          if (/\s/.test(trimmedWallet)) {
            errors.push({
              field: `${prefix}.wallet_address`,
              message: `${prefix}.wallet_address must not contain whitespace.`,
            });
          } else {
            walletAddress = trimmedWallet.toUpperCase();
            const existingWalletIdx = seenWallets.get(walletAddress);
            if (existingWalletIdx !== undefined) {
              errors.push({
                field: `${prefix}.wallet_address`,
                message: `Duplicate wallet_address (already used at members[${existingWalletIdx}]).`,
              });
            } else {
              seenWallets.set(walletAddress, index);
            }
          }
        }
      }
    }

    let weight: number | undefined;
    if (item.weight !== undefined) {
      if (typeof item.weight !== "number" || !Number.isFinite(item.weight) || item.weight <= 0) {
        errors.push({
          field: `${prefix}.weight`,
          message: `${prefix}.weight must be a positive finite number.`,
        });
      } else {
        weight = item.weight;
      }
    } else if (options.requirePositiveWeight) {
      errors.push({
        field: `${prefix}.weight`,
        message: `${prefix}.weight is required when split_mode is 'custom'.`,
      });
    }

    let role: TripRole | undefined;
    if (item.role !== undefined) {
      if (typeof item.role !== "string" || !VALID_TRIP_ROLES.has(item.role)) {
        errors.push({
          field: `${prefix}.role`,
          message: `${prefix}.role is not a valid trip role.`,
        });
      } else {
        role = item.role as TripRole;
      }
    }

    members.push({
      id,
      name,
      ...(walletAddress ? { walletAddress } : {}),
      ...(weight !== undefined ? { weight } : {}),
      ...(role ? { role } : {}),
    });
  });

  return members;
}

export function validateCreateTripRequest(body: unknown): ValidationResult<ValidatedTripInput> {
  if (!isPlainObject(body)) {
    return fail([{ field: "body", message: "Request body must be a JSON object." }]);
  }

  const errors: FieldError[] = [];

  if (typeof body.name !== "string" || !body.name.trim()) {
    errors.push({ field: "name", message: "Trip name is required." });
  }

  let description = "";
  if (body.description !== undefined && body.description !== null) {
    if (typeof body.description !== "string") {
      errors.push({ field: "description", message: "description must be a string." });
    } else {
      description = body.description.trim();
    }
  }

  const startsOn = parseIsoDateOnly(body.starts_on, "starts_on", errors);
  const endsOn = parseIsoDateOnly(body.ends_on, "ends_on", errors);
  if (startsOn && endsOn && endsOn < startsOn) {
    errors.push({ field: "ends_on", message: "ends_on must not be before starts_on." });
  }

  const members = validateMemberList(
    body.members,
    { requireIds: false, requirePositiveWeight: false },
    errors,
  );

  if (errors.length > 0) {
    return fail(errors);
  }

  return {
    ok: true,
    value: {
      name: (body.name as string).trim(),
      description,
      startsOn,
      endsOn,
      members,
    },
  };
}

export function validateCreateExpenseRequest(
  body: unknown,
  tripMembers: Member[],
  callerWallet: string,
): ValidationResult<ValidatedExpenseInput> {
  if (!isPlainObject(body)) {
    return fail([{ field: "body", message: "Request body must be a JSON object." }]);
  }

  const errors: FieldError[] = [];

  if (typeof body.trip_id !== "string" || !body.trip_id.trim()) {
    errors.push({ field: "trip_id", message: "trip_id is required." });
  }

  if (typeof body.title !== "string" || !body.title.trim()) {
    errors.push({ field: "title", message: "title is required." });
  }

  let description: string | undefined;
  if (body.description !== undefined && body.description !== null) {
    if (typeof body.description !== "string") {
      errors.push({ field: "description", message: "description must be a string." });
    } else {
      const trimmedDesc = body.description.trim();
      description = trimmedDesc === "" ? undefined : trimmedDesc;
    }
  }

  const moneyResult = parsePositiveMoneyString(body.total_amount, "total_amount");
  if (!moneyResult.ok) {
    errors.push(moneyResult.error);
  }

  let currency = "XLM";
  if (body.currency !== undefined) {
    if (typeof body.currency !== "string" || !/^[A-Za-z0-9]{2,12}$/.test(body.currency.trim())) {
      errors.push({
        field: "currency",
        message: "currency must be a 2-12 character alphanumeric asset or currency code.",
      });
    } else {
      currency = body.currency.trim().toUpperCase();
    }
  }

  let splitMode: SplitMode = "equal";
  if (body.split_mode !== undefined) {
    if (typeof body.split_mode !== "string" || !VALID_SPLIT_MODES.has(body.split_mode)) {
      errors.push({
        field: "split_mode",
        message: "split_mode must be 'equal' or 'custom'.",
      });
    } else {
      splitMode = body.split_mode as SplitMode;
    }
  }

  // Validate optional `weights` map ({ [memberId]: number }) for custom splits
  let weightsMap: Record<string, number> | undefined;
  if (body.weights !== undefined) {
    if (!isPlainObject(body.weights)) {
      errors.push({ field: "weights", message: "weights must be an object mapping member id to weight." });
    } else {
      weightsMap = {};
      for (const [key, val] of Object.entries(body.weights)) {
        if (typeof val !== "number" || !Number.isFinite(val) || val <= 0) {
          errors.push({
            field: `weights.${key}`,
            message: `weights.${key} must be a positive finite number.`,
          });
        } else {
          weightsMap[key] = val;
        }
      }
    }
  }

  // Resolve and validate member list
  let resolvedMembers: Member[];
  if (body.members !== undefined) {
    resolvedMembers = validateMemberList(
      body.members,
      {
        requireIds: true,
        requirePositiveWeight: splitMode === "custom" && weightsMap === undefined,
      },
      errors,
    );
  } else {
    resolvedMembers = tripMembers.map((m) => ({ ...m }));
  }

  if (weightsMap) {
    resolvedMembers = resolvedMembers.map((m) => {
      const overrideWeight = weightsMap![m.id];
      return overrideWeight !== undefined ? { ...m, weight: overrideWeight } : m;
    });
  }

  if (splitMode === "custom") {
    const missingOrInvalidWeights = resolvedMembers.some(
      (m) => typeof m.weight !== "number" || !Number.isFinite(m.weight) || m.weight <= 0,
    );
    if (missingOrInvalidWeights && !errors.some((e) => e.field.startsWith("members[") && e.field.endsWith(".weight"))) {
      errors.push({
        field: body.members !== undefined ? "members" : "weights",
        message: "Custom split mode requires a positive finite weight for every member.",
      });
    }
  }

  // Resolve and validate payer membership
  let paidByMemberId = "";
  if (body.paid_by_member_id !== undefined) {
    if (typeof body.paid_by_member_id !== "string" || !body.paid_by_member_id.trim()) {
      errors.push({
        field: "paid_by_member_id",
        message: "paid_by_member_id must be a non-empty member id.",
      });
    } else {
      const candidate = body.paid_by_member_id.trim();
      if (resolvedMembers.length > 0 && !resolvedMembers.some((m) => m.id === candidate)) {
        errors.push({
          field: "paid_by_member_id",
          message: "paid_by_member_id must belong to the provided member list.",
        });
      } else {
        paidByMemberId = candidate;
      }
    }
  } else if (resolvedMembers.length > 0) {
    const normalizedCaller = callerWallet.trim().toUpperCase();
    const callerMember = resolvedMembers.find(
      (m) => m.walletAddress?.trim().toUpperCase() === normalizedCaller,
    );
    paidByMemberId = callerMember?.id ?? resolvedMembers[0].id;
  } else {
    errors.push({
      field: "paid_by_member_id",
      message: "At least one member is required to assign paid_by_member_id.",
    });
  }

  if (errors.length > 0 || !moneyResult.ok) {
    return fail(errors);
  }

  return {
    ok: true,
    value: {
      tripId: (body.trip_id as string).trim(),
      title: (body.title as string).trim(),
      description,
      totalAmountMoney: moneyResult.money,
      totalAmount: moneyResult.formatted,
      currency,
      splitMode,
      paidByMemberId,
      members: resolvedMembers,
    },
  };
}

// ---------------------------------------------------------------------------
// Database Row Validators (prevent unchecked casts from repository rows)
// ---------------------------------------------------------------------------

function requireNonEmptyString(
  row: Record<string, unknown>,
  column: string,
  table: string,
): string {
  const value = row[column];
  if (typeof value !== "string" || !value.trim()) {
    throw new DatabaseRowMappingError(`Invalid or missing '${column}' in ${table} row.`);
  }
  return value.trim();
}

export function parseDatabaseMember(raw: unknown, index: number, table: string): Member {
  if (!isPlainObject(raw)) {
    throw new DatabaseRowMappingError(`Invalid member object at index ${index} in ${table} row.`);
  }
  const id = raw.id;
  const name = raw.name;
  if (typeof id !== "string" || !id.trim()) {
    throw new DatabaseRowMappingError(`Missing member id at index ${index} in ${table} row.`);
  }
  if (typeof name !== "string" || !name.trim()) {
    throw new DatabaseRowMappingError(`Missing member name at index ${index} in ${table} row.`);
  }

  const walletRaw = raw.walletAddress ?? raw.wallet_address;
  let walletAddress: string | undefined;
  if (walletRaw !== undefined && walletRaw !== null) {
    if (typeof walletRaw !== "string") {
      throw new DatabaseRowMappingError(`Invalid member walletAddress at index ${index} in ${table} row.`);
    }
    const trimmed = walletRaw.trim();
    if (trimmed) walletAddress = trimmed;
  }

  let weight: number | undefined;
  if (raw.weight !== undefined && raw.weight !== null) {
    if (typeof raw.weight !== "number" || !Number.isFinite(raw.weight) || raw.weight <= 0) {
      throw new DatabaseRowMappingError(`Invalid member weight at index ${index} in ${table} row.`);
    }
    weight = raw.weight;
  }

  let role: TripRole | undefined;
  if (raw.role !== undefined && raw.role !== null) {
    if (typeof raw.role !== "string" || !VALID_TRIP_ROLES.has(raw.role)) {
      throw new DatabaseRowMappingError(`Invalid member role at index ${index} in ${table} row.`);
    }
    role = raw.role as TripRole;
  }

  return {
    id: id.trim(),
    name: name.trim(),
    ...(walletAddress ? { walletAddress } : {}),
    ...(weight !== undefined ? { weight } : {}),
    ...(role ? { role } : {}),
  };
}

function parseDatabaseShare(raw: unknown, index: number): SplitShare {
  if (!isPlainObject(raw)) {
    throw new DatabaseRowMappingError(`Invalid share object at index ${index} in expenses row.`);
  }
  const memberId = raw.memberId;
  const name = raw.name;
  const amount = raw.amount;
  if (typeof memberId !== "string" || !memberId.trim()) {
    throw new DatabaseRowMappingError(`Missing share memberId at index ${index} in expenses row.`);
  }
  if (typeof name !== "string" || !name.trim()) {
    throw new DatabaseRowMappingError(`Missing share name at index ${index} in expenses row.`);
  }
  if (typeof amount !== "string" || !Money.tryParse(amount)) {
    throw new DatabaseRowMappingError(`Invalid share amount at index ${index} in expenses row.`);
  }
  if (typeof raw.paid !== "boolean") {
    throw new DatabaseRowMappingError(`Invalid share paid flag at index ${index} in expenses row.`);
  }

  return {
    memberId: memberId.trim(),
    name: name.trim(),
    ...(typeof raw.walletAddress === "string" && raw.walletAddress.trim()
      ? { walletAddress: raw.walletAddress.trim() }
      : {}),
    amount: Money.parse(amount).format(DECIMALS),
    paid: raw.paid,
    ...(typeof raw.txHash === "string" && raw.txHash.trim() ? { txHash: raw.txHash.trim() } : {}),
  };
}

export function parseDatabaseTripRow(raw: unknown): Trip {
  if (!isPlainObject(raw)) {
    throw new DatabaseRowMappingError("Trips row must be an object.");
  }

  const id = requireNonEmptyString(raw, "id", "trips");
  const name = requireNonEmptyString(raw, "name", "trips");
  const createdAt = requireNonEmptyString(raw, "created_at", "trips");

  if (!Array.isArray(raw.members)) {
    throw new DatabaseRowMappingError("Invalid or missing 'members' in trips row.");
  }
  const members = raw.members.map((m, idx) => parseDatabaseMember(m, idx, "trips"));
  const memberIds = new Set<string>();
  for (const m of members) {
    if (memberIds.has(m.id)) {
      throw new DatabaseRowMappingError("Duplicate member id in trips row.");
    }
    memberIds.add(m.id);
  }

  let expenseIds: string[] = [];
  if (raw.expense_ids !== undefined && raw.expense_ids !== null) {
    if (!Array.isArray(raw.expense_ids) || raw.expense_ids.some((e) => typeof e !== "string")) {
      throw new DatabaseRowMappingError("Invalid 'expense_ids' in trips row.");
    }
    expenseIds = raw.expense_ids as string[];
  }

  if (raw.description !== undefined && raw.description !== null && typeof raw.description !== "string") {
    throw new DatabaseRowMappingError("Invalid 'description' in trips row.");
  }

  const startsOn =
    typeof raw.starts_on === "string" && raw.starts_on.trim() ? raw.starts_on.trim() : undefined;
  const endsOn =
    typeof raw.ends_on === "string" && raw.ends_on.trim() ? raw.ends_on.trim() : undefined;
  const createdByWallet =
    typeof raw.created_by_wallet === "string" && raw.created_by_wallet.trim()
      ? raw.created_by_wallet.trim()
      : undefined;

  return {
    id,
    name,
    description: typeof raw.description === "string" ? raw.description : "",
    members,
    expenseIds,
    ...(startsOn ? { startsOn } : {}),
    ...(endsOn ? { endsOn } : {}),
    createdAt,
    settled: Boolean(raw.settled),
    ...(createdByWallet ? { createdByWallet } : {}),
  };
}

export function parseDatabaseExpenseRow(raw: unknown): Expense {
  if (!isPlainObject(raw)) {
    throw new DatabaseRowMappingError("Expenses row must be an object.");
  }

  const id = requireNonEmptyString(raw, "id", "expenses");
  const title = requireNonEmptyString(raw, "title", "expenses");
  const currency = requireNonEmptyString(raw, "currency", "expenses");
  const paidByMemberId = requireNonEmptyString(raw, "paid_by_member_id", "expenses");
  const createdAt = requireNonEmptyString(raw, "created_at", "expenses");

  const rawTotal = raw.total_amount;
  const moneyResult = parsePositiveMoneyString(rawTotal, "total_amount");
  if (!moneyResult.ok) {
    throw new DatabaseRowMappingError("Invalid or missing 'total_amount' in expenses row.");
  }

  const splitMode = raw.split_mode;
  if (typeof splitMode !== "string" || !VALID_SPLIT_MODES.has(splitMode)) {
    throw new DatabaseRowMappingError("Invalid or missing 'split_mode' in expenses row.");
  }

  if (!Array.isArray(raw.members) || raw.members.length === 0) {
    throw new DatabaseRowMappingError("Invalid or missing 'members' in expenses row.");
  }
  const members = raw.members.map((m, idx) => parseDatabaseMember(m, idx, "expenses"));
  const memberIds = new Set<string>();
  for (const m of members) {
    if (memberIds.has(m.id)) {
      throw new DatabaseRowMappingError("Duplicate member id in expenses row.");
    }
    memberIds.add(m.id);
  }
  if (!memberIds.has(paidByMemberId)) {
    throw new DatabaseRowMappingError("paid_by_member_id does not belong to members in expenses row.");
  }

  if (!Array.isArray(raw.shares)) {
    throw new DatabaseRowMappingError("Invalid or missing 'shares' in expenses row.");
  }
  const shares = raw.shares.map((s, idx) => parseDatabaseShare(s, idx));

  if (raw.description !== undefined && raw.description !== null && typeof raw.description !== "string") {
    throw new DatabaseRowMappingError("Invalid 'description' in expenses row.");
  }

  return {
    id,
    title,
    ...(typeof raw.description === "string" ? { description: raw.description } : {}),
    totalAmount: moneyResult.formatted,
    currency,
    settled: Boolean(raw.settled),
    paidByMemberId,
    splitMode: splitMode as SplitMode,
    members,
    shares,
    createdAt,
  };
}
