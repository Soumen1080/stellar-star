"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { buildPaymentEventKey, fetchContractEvents } from "@/lib/stellar/events";
import { getContractPayments } from "@/lib/stellar/contract";
import type { ContractPaymentEvent, ContractPaymentRecord } from "@/types/contract";
import type { Expense } from "@/types/expense";
import { CONTRACT_ID } from "@/lib/utils/constants";
import { reconcileTripWithChainState } from "@/lib/settlement/reconcile";
import { acquirePollSlot, claimGlobalTick } from "@/hooks/usePollBudget";

const BASE_POLL_INTERVAL_MS = 10_000; // 10s
const MAX_POLL_INTERVAL_MS  = 60_000; // 60s
const BACKOFF_FACTOR        = 1.5;
const MIN_VISIBILITY_THROTTLE_MS = 5_000; // 5s minimum between visibility fetches

/**
 * How often to re-read durable contract state during a long-lived session.
 * The event stream covers the fast path; this is the safety net that keeps a
 * session correct once it outlives the RPC retention window, and repairs any
 * event the stream dropped.
 */
const STATE_REFRESH_INTERVAL_MS = 5 * 60_000; // 5min

interface UseContractEventsResult {
  events: ContractPaymentEvent[];
  latestLedger: number;
  isLoading: boolean;
  error: string | null;
  /**
   * True when neither the event stream nor durable contract state could give an
   * authoritative answer (events pruned/truncated *and* state archived). The UI
   * must render this as "settlement status unknown", never as "unpaid".
   */
  degraded: boolean;
  /** Contract storage for this trip is archived or its TTL expired. */
  stateArchived: boolean;
  refresh: () => Promise<void>;
}

export interface UseContractEventsOptions {
  /** If false, periodic background polling is paused (e.g. inactive tab or trip). */
  isActive?: boolean;
  /** If true, the trip is settled and does not require active contract event polling. */
  isSettled?: boolean;
  /** Base polling interval in milliseconds (default: 10,000ms). */
  baseIntervalMs?: number;
  /** Maximum polling interval under backoff (default: 60,000ms). */
  maxIntervalMs?: number;
}

interface WatcherRecord {
  tripId: string;
  cancel: () => void;
  id: number;
}

/** Registry of active trip watchers to cancel stale polls before launching a new watcher. */
const activeTripWatchers = new Map<string, WatcherRecord>();
let watcherSequence = 0;

/** Cancels any active event polling watcher for the given trip. */
export function cancelTripWatcher(tripId: string): void {
  const existing = activeTripWatchers.get(tripId);
  if (existing) {
    existing.cancel();
    activeTripWatchers.delete(tripId);
  }
}

/** Cancels all currently active trip watchers (e.g., when switching wallets or unmounting). */
export function cancelAllTripWatchers(): void {
  for (const watcher of activeTripWatchers.values()) {
    watcher.cancel();
  }
  activeTripWatchers.clear();
}

function recordToEvent(record: ContractPaymentRecord): ContractPaymentEvent {
  return {
    ledger: 0,
    ledgerClosedAt: record.timestamp ? new Date(record.timestamp * 1000).toISOString() : "",
    tripId: record.tripId,
    expenseId: record.expenseId,
    payer: record.payer,
    member: record.member,
    amountStroops: record.amountStroops.toString(),
    asset: record.asset || "native",
    txHash: record.txHash,
    timestamp: record.timestamp,
  };
}

export function useContractEvents(
  tripId: string | undefined,
  expenses?: Expense[],
  options?: UseContractEventsOptions,
): UseContractEventsResult {
  const [events, setEvents]             = useState<ContractPaymentEvent[]>([]);
  const [latestLedger, setLatestLedger] = useState(0);
  const [isLoading, setIsLoading]       = useState(false);
  const [error, setError]               = useState<string | null>(null);
  const [degraded, setDegraded]         = useState(false);
  const [stateArchived, setStateArchived] = useState(false);

  const baseInterval = options?.baseIntervalMs ?? BASE_POLL_INTERVAL_MS;
  const maxInterval = options?.maxIntervalMs ?? MAX_POLL_INTERVAL_MS;

  const ledgerRef = useRef(0);
  ledgerRef.current = latestLedger;

  const expensesRef = useRef(expenses);
  expensesRef.current = expenses;

  const currentIntervalRef = useRef(baseInterval);
  const lastFetchTimeRef   = useRef(0);
  const isFetchingRef      = useRef(false);
  const lastStateReadRef   = useRef(0);
  const timeoutIdRef       = useRef<NodeJS.Timeout | null>(null);

  const fetch_ = useCallback(async (isFirst = false) => {
    if (!tripId || !CONTRACT_ID) return;
    if (isFetchingRef.current) return;

    // Bounded polling: skip this tick if the process-wide budget is spent.
    // A first load bypasses the rate gate so opening a trip always renders,
    // but still respects the concurrency cap.
    if (!isFirst && !claimGlobalTick()) return;
    const releaseSlot = acquirePollSlot();
    if (!releaseSlot) return;

    isFetchingRef.current = true;
    if (isFirst) setIsLoading(true);
    lastFetchTimeRef.current = Date.now();

    try {
      const allNewEvents: ContractPaymentEvent[] = [];

      // 1. Query the real-time event stream first, so we know whether the
      //    durable path is required rather than merely periodic.
      const result = await fetchContractEvents(ledgerRef.current, tripId);
      if (result.events.length > 0) {
        allNewEvents.push(...result.events);
      }

      // 2. Read durable contract storage. This is the only path that works for
      //    a trip older than the RPC retention window, so it runs on first
      //    load, whenever events were pruned or truncated, and on a slow timer
      //    thereafter so a long-lived session stays correct as it ages past
      //    the window.
      const stateIsStale =
        Date.now() - lastStateReadRef.current >= STATE_REFRESH_INTERVAL_MS;
      const needsState =
        isFirst || result.retentionExpired || result.truncated || stateIsStale;

      let stateAuthoritative = false;
      if (needsState) {
        try {
          const stateRes = await getContractPayments(tripId);
          lastStateReadRef.current = Date.now();
          setStateArchived(Boolean(stateRes.isArchived));
          // Archived storage is not evidence of absence — it is unknown.
          stateAuthoritative = stateRes.success && !stateRes.isArchived;
          if (stateRes.success && stateRes.payments.length > 0) {
            allNewEvents.push(...stateRes.payments.map(recordToEvent));
          }
        } catch (err) {
          console.warn("[useContractEvents] Contract state read warning:", err);
        }
      } else {
        // Not re-read this tick, but a recent successful read still stands.
        stateAuthoritative = lastStateReadRef.current > 0;
      }

      const eventsAuthoritative =
        !result.retentionExpired && !result.truncated && !result.error;
      setDegraded(!stateAuthoritative && !eventsAuthoritative);

      if (allNewEvents.length > 0) {
        // Idempotent, order-independent merge keyed on the exact
        // (trip, expense, member, amount, asset) tuple. Re-running a poll or
        // replaying the same records converges to the same set, so missed or
        // duplicated polls are harmless.
        setEvents((prev) => {
          const known = new Set(prev.map(buildPaymentEventKey));
          const seen = new Set<string>();
          const toAdd: ContractPaymentEvent[] = [];
          for (const e of allNewEvents) {
            const key = buildPaymentEventKey(e);
            if (known.has(key) || seen.has(key)) continue;
            seen.add(key);
            toAdd.push(e);
          }
          return toAdd.length > 0 ? [...prev, ...toAdd] : prev;
        });

        // Trigger background reconciliation to converge Supabase app state with on-chain truth
        const currentExpenses = expensesRef.current;
        if (currentExpenses && currentExpenses.length > 0) {
          reconcileTripWithChainState(tripId, currentExpenses, allNewEvents).catch((err) => {
            console.warn("[useContractEvents] Auto-reconciliation warning:", err);
          });
        }

        // Reset backoff interval on receiving events
        currentIntervalRef.current = baseInterval;
      } else if (!isFirst) {
        // Adaptive exponential backoff on idle
        currentIntervalRef.current = Math.min(
          maxInterval,
          Math.round(currentIntervalRef.current * BACKOFF_FACTOR),
        );
      }

      if (result.latestLedger > ledgerRef.current) {
        setLatestLedger(result.latestLedger);
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Event fetch failed.");
      // Exponential backoff on retries after failure to prevent hammering RPC
      currentIntervalRef.current = Math.min(
        maxInterval,
        Math.round(currentIntervalRef.current * BACKOFF_FACTOR),
      );
    } finally {
      releaseSlot();
      isFetchingRef.current = false;
      if (isFirst) setIsLoading(false);
    }
  }, [tripId, baseInterval, maxInterval]);

  const refresh = useCallback(async () => {
    currentIntervalRef.current = baseInterval;
    await fetch_();
  }, [fetch_, baseInterval]);

  useEffect(() => {
    if (!tripId || !CONTRACT_ID) return;

    // Cancel any stale watcher for the same trip before launching a new watcher
    cancelTripWatcher(tripId);

    const watcherId = ++watcherSequence;
    let isSubscribed = true;

    const cancel = () => {
      isSubscribed = false;
      if (timeoutIdRef.current) {
        clearTimeout(timeoutIdRef.current);
        timeoutIdRef.current = null;
      }
    };

    activeTripWatchers.set(tripId, { tripId, cancel, id: watcherId });

    lastStateReadRef.current = 0;
    currentIntervalRef.current = baseInterval;

    fetch_(true);

    const isActive = options?.isActive ?? true;
    const isSettled = options?.isSettled ?? false;

    // Pause periodic polling if trip is not active or is settled
    if (!isActive || isSettled) {
      return () => {
        cancel();
        if (activeTripWatchers.get(tripId)?.id === watcherId) {
          activeTripWatchers.delete(tripId);
        }
      };
    }

    const scheduleNextPoll = () => {
      if (!isSubscribed) return;
      // Pause polling when the browser tab is hidden to save CPU and bandwidth
      if (typeof document !== "undefined" && document.hidden) return;

      timeoutIdRef.current = setTimeout(async () => {
        if (!isSubscribed) return;
        await fetch_();
        if (isSubscribed) {
          scheduleNextPoll();
        }
      }, currentIntervalRef.current);
    };

    scheduleNextPoll();

    const onVisibilityChange = () => {
      if (typeof document === "undefined") return;
      if (document.hidden) {
        // Tab is hidden: pause poll timer
        if (timeoutIdRef.current) {
          clearTimeout(timeoutIdRef.current);
          timeoutIdRef.current = null;
        }
      } else {
        // Tab is visible: resume polling if still subscribed
        if (!isSubscribed) return;
        const elapsed = Date.now() - lastFetchTimeRef.current;
        if (elapsed >= MIN_VISIBILITY_THROTTLE_MS) {
          currentIntervalRef.current = baseInterval;
          void fetch_();
        }
        scheduleNextPoll();
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancel();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (activeTripWatchers.get(tripId)?.id === watcherId) {
        activeTripWatchers.delete(tripId);
      }
    };
  }, [tripId, fetch_, baseInterval, options?.isActive, options?.isSettled]);

  return { events, latestLedger, isLoading, error, degraded, stateArchived, refresh };
}
