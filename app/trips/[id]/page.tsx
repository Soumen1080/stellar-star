"use client";

import { useState, useEffect } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useParams } from "next/navigation";
import type { Metadata } from "next";
import { AuthGuard } from "@/components/auth/AuthGuard";
import { useDemoMode } from "@/components/auth/DevelopmentDemo";
import { useDemoTrips } from "@/components/auth/DemoTrips";
import { ExpenseForm } from "@/components/expenses/ExpenseForm";
import { Modal, ModalFooter } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { TripForm } from "@/components/trips/TripForm";
import { SettlementSummary } from "@/components/trips/SettlementSummary"; import { TripDetailHeader } from "@/components/trips/TripDetailHeader";
import { TripDetailNav } from "@/components/trips/TripDetailNav"; import { TripExpensesPanel } from "@/components/trips/TripExpensesPanel";
import { TripNotFound } from "@/components/trips/TripNotFound"; import { TripPaymentProgressBanner } from "@/components/trips/TripPaymentProgressBanner";
import { TripRecurringRules } from "@/components/trips/TripRecurringRules"; import { TripWalletChangeBanner } from "@/components/trips/TripWalletChangeBanner";
import { TripTabs, type TripTab } from "@/components/trips/TripTabs"; import { RecurringPanel } from "@/components/recurring/RecurringPanel";
import { TravelWorkspacePanel } from "@/components/trips/workspace/TravelWorkspacePanel"; import { InviteMemberModal } from "@/components/trips/InviteMemberModal";
import { SaveTripTemplateForm } from "@/components/trips/SaveTripTemplateForm"; import { DuplicateTripFlow } from "@/components/trips/TripCopyFlow";
import { TripExportMenu } from "@/components/export/TripExportMenu"; import { ReminderSchedulePanel } from "@/components/reminders/ReminderSchedulePanel";
import { GuidedOnboardingBanner } from "@/components/onboarding/GuidedOnboardingBanner";
import type { OnboardingMode } from "@/components/onboarding/GuidedOnboardingModal";
import { HouseholdCoordinationPanel } from "@/components/household/HouseholdCoordinationPanel"; import { useAuth } from "@/context/AuthContext";
import { useContractEvents } from "@/hooks/useContractEvents"; import { useExpense } from "@/hooks/useExpense";
import { useTrip } from "@/hooks/useTrip"; import { useTripAutoSettlement } from "@/hooks/useTripAutoSettlement";
import { useWallet } from "@/hooks/useWallet";
import { Spinner } from "@/components/ui/Spinner";
import { sanitizeMetadata, sanitizeText, sanitizeWalletLabel } from "@/lib/utils";
import { memberHasPermission, memberRole } from "@/lib/trip/roles";
import type { RecurringExpenseRule, TripFormData } from "@/types/trip";

/**
 * Builds safe page metadata and enforces a content security policy for trip details,
 * ensuring trip names, wallet labels, and IDs are sanitized to prevent stored or reflected XSS.
 */
export function generateTripMetadata({ tripName, walletAddress, tripId }: { tripName?: string; walletAddress?: string; tripId?: string }): Metadata {
  const safeId = sanitizeMetadata(tripId ?? "", 50);
  const safeName = tripName ? sanitizeMetadata(tripName, 100) : "";
  const safeWallet = walletAddress ? sanitizeWalletLabel(walletAddress, 60) : "";
  let title = "Trip Details | Stellar Star";
  if (safeName && safeWallet) title = `${safeName} (by ${safeWallet}) | Stellar Star`;
  else if (safeName) title = `${safeName} | Stellar Star`;
  else if (safeId) title = `Trip ${safeId} | Stellar Star`;
  const description = safeName ? `View and settle expenses for ${safeName} on Stellar Star.` : safeId ? `View details and expenses for trip ${safeId} on Stellar Star.` : "Group expense splitting on the Stellar blockchain.";
  return {
    title,
    description,
    openGraph: { title, description },
    other: {
      "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-eval' 'unsafe-inline'; style-src 'self' 'unsafe-inline';",
    },
  };
}

export default function TripDetailPage() {
  const params = useParams<{ id: string }>();
  const safeId = sanitizeText(params?.id ?? "");
  const demo = useDemoMode();
  const demoTrips = useDemoTrips();
  const { trips = [], getTrip, settleTrip, addExpenseToTrip, updateTrip, deleteTrip, isLoading, refresh } = useTrip();
  const { expenses, deleteExpense } = useExpense();
  const { publicKey } = useWallet();
  const { user } = useAuth();
  const [activeTab, setActiveTab] = useState<TripTab>("expenses");
  const [showExpenseForm, setShowExpenseForm] = useState(false);
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [showSaveTemplate, setShowSaveTemplate] = useState(false);
  const [showDuplicate, setShowDuplicate] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  // The recurring rule the expense form is pre-filled from, if any.
  const [ruleForExpense, setRuleForExpense] = useState<RecurringExpenseRule | null>(null);
  const { success: toastSuccess, error: toastError } = useToast();

  const trip = getTrip(safeId);

  // Safely update document title in client runtime using sanitized metadata
  useEffect(() => {
    if (trip?.name) {
      document.title = `${sanitizeMetadata(trip.name)} | Stellar Star`;
    } else if (safeId) {
      document.title = `Trip ${sanitizeMetadata(safeId)} | Stellar Star`;
    }
  }, [trip?.name, safeId]);

  // The expense itself saved successfully; only the link to this trip failed.
  // Say so plainly rather than letting the promise reject unhandled.
  const linkExpenseToTrip = (tripId: string, expenseId: string) => {
    const expenseTitle = expenses.find((e) => e.id === expenseId)?.title;
    if (demo && demoTrips) {
      demoTrips.queuePendingTripLink(tripId, expenseId, expenseTitle);
    }
    void addExpenseToTrip(tripId, expenseId).catch((err: any) => {
      toastError(
        "Expense saved, but not added to this trip",
        sanitizeText(err?.message || "Reload the page and add it to the trip again.")
      );
    });
  };
  const tripExpenses = trip
    ? expenses.filter((expense) => trip.expenseIds.includes(expense.id) && !expense.voided)
    : [];
  const pendingAttachments =
    demo && demoTrips && trip
      ? demoTrips.pendingTripLinks.filter(
          (link) => link.tripId === trip.id && !trip.expenseIds.includes(link.expenseId),
        )
      : [];
  const myShares = tripExpenses.flatMap((expense) =>
    expense.shares.filter((share) => share.walletAddress === publicKey)
  );
  const isTripSettled = trip?.settled ?? false;
  const { events: onChainEvents } = useContractEvents(demo ? undefined : trip?.id, tripExpenses, {
    isActive: !demo && (trip ? !isTripSettled : false),
    isSettled: isTripSettled,
  });

  useTripAutoSettlement(trip, expenses, settleTrip);

  if (isLoading) {
    return (
      <div className="min-h-screen bg-[#F6F6F6] flex items-center justify-center">
        <Spinner size={32} className="text-[#2DD4BF]" />
      </div>
    );
  }

  if (!trip) {
    return <TripNotFound tripId={safeId} />;
  }

  const callerMember = trip.members.find(
    (member) => member.walletAddress?.trim().toUpperCase() === publicKey?.trim().toUpperCase(),
  );
  const callerRole = callerMember ? memberRole(callerMember, trip) : null;
  const isOwner = demo || callerRole === "owner";
  const canAddExpenses = isOwner || Boolean(
    callerMember &&
    memberHasPermission(callerMember, "expenses.manage", trip) &&
    trip.permissions?.membersCanAddExpenses !== false,
  );
  const canInvite = !demo && Boolean(
    callerMember &&
    memberHasPermission(callerMember, "members.manage", trip) &&
    (callerRole === "owner" || callerRole === "organizer" || trip.permissions?.membersCanInvite !== false),
  );
  const canExport = isOwner || Boolean(
    callerMember && memberHasPermission(callerMember, "exports.view", trip),
  );
  const canManageReminders = !demo && Boolean(
    callerMember && memberHasPermission(callerMember, "reminders.manage", trip),
  );

  const handleUpdateTrip = async (data: TripFormData) => {
    if (!updateTrip) return;
    setSavingEdit(true);
    try {
      await updateTrip(trip.id, {
        name: data.name,
        description: data.description || undefined,
        members: data.members,
        startsOn: data.startsOn || undefined,
        endsOn: data.endsOn || undefined,
        recurringRules: data.recurringRules,
        permissions: data.permissions,
      });
      toastSuccess("Trip updated!", `"${sanitizeText(data.name)}" has been updated.`);
      setShowEditModal(false);
    } catch (err: any) {
      toastError("Update failed", sanitizeText(err?.message || "Could not update trip. Please try again."));
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteExpense = async (expenseId: string) => {
    if (!deleteExpense) return;
    try {
      await deleteExpense(expenseId);
      toastSuccess("Expense deleted");
    } catch (err: any) {
      toastError("Failed to delete expense", sanitizeText(err?.message || "Could not delete this expense."));
    }
  };
  const handleDeleteTrip = async () => {
    if (!deleteTrip) return;
    try {
      await deleteTrip(trip.id);
      setShowDeleteModal(false);
      toastSuccess("Trip deleted", "The trip has been deleted.");
    } catch (err: any) {
      toastError("Failed to delete trip", sanitizeText(err?.message || "Could not delete this trip."));
    }
  };
  const openExpenseForm = (rule: RecurringExpenseRule | null) => {
    setRuleForExpense(rule);
    setShowExpenseForm(true);
  };

  const onboardingMode: OnboardingMode = isOwner
    ? "create"
    : callerMember
    ? "join"
    : "view";

  return (
    <AuthGuard>
      <div className="min-h-screen bg-[#F6F6F6]">
        <TripDetailNav tripName={sanitizeText(trip.name)} />

        <main className="max-w-2xl mx-auto px-4 sm:px-6 py-8">
          <GuidedOnboardingBanner mode={onboardingMode} tripId={trip.id} />
          <TripDetailHeader
            trip={trip}
            expenses={tripExpenses}
            currentWallet={publicKey}
            onRoleChanged={refresh}
            onOpenInvite={canInvite ? () => setShowInviteModal(true) : undefined}
            onEdit={isOwner && updateTrip ? () => setShowEditModal(true) : undefined}
            onDelete={isOwner && deleteTrip ? () => setShowDeleteModal(true) : undefined}
            onSaveTemplate={demo ? undefined : () => setShowSaveTemplate(true)}
            onDuplicate={() => setShowDuplicate(true)}
          />
          <TripRecurringRules
            rules={trip.recurringRules ?? []}
            members={trip.members}
            onAddFromRule={canAddExpenses ? openExpenseForm : undefined}
          />
          {!demo && !trip.settled && <TripWalletChangeBanner tripId={trip.id} />}
          {publicKey && <TripPaymentProgressBanner shares={myShares} />}
          {canExport && <TripExportMenu trip={trip} expenses={tripExpenses} />}
          {!demo && publicKey && canManageReminders && <ReminderSchedulePanel tripId={trip.id} />}
          {pendingAttachments.length > 0 && (
            <div
              role="status"
              className="mb-5 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950"
            >
              <p className="font-bold">Pending trip attachment</p>
              <ul className="mt-2 space-y-2">
                {pendingAttachments.map((link) => {
                  const savedExpense = expenses.find((e) => e.id === link.expenseId);
                  const label = savedExpense?.title ?? link.expenseTitle ?? "Saved expense";
                  return (
                    <li
                      key={`${link.tripId}:${link.expenseId}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-white px-3 py-2 text-xs"
                    >
                      <span>
                        “{sanitizeText(label)}” was saved, but not yet linked to this trip.
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => linkExpenseToTrip(trip.id, link.expenseId)}
                          className="rounded-lg bg-[#0F0F14] px-3 py-1 font-bold text-[#2DD4BF]"
                        >
                          Retry attachment
                        </button>
                        <button
                          type="button"
                          onClick={() => demoTrips?.dismissPendingTripLink(trip.id, link.expenseId)}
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
          )}
          <TripTabs activeTab={activeTab} onChange={setActiveTab} />

          <AnimatePresence mode="wait">
            {activeTab === "expenses" ? (
              <TripExpensesPanel
                expenses={tripExpenses}
                tripId={trip.id}
                members={trip.members}
                currentUserPublicKey={publicKey}
                onAddExpense={canAddExpenses ? () => openExpenseForm(null) : undefined}
                onDeleteExpense={deleteExpense ? handleDeleteExpense : undefined}
              />
            ) : activeTab === "workspace" ? (
              <motion.div key="workspace" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.15 }}>
                <TravelWorkspacePanel trip={trip} expenses={tripExpenses} currentUserPublicKey={publicKey} />
              </motion.div>
            ) : activeTab === "recurring" ? (
              <motion.div key="recurring" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.15 }}>
                <RecurringPanel
                  tripId={trip.id}
                  members={trip.members}
                  currentUserPublicKey={publicKey}
                  currentUserName={user?.displayName}
                  onExpenseCreated={(expenseId) => linkExpenseToTrip(trip.id, expenseId)}
                />
              </motion.div>
            ) : activeTab === "chores" ? (
              <motion.div
                key="chores"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.15 }}
              >
                <HouseholdCoordinationPanel
                  trip={trip}
                  expenses={tripExpenses}
                  currentWallet={publicKey}
                  isOwner={isOwner}
                  onToggleModule={async (enabled) => {
                    await updateTrip(trip.id, { householdCoordinationEnabled: enabled });
                  }}
                />
              </motion.div>
            ) : (
              <motion.div
                key="settle"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.15 }}
              >
                <SettlementSummary trip={trip} expenses={tripExpenses} onChainEvents={onChainEvents} />
              </motion.div>
            )}
          </AnimatePresence>
        </main>
      </div>

      <Modal
        open={showExpenseForm}
        onClose={() => setShowExpenseForm(false)}
        title="Add Expense"
        description={`Add an expense to "${sanitizeText(trip.name)}"`}
        size="lg"
      >
        <ExpenseForm
          key={ruleForExpense?.id ?? "blank"}
          currentUserPublicKey={publicKey}
          currentUserName={user?.displayName}
          defaultMembers={trip.members}
          initialValues={
            ruleForExpense
              ? {
                  title: ruleForExpense.title,
                  totalAmount: ruleForExpense.amount,
                  splitMode: ruleForExpense.splitMode,
                  paidByMemberId: ruleForExpense.paidByMemberId,
                }
              : undefined
          }
          onSuccess={(newExpenseId?: string) => {
            if (newExpenseId) linkExpenseToTrip(trip.id, newExpenseId);
            setShowExpenseForm(false);
          }}
          onCancel={() => setShowExpenseForm(false)}
        />
      </Modal>

      <InviteMemberModal
        trip={trip}
        isOpen={showInviteModal}
        onClose={() => setShowInviteModal(false)}
      />

      <Modal
        open={showSaveTemplate}
        onClose={() => setShowSaveTemplate(false)}
        title="Save as template"
        description="Reuse this group's members, recurring expenses and permissions."
        size="lg"
      >
        <SaveTripTemplateForm
          trip={trip}
          onSaved={() => setShowSaveTemplate(false)}
          onCancel={() => setShowSaveTemplate(false)}
        />
      </Modal>

      <Modal
        open={showDuplicate}
        onClose={() => setShowDuplicate(false)}
        title="Duplicate trip"
        description="Review and edit everything before the new trip is created."
        size="lg"
      >
        <DuplicateTripFlow
          trips={trips}
          initialTripId={trip.id}
          currentUserPublicKey={publicKey}
          currentUserName={user?.displayName}
          onDone={() => setShowDuplicate(false)}
          onCancel={() => setShowDuplicate(false)}
        />
      </Modal>
      <Modal
        open={showEditModal}
        onClose={() => setShowEditModal(false)}
        title="Edit Trip"
        description="Update trip details, members, dates, or preferences."
        size="lg"
      >
        <TripForm
          key={`edit-${trip.id}`}
          initialData={{
            name: trip.name,
            description: trip.description ?? "",
            members: trip.members,
            startsOn: trip.startsOn,
            endsOn: trip.endsOn,
            recurringRules: trip.recurringRules,
            permissions: trip.permissions,
          }}
          currentUserPublicKey={publicKey}
          currentUserName={user?.displayName}
          submitLabel="Save changes"
          submitting={savingEdit}
          onSubmit={handleUpdateTrip}
          onCancel={() => setShowEditModal(false)}
        />
      </Modal>

      <Modal
        open={showDeleteModal}
        onClose={() => setShowDeleteModal(false)}
        title="Delete this trip?"
        description="This permanently removes the trip. Its expenses will not be deleted."
        size="sm"
      >
        <ModalFooter>
          <button
            type="button"
            onClick={() => setShowDeleteModal(false)}
            className="px-3 py-2 rounded-lg text-sm font-semibold text-[#555] hover:bg-[#F5F5F5] transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleDeleteTrip}
            className="px-3 py-2 rounded-lg text-sm font-semibold text-white bg-red-600 hover:bg-red-700 transition-colors"
          >
            Delete trip
          </button>
        </ModalFooter>
      </Modal>
    </AuthGuard>
  );
}
