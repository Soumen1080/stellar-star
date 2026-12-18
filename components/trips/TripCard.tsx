"use client";

import React, { useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { Users, ReceiptText, ChevronRight, Trash2, CheckCheck, Edit2 } from "lucide-react";
import type { Trip } from "@/types/trip";
import { useDemoMode } from "@/components/auth/DevelopmentDemo";
import { cn } from "@/lib/utils";
import { Modal, ModalFooter } from "@/components/ui/Modal";
import { WalletAddressBadge } from "@/components/ui/WalletAddressBadge";

import { Money } from "@/components/ui/Money";
import { type Money as MoneyType } from "@/lib/money";
import { useLocale } from "@/context/LocaleContext";

interface TripCardProps {
  trip: Trip;
  expenseCount?: number;
  totalsByAsset?: Record<string, number | string | MoneyType>;
  onDelete: (id: string) => void;
  onEdit?: (trip: Trip) => void;
  index?: number;
  connectedWalletAddress?: string | null;
}

export function TripCard({
  trip,
  expenseCount = 0,
  totalsByAsset = {},
  onDelete,
  onEdit,
  index = 0,
  connectedWalletAddress,
}: TripCardProps) {
  const { formatDate } = useLocale();
  const demo = useDemoMode();
  const [isDeleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const createdAt = formatDate(trip.createdAt, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
 
  const isOwner =
    demo ||
    (!!connectedWalletAddress &&
      !!trip.createdByWallet &&
      trip.createdByWallet === connectedWalletAddress);
  const canDelete = !!onDelete && isOwner;
  const canShowDeleteHint = !!onDelete && !isOwner;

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
              <Money amount={amount} asset={asset} />
            </React.Fragment>
          );
        })}
      </span>
    );
  }

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.97 }}
      transition={{ delay: index * 0.04 }}
      className={cn(
        "bg-white rounded-2xl border overflow-hidden transition-all hover:shadow-sm",
        trip.settled ? "border-[#2DD4BF]/40" : "border-[#E5E5E5] hover:border-[#D0D0D0]"
      )}
    >
      <Link href={`/trips/${trip.id}`} className="block p-4">
        <div className="flex items-start justify-between gap-3">
          {/* Icon + info */}
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[#0F0F14] flex items-center justify-center shrink-0">
              <span className="text-[#2DD4BF] text-base">✈</span>
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 mb-0.5">
                <p className="text-sm font-bold text-[#0F0F14] truncate">{trip.name}</p>
                {trip.settled && (
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase px-2 py-0.5 bg-[#2DD4BF]/30 text-[#134E4A] rounded-full">
                    <CheckCheck size={9} />
                    Settled
                  </span>
                )}
              </div>
              {trip.description && (
                <p className="text-xs text-[#888] truncate mb-1.5">{trip.description}</p>
              )}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#AAA]">
                <span className="flex items-center gap-1">
                  <Users size={10} />
                  {trip.members.length} members
                </span>
                <span className="flex items-center gap-1">
                  <ReceiptText size={10} />
                  {expenseCount} expense{expenseCount !== 1 ? "s" : ""}
                </span>
                {displayTotal && (
                  <span className="font-semibold text-[#555]">
                    {displayTotal}
                  </span>
                )}
              </div>
            </div>
          </div>

          <ChevronRight size={14} className="text-[#CCC] shrink-0 mt-1" />
        </div>
      </Link>

      {/* Footer */}
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-t border-[#F5F5F5]">
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 text-[10px] text-[#BBB]">{createdAt}</span>
          {trip.createdByWallet && (
            <WalletAddressBadge
              address={trip.createdByWallet}
              className="max-w-[9rem]"
            />
          )}
        </div>
        <div className="flex items-center gap-1">
          {onEdit && isOwner && (
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                onEdit(trip);
              }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs text-[#666] hover:text-[#0F0F14] hover:bg-[#F5F5F5] transition-colors"
            >
              <Edit2 size={11} />
              Edit
            </button>
          )}
          {canDelete ? (
            <button
              onClick={(e) => {
                e.preventDefault();
                setDeleteConfirmOpen(true);
              }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs text-[#CCC] hover:text-red-500 hover:bg-red-50 transition-colors"
            >
              <Trash2 size={11} />
              Delete
            </button>
          ) : canShowDeleteHint ? (
            <span className="text-[10px] text-[#CCC] italic">Only the creator can delete</span>
          ) : null}
        </div>
      </div>

      <Modal
        open={isDeleteConfirmOpen}
        onClose={() => setDeleteConfirmOpen(false)}
        title="Delete this trip?"
        description="This permanently removes the trip. Its expenses will not be deleted."
        size="sm"
      >
        <ModalFooter>
          <button
            type="button"
            onClick={() => setDeleteConfirmOpen(false)}
            className="px-3 py-2 rounded-lg text-sm font-semibold text-[#555] hover:bg-[#F5F5F5] transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              setDeleteConfirmOpen(false);
              onDelete(trip.id);
            }}
            className="px-3 py-2 rounded-lg text-sm font-semibold text-white bg-red-600 hover:bg-red-700 transition-colors"
          >
            Delete trip
          </button>
        </ModalFooter>
      </Modal>
    </motion.div>
  );
}
