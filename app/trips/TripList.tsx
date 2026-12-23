import { AnimatePresence, motion } from "framer-motion";
import { Inbox, Plus } from "lucide-react";
import { TripCard } from "@/components/trips/TripCard";
import { Money } from "@/lib/money";
import { settlementAssetOf } from "@/lib/settlement/expenseAsset";
import type { Trip } from "@/types/trip";
import type { Expense } from "@/types/expense";

export function EmptyState({ onNew, onCopy }: { onNew: () => void; onCopy: () => void }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      className="flex flex-col items-center justify-center py-16 px-4 text-center"
    >
      <div className="w-16 h-16 rounded-2xl bg-[#F0F0F0] flex items-center justify-center mb-5">
        <Inbox size={24} className="text-[#CCC]" />
      </div>
      <h3 className="text-base font-bold text-[#0F0F14] mb-1">No trips yet</h3>
      <p className="text-sm text-[#AAA] mb-6 max-w-xs">
        Create a trip to group expenses, track who owes what, and settle up with
        one click.
      </p>
      <button
        onClick={onNew}
        className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#0F0F14] text-[#2DD4BF] text-sm font-bold hover:bg-[#1A1A22] transition-all"
      >
        <Plus size={15} />
        New Trip
      </button>
      <button
        onClick={onCopy}
        className="mt-3 text-xs font-semibold text-[#888] hover:text-[#0F0F14]"
      >
        or start from a saved template
      </button>
    </motion.div>
  );
}

type TripListProps = {
  trips: Trip[];
  expenses: Expense[];
  publicKey: string | null;
  onDelete: (id: string) => Promise<void>;
  onEdit: (trip: Trip) => void;
};

export function TripList({ trips, expenses, publicKey, onDelete, onEdit }: TripListProps) {
  return (
    <div className="space-y-3">
      <AnimatePresence mode="popLayout">
        {trips.map((trip, i) => {
          const tripExpenses = expenses.filter((e) =>
            trip.expenseIds.includes(e.id) && !e.voided
          );
          const totalsByAsset = tripExpenses.reduce(
            (acc, e) => {
              // Settlement asset, not the typed-in fiat currency.
              const asset = settlementAssetOf(e);
              const amount = Money.tryParse(e.totalAmount) ?? Money.zero();
              acc[asset] = (acc[asset] ?? Money.zero()).plus(amount);
              return acc;
            },
            {} as Record<string, Money>
          );
          return (
            <TripCard
              key={trip.id}
              trip={trip}
              expenseCount={tripExpenses.length}
              totalsByAsset={totalsByAsset}
              onDelete={onDelete}
              onEdit={onEdit}
              index={i}
              connectedWalletAddress={publicKey}
            />
          );
        })}
      </AnimatePresence>
    </div>
  );
}
