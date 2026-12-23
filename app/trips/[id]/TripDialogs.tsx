import { useState } from "react";
import { ExpenseForm } from "@/components/expenses/ExpenseForm";
import { Modal, ModalFooter } from "@/components/ui/Modal";
import { TripForm } from "@/components/trips/TripForm";
import { InviteMemberModal } from "@/components/trips/InviteMemberModal";
import { SaveTripTemplateForm } from "@/components/trips/SaveTripTemplateForm";
import { DuplicateTripFlow } from "@/components/trips/TripCopyFlow";
import { useTrip } from "@/hooks/useTrip";
import { useToast } from "@/components/ui/Toast";
import { useAuth } from "@/context/AuthContext";
import { useWallet } from "@/hooks/useWallet";
import { sanitizeText } from "@/lib/utils";
import type { RecurringExpenseRule, Trip, TripFormData } from "@/types/trip";

export type TripDialog = "expense" | "invite" | "template" | "duplicate" | "edit" | "delete";

type Props = {
  active: TripDialog | null;
  onClose: () => void;
  trip: Trip;
  ruleForExpense: RecurringExpenseRule | null;
  linkExpenseToTrip: (tripId: string, expenseId: string) => void;
};

export function TripDialogs({ active, onClose, trip, ruleForExpense, linkExpenseToTrip }: Props) {
  const { trips = [], updateTrip, deleteTrip } = useTrip();
  const { user } = useAuth();
  const { publicKey } = useWallet();
  const { success: toastSuccess, error: toastError } = useToast();
  const [savingEdit, setSavingEdit] = useState(false);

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
      onClose();
    } catch (err: any) {
      toastError("Update failed", sanitizeText(err?.message || "Could not update trip. Please try again."));
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteTrip = async () => {
    if (!deleteTrip) return;
    try {
      await deleteTrip(trip.id);
      onClose();
      toastSuccess("Trip deleted", "The trip has been deleted.");
    } catch (err: any) {
      toastError("Failed to delete trip", sanitizeText(err?.message || "Could not delete this trip."));
    }
  };

  return (
    <>
      <Modal
        open={active === "expense"}
        onClose={onClose}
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
            onClose();
          }}
          onCancel={onClose}
        />
      </Modal>

      <InviteMemberModal
        trip={trip}
        isOpen={active === "invite"}
        onClose={onClose}
      />

      <Modal
        open={active === "template"}
        onClose={onClose}
        title="Save as template"
        description="Reuse this group's members, recurring expenses and permissions."
        size="lg"
      >
        <SaveTripTemplateForm
          trip={trip}
          onSaved={onClose}
          onCancel={onClose}
        />
      </Modal>

      <Modal
        open={active === "duplicate"}
        onClose={onClose}
        title="Duplicate trip"
        description="Review and edit everything before the new trip is created."
        size="lg"
      >
        <DuplicateTripFlow
          trips={trips}
          initialTripId={trip.id}
          currentUserPublicKey={publicKey}
          currentUserName={user?.displayName}
          onDone={onClose}
          onCancel={onClose}
        />
      </Modal>
      <Modal
        open={active === "edit"}
        onClose={onClose}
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
          onCancel={onClose}
        />
      </Modal>

      <Modal
        open={active === "delete"}
        onClose={onClose}
        title="Delete this trip?"
        description="This permanently removes the trip. Its expenses will not be deleted."
        size="sm"
      >
        <ModalFooter>
          <button
            type="button"
            onClick={onClose}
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
    </>
  );
}
