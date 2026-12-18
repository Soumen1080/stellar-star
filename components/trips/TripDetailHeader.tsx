"use client";

import React from "react";
import { CalendarDays, CheckCheck, Copy, Edit2, LayoutTemplate, ReceiptText, Trash2, Users } from "lucide-react";
import { TripMembersList } from "@/components/trips/TripMembersList";
import type { Expense } from "@/types/expense";
import type { Trip } from "@/types/trip";

import { Money as MoneyDisplay } from "@/components/ui/Money";
import { Money } from "@/lib/money";
import { settlementAssetOf } from "@/lib/settlement/expenseAsset";

interface TripDetailHeaderProps {
  trip: Trip;
  expenses: Expense[];
  onOpenInvite?: () => void;
  /** Save this trip's members, rules and permissions as a template. */
  onSaveTemplate?: () => void;
  /** Start a new trip from this one's structure. */
  onDuplicate?: () => void;
  /** Edit this trip's name, members, dates or preferences. */
  onEdit?: () => void;
  /** Delete this trip. */
  onDelete?: () => void;
  currentWallet?: string | null;
  onRoleChanged?: () => Promise<void>;
}

function formatTripDates(startsOn?: string, endsOn?: string): string | null {
  if (startsOn && endsOn) return startsOn === endsOn ? startsOn : `${startsOn} → ${endsOn}`;
  if (startsOn) return `From ${startsOn}`;
  if (endsOn) return `Until ${endsOn}`;
  return null;
}

export function TripDetailHeader({
  trip,
  expenses,
  onOpenInvite,
  onSaveTemplate,
  onDuplicate,
  onEdit,
  onDelete,
  currentWallet,
  onRoleChanged,
}: TripDetailHeaderProps) {
  // Group by SETTLEMENT asset. Grouping by `expense.currency` split a trip of
  // EUR- and USD-entered expenses into two buckets and labelled it "Mixed
  // Assets", even though every amount was already converted to XLM and the
  // trip is single-asset.
  const totalsByAsset = expenses.reduce((acc, expense) => {
    const asset = settlementAssetOf(expense);
    const amount = Money.tryParse(expense.totalAmount) ?? Money.zero();
    acc[asset] = (acc[asset] ?? Money.zero()).plus(amount);
    return acc;
  }, {} as Record<string, Money>);

  const shares = expenses.flatMap((expense) => expense.shares);
  const paidShares = shares.filter((share) => share.paid).length;

  const assetEntries = Object.entries(totalsByAsset).sort(([a], [b]) => a.localeCompare(b));
  let displayTotal: React.ReactNode = null;
  if (assetEntries.length > 0) {
    displayTotal = (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        {assetEntries.map(([assetKey, amount], idx) => {
          const asset = assetKey === "native" ? "XLM" : assetKey.split(":")[0];
          return (
            <React.Fragment key={assetKey}>
              {idx > 0 && <span aria-hidden="true">·</span>}
              <MoneyDisplay amount={amount} asset={asset} />
            </React.Fragment>
          );
        })}
        <span> total</span>
      </span>
    );
  }

  const dates = formatTripDates(trip.startsOn, trip.endsOn);
  const actionClass =
    "inline-flex items-center gap-1 rounded-lg border border-[#E5E5E5] px-2.5 py-1.5 text-[11px] font-bold text-[#555] hover:bg-[#F0F0F0] hover:text-[#0F0F14] transition-all";

  return (
    <div className="bg-white rounded-2xl border border-[#E5E5E5] p-5 mb-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <h1 className="text-lg font-black text-[#0F0F14]">{trip.name}</h1>
            {trip.settled && (
              <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase px-2 py-0.5 bg-[#2DD4BF]/30 text-[#134E4A] rounded-full">
                <CheckCheck size={9} />
                Settled
              </span>
            )}
          </div>
          {trip.description && <p className="text-sm text-[#888] mb-3">{trip.description}</p>}
          <div className="flex flex-wrap gap-4 text-xs text-[#AAA]">
            <span className="flex items-center gap-1">
              <Users size={11} />
              {trip.members.length} members
            </span>
            <span className="flex items-center gap-1">
              <ReceiptText size={11} />
              {expenses.length} expense{expenses.length !== 1 ? "s" : ""}
            </span>
            {displayTotal && (
              <span className="font-semibold text-[#555]">{displayTotal}</span>
            )}
            {shares.length > 0 && (
              <span className="text-[#134E4A]">
                {paidShares}/{shares.length} shares paid
              </span>
            )}
            {dates && (
              <span className="flex items-center gap-1">
                <CalendarDays size={11} />
                {dates}
              </span>
            )}
          </div>
        </div>
        {(onEdit || onSaveTemplate || onDuplicate || onDelete) && (
          <div className="flex shrink-0 flex-col gap-1.5 sm:flex-row">
            {onEdit && (
              <button type="button" onClick={onEdit} className={actionClass}>
                <Edit2 size={11} />
                Edit
              </button>
            )}
            {onSaveTemplate && (
              <button type="button" onClick={onSaveTemplate} className={actionClass}>
                <LayoutTemplate size={11} />
                Save as template
              </button>
            )}
            {onDuplicate && (
              <button type="button" onClick={onDuplicate} className={actionClass}>
                <Copy size={11} />
                Duplicate
              </button>
            )}
            {onDelete && (
              <button
                type="button"
                onClick={onDelete}
                className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1.5 text-[11px] font-bold text-red-600 hover:bg-red-50 transition-all"
              >
                <Trash2 size={11} />
                Delete
              </button>
            )}
          </div>
        )}
      </div>

      <TripMembersList
        trip={trip}
        members={trip.members}
        currentWallet={currentWallet}
        onRoleChanged={onRoleChanged}
        onOpenInvite={onOpenInvite}
      />
    </div>
  );
}
