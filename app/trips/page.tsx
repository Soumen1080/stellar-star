"use client";

import React, { useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { Plus, ArrowLeft, Map, Inbox, Archive } from "lucide-react";
import { useTripSearch } from "@/hooks/useTrip";
import { useExpense } from "@/hooks/useExpense";
import { useContacts } from "@/hooks/useContacts";
import { useWallet } from "@/hooks/useWallet";
import { useAuth } from "@/context/AuthContext";
import { ConnectWalletButton } from "@/components/wallet/ConnectWalletButton";
import { AuthGuard } from "@/components/auth/AuthGuard";
import { useDemoMode } from "@/components/auth/DevelopmentDemo";
import { OrphanedDemoTripAttachments } from "@/components/auth/DemoTrips";
import { Modal } from "@/components/ui/Modal";
import { Spinner } from "@/components/ui/Spinner";
import { TripCard } from "@/components/trips/TripCard";
import { TripForm } from "@/components/trips/TripForm";
import { TripCopyFlow } from "@/components/trips/TripCopyFlow";
import { TripSearch } from "@/components/trips/TripSearch";
import { useToast } from "@/components/ui/Toast";
import type { TripFormData, Trip } from "@/types/trip";
import { Money } from "@/lib/money";
import { settlementAssetOf } from "@/lib/settlement/expenseAsset";
import { downloadArchive } from "@/lib/export/download";

// ─── Empty state ──────────────────────────────────────────────────────────────

function EmptyState({ onNew, onCopy }: { onNew: () => void; onCopy: () => void }) {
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

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function TripsPage() {
  const [searchQuery, setSearchQuery] = useState("");
  const demo = useDemoMode();
  const { trips, allTrips, totalTrips, addTrip, updateTrip, deleteTrip, isLoading, isOffline } =
    useTripSearch(searchQuery);
  const { expenses } = useExpense();
  const { publicKey } = useWallet();
  const { contacts } = useContacts(!demo);
  const { user } = useAuth();
  const { success: toastSuccess, error: toastError } = useToast();
  const [showForm, setShowForm] = useState(false);
  const [editingTrip, setEditingTrip] = useState<Trip | null>(null);
  const [showCopy, setShowCopy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [archiving, setArchiving] = useState(false);

  // Server-side, RLS-scoped, rate-limited and audited (see /api/exports/archive).
  const handleArchiveAll = async () => {
    setArchiving(true);
    try {
      await downloadArchive();
      toastSuccess("Archive downloaded", "All your trips, with exact amounts and provenance.");
    } catch (err: any) {
      toastError("Could not export archive", err?.message || "Please try again.");
    } finally {
      setArchiving(false);
    }
  };
 
  const handleDeleteTrip = async (id: string) => {
    try {
      await deleteTrip(id);
      toastSuccess("Trip deleted", "The trip has been successfully deleted.");
    } catch (err: any) {
      console.error("Failed to delete trip:", err);
      const message = String(err?.message ?? "");
      const isPermissionDenied =
        err?.code === "42501" ||
        message.toLowerCase().includes("permission") ||
        message.toLowerCase().includes("policy") ||
        message.toLowerCase().includes("row-level security");
      toastError(
        "Failed to delete trip",
        isPermissionDenied
          ? "Only the trip creator can delete this trip."
          : message || "Could not delete this trip. Please try again."
      );
    }
  };

  const handleCreate = async (data: TripFormData) => {
    const normalizedCreator = publicKey?.trim().toUpperCase() || undefined;
    const trip: Trip = {
      id: crypto.randomUUID(),
      name: data.name,
      description: data.description || undefined,
      members: data.members,
      expenseIds: [],
      createdAt: new Date().toISOString(),
      settled: false,
      ...(normalizedCreator ? { createdByWallet: normalizedCreator } : {}),
      startsOn: data.startsOn || undefined,
      endsOn: data.endsOn || undefined,
      recurringRules: data.recurringRules ?? [],
      permissions: data.permissions,
    };
    setCreating(true);
    try {
      await addTrip(trip);
      toastSuccess("Trip created!", `"${trip.name}" is ready.`);
      setShowForm(false);
    } catch (err: any) {
      const msg: string = err?.message || "";
      if (msg.includes("fetch") || msg.includes("network") || msg.includes("Network")) {
        toastError("No connection", "Cannot reach server. Check your connection (WARP on?).");
      } else if (msg.includes("policy") || msg.includes("permission")) {
        toastError("Save failed", "Database permission error. Please try again.");
      } else {
        toastError("Save failed", msg || "Could not save trip. Please try again.");
      }
    } finally {
      setCreating(false);
    }
  };

  const handleUpdate = async (data: TripFormData) => {
    if (!editingTrip || !updateTrip) return;
    setUpdating(true);
    try {
      await updateTrip(editingTrip.id, {
        name: data.name,
        description: data.description || undefined,
        members: data.members,
        startsOn: data.startsOn,
        endsOn: data.endsOn,
        recurringRules: data.recurringRules,
        permissions: data.permissions,
      });
      toastSuccess("Trip updated!", `"${data.name}" has been updated.`);
      setEditingTrip(null);
    } catch (err: any) {
      toastError("Update failed", err?.message || "Could not update trip. Please try again.");
    } finally {
      setUpdating(false);
    }
  };

  return (
    <AuthGuard>
      <div className="min-h-screen bg-[#F6F6F6]">
        {/* Nav */}
        <nav className="sticky top-0 z-40 flex items-center justify-between gap-2 px-4 sm:px-6 py-3 border-b border-[#E5E5E5] bg-white/90 backdrop-blur-xl">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <Link
              href="/dashboard"
              className="flex items-center gap-1.5 text-sm text-[#888] hover:text-[#0F0F14] transition-colors shrink-0"
            >
              <ArrowLeft size={14} />
              <span className="hidden sm:inline">Dashboard</span>
            </Link>
            <span className="text-[#E5E5E5] hidden sm:inline">/</span>
            <span className="text-sm font-bold text-[#0F0F14] truncate">Trips</span>
          </div>
          <ConnectWalletButton className="shrink-0" />
        </nav>

        <main className="max-w-2xl mx-auto px-4 sm:px-6 py-8">
          {/* Header */}
          <div className="flex items-center justify-between gap-3 mb-6">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <Map size={16} className="text-[#2DD4BF]" />
                <h1 className="text-xl font-black text-[#0F0F14]">Trips</h1>
              </div>
              <p className="text-sm text-[#888]">
                {totalTrips === 0
                  ? "Group your expenses by trip"
                  : `${totalTrips} trip${totalTrips !== 1 ? "s" : ""}`}
              </p>
            </div>

            {totalTrips > 0 && (
              <button
                onClick={handleArchiveAll}
                disabled={archiving}
                title="Download a portable archive of all your trips"
                className="inline-flex items-center gap-2 px-3 py-2.5 rounded-xl border border-[#E5E5E5] bg-white text-[#555] text-sm font-bold hover:bg-[#F0F0F0] transition-all shrink-0 disabled:opacity-50"
              >
                <Archive size={14} />
                <span className="hidden sm:inline">{archiving ? "Preparing…" : "Archive"}</span>
              </button>
            )}
            {totalTrips > 0 && (
              <button
                onClick={() => setShowForm(true)}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#0F0F14] text-[#2DD4BF] text-sm font-bold hover:bg-[#1A1A22] transition-all shrink-0"
              >
                <Plus size={14} />
                New
              </button>
            )}
          </div>

          {/* List or empty */}
          {isOffline && (
            <div className="mb-6 p-3 bg-yellow-50 border border-yellow-200 rounded-xl text-sm text-yellow-800">
              You are currently viewing offline data. Some features may be unavailable.
            </div>
          )}

          {demo && <OrphanedDemoTripAttachments expenses={expenses} />}

          {totalTrips > 0 && (
            <TripSearch value={searchQuery} onSearchChange={setSearchQuery} />
          )}

          {isLoading ? (
            <div className="flex justify-center py-12">
              <Spinner size={32} className="text-[#2DD4BF]" />
            </div>
          ) : totalTrips === 0 ? (
            <EmptyState onNew={() => setShowForm(true)} onCopy={() => setShowCopy(true)} />
          ) : trips.length === 0 ? (
            <p className="rounded-xl border border-[#E5E5E5] bg-white px-4 py-8 text-center text-sm text-[#888]">
              No trips match your search.
            </p>
          ) : (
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
                      onDelete={handleDeleteTrip}
                      onEdit={updateTrip ? (selected) => setEditingTrip(selected) : undefined}
                      index={i}
                      connectedWalletAddress={publicKey}
                    />
                  );
                })}
              </AnimatePresence>
            </div>
          )}
        </main>
      </div>

      {/* New Trip modal */}
      <Modal
        open={showForm}
        onClose={() => setShowForm(false)}
        title="New Trip"
        description="Group expenses and settle up as a team."
        size="lg"
      >
        {showForm && (
          <TripForm
            currentUserPublicKey={publicKey}
            currentUserName={user?.displayName}
            contacts={contacts}
            submitting={creating}
            onSubmit={handleCreate}
            onCancel={() => setShowForm(false)}
          />
        )}
      </Modal>

      {/* Edit Trip modal */}
      <Modal
        open={Boolean(editingTrip)}
        onClose={() => setEditingTrip(null)}
        title="Edit Trip"
        description="Update trip details, members, dates, or preferences."
        size="lg"
      >
        {editingTrip && (
          <TripForm
            key={editingTrip.id}
            initialData={{
              name: editingTrip.name,
              description: editingTrip.description ?? "",
              members: editingTrip.members,
              startsOn: editingTrip.startsOn,
              endsOn: editingTrip.endsOn,
              recurringRules: editingTrip.recurringRules,
              permissions: editingTrip.permissions,
            }}
            currentUserPublicKey={publicKey}
            currentUserName={user?.displayName}
            contacts={contacts}
            submitLabel="Save changes"
            submitting={updating}
            onSubmit={handleUpdate}
            onCancel={() => setEditingTrip(null)}
          />
        )}
      </Modal>

      {/* Start from a template or a past trip */}
      <Modal
        open={showCopy}
        onClose={() => setShowCopy(false)}
        title="Start from a template or past trip"
        description="Members, recurring expenses and permissions carry over. Balances and payments never do."
        size="lg"
      >
        <TripCopyFlow
          trips={allTrips}
          currentUserPublicKey={publicKey}
          currentUserName={user?.displayName}
          onCreated={() => setShowCopy(false)}
          onCancel={() => setShowCopy(false)}
        />
      </Modal>
    </AuthGuard>
  );
}
