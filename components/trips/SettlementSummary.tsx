"use client";

import React, { useMemo, useState } from "react";
import { motion } from "framer-motion";
import { ArrowRight, Scale, CheckCircle2, Database, ArrowRightLeft } from "lucide-react";
import type { Expense } from "@/types/expense";
import type { Trip } from "@/types/trip";
import type { ContractPaymentEvent } from "@/types/contract";
import type { NetPayment, RawDebt } from "@/lib/settlement/netBalance";
import { computeNetPayments } from "@/lib/settlement/netBalance";
import { settlementAssetOf } from "@/lib/settlement/expenseAsset";
import { shareBalance } from "@/lib/settlement/installments";
import { buildPaymentTransaction, trimToMemoBytes } from "@/lib/stellar/buildTransaction";
import { submitSignedTransaction } from "@/lib/stellar/submitTransaction";
import { signXDR } from "@/lib/freighter";
import { useWallet } from "@/hooks/useWallet";
import { useDemoMode, DemoBoundaryNotice } from "@/components/auth/DevelopmentDemo";
import { useExpense } from "@/hooks/useExpense";
import { useToast } from "@/components/ui/Toast";
import { parseAssetKey, assetKey, isNative } from "@/lib/stellar/assets";
import { NETWORK_PASSPHRASE } from "@/lib/utils/constants";
import { PayButton } from "@/components/payment/PayButton";
import { TransactionHash } from "@/components/payment/TransactionHash";
import { PathPaymentConfirm } from "@/components/payment/PathPaymentConfirm";
import { PaymentRequestToggle } from "@/components/payment/PaymentRequestPanel";
import { cn } from "@/lib/utils";
import { useNetPayment } from "@/hooks/useNetPayment";
import { usePathPayment } from "@/hooks/usePathPayment";
import { buildPaymentEventKey } from "@/lib/stellar/events";
import { Money as MoneyDisplay } from "@/components/ui/Money";
import { WalletAddressBadge } from "@/components/ui/WalletAddressBadge";
import { Money } from "@/lib/money";
import { useSettlementProposal } from "@/hooks/useSettlementProposal";
import { disputeKey, proposalPaymentGate, type ProposalPaymentGate } from "@/lib/settlement/proposal";
import { SettlementProposalPanel } from "@/components/trips/SettlementProposalPanel";
import { AssetReadinessPanel } from "@/components/onboarding/AssetReadinessPanel";
import { FirstSettlementChecklist } from "@/components/onboarding/FirstSettlementChecklist";

interface SettlementSummaryProps {
  trip: Trip;
  expenses: Expense[];
  onChainEvents?: ContractPaymentEvent[];
}

type RowState =
  | { status: "idle" }
  | { status: "paying" }
  | { status: "done"; txHash: string };

function deriveRawDebts(expenses: Expense[], disputedShares: ReadonlySet<string> = new Set()): RawDebt[] {
  const debts: RawDebt[] = [];
  for (const expense of expenses) {
    if (expense.voided) continue;
    const payer = expense.members.find((m) => m.id === expense.paidByMemberId);
    if (!payer) continue;
    for (const share of expense.shares) {
      if (share.memberId === expense.paidByMemberId || disputedShares.has(disputeKey(expense.id, share.memberId))) continue;
      // A partly paid share (#325) still owes its remaining balance, and only
      // that: never the original amount, and never "settled" until it is zero.
      const balance = shareBalance(share);
      if (balance.fullySettled) continue;
      if (expense.correctionType === "reversal") {
        debts.push({
          expenseId:  expense.id,
          fromId:     payer.id,
          toId:       share.memberId,
          from:       payer.name,
          to:         share.name,
          amount:     balance.remaining,
          asset:      settlementAssetOf(expense),
          fromWallet: payer.walletAddress,
          toWallet:   share.walletAddress,
        });
      } else {
        debts.push({
          expenseId:  expense.id,
          fromId:     share.memberId,
          toId:       payer.id,
          from:       share.name,
          to:         payer.name,
          amount:     balance.remaining,
          asset:      settlementAssetOf(expense),
          fromWallet: share.walletAddress,
          toWallet:   payer.walletAddress,
        });
      }
    }
  }
  return debts;
}

// Converts an XLM amount (either a number or a string representation) into Stroops (the smallest subunit of XLM).
export function xlmToStroops(amount: string | number | Money): string {
  return Money.parse(amount).toStroops().toString();
}

// Builds a lookup key for a debt row in the UI to match against on-chain payment keys using the exact trip, expense, debtor wallet, amount in stroops, and canonical asset.
function buildDebtKey(tripId: string, debt: RawDebt) {
  if (!debt.fromWallet) return null;
  const amountStroops = xlmToStroops(debt.amount);
  return buildPaymentEventKey({
    tripId,
    expenseId: debt.expenseId,
    member: debt.fromWallet,
    amountStroops,
    asset: debt.asset,
  });
}

function NetPaymentRow({
  payment,
  index,
  tripName,
  tripId,
  expenses,
  isOnChain,
  gate,
}: {
  payment: NetPayment;
  index: number;
  tripName: string;
  tripId: string;
  expenses: Expense[];
  isOnChain: boolean;
  /** How the trip's settlement proposal governs this payment (#328). */
  gate: ProposalPaymentGate;
}) {
  const demo = useDemoMode();
  const { publicKey } = useWallet();
  const {
    paymentState,
    payNetSettlement,
    payNetPathSettlement,
    retryOnChainRecord,
    loadPendingForPayer,
    hasPendingRetry,
    txHash,
    onChain,
    isIdle,
    isLoading,
    isSuccess,
  } = useNetPayment({ tripId });

  const [showPathConfirm, setShowPathConfirm] = useState(false);
  const [assetReady, setAssetReady] = useState<{ key: string; ready: boolean } | null>(null);
  const destinationAssetRef = useMemo(() => parseAssetKey(payment.asset), [payment.asset]);

  const {
    path,
    referenceRate,
    loading: pathLoading,
    failure: pathFailure,
    slippageBps,
    setSlippageBps,
    refreshQuote,
    clear: clearPathQuote,
  } = usePathPayment({
    sourceAccount: publicKey,
    destinationAccount: payment.toWallet || null,
    destinationAsset: destinationAssetRef,
    destinationAmount: payment.amount,
  });

  React.useEffect(() => {
    if (payment.toWallet) {
      loadPendingForPayer(payment.toWallet);
    }
  }, [loadPendingForPayer, payment.toWallet]);

  const readinessKey = `${publicKey ?? ""}:${payment.fromWallet ?? ""}:${payment.toWallet ?? ""}:${payment.asset}:${payment.amount}`;
  const handleAssetReady = React.useCallback((ready: boolean) => {
    setAssetReady({ key: readinessKey, ready });
  }, [readinessKey]);

  const canPay =
    !demo &&
    publicKey &&
    payment.toWallet &&
    isIdle &&
    assetReady?.key === readinessKey && assetReady.ready &&
    publicKey === payment.fromWallet &&
    gate.mode !== "blocked";
  // Paying from an approved proposal carries its snapshot reference in the memo.
  const memoText = gate.mode === "proposal" ? gate.memo : undefined;

  const handlePay = async () => {
    if (!payment.toWallet || gate.mode === "blocked") return;
    await payNetSettlement({
      debts: payment.settledDebts,
      totalAmount: payment.amount,
      asset: payment.asset,
      payerWalletAddress: payment.toWallet,
      tripName,
      memoText,
    });
  };

  const handleOpenPathPayment = () => {
    setShowPathConfirm(true);
    refreshQuote();
  };

  const handleConfirmPathPayment = async () => {
    if (!path || !payment.toWallet || gate.mode === "blocked") return;
    setShowPathConfirm(false);
    await payNetPathSettlement({
      debts: payment.settledDebts,
      tripName,
      payerWalletAddress: payment.toWallet,
      path,
      memoText,
    });
  };

  const done    = isSuccess || onChain;
  const settled = done || isOnChain;

  return (
    <motion.div
      initial={{ opacity: 0, x: -8 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ delay: index * 0.06 }}
      className={cn(
        "flex flex-col gap-2 p-3.5 rounded-xl border transition-all",
        settled ? "bg-[#F0FFDB] border-[#2DD4BF]/40" : "bg-white border-[#E5E5E5]",
      )}
    >
      {!settled && !!publicKey && publicKey === payment.fromWallet && (
        <AssetReadinessPanel publicKey={publicKey} assetKey={payment.asset} requiredAmount={payment.amount} recipientAddress={payment.toWallet ?? ""} onReadyChange={handleAssetReady} />
      )}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 sm:gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 min-w-0 text-sm font-semibold text-[#0F0F14]">
            <span className="truncate">{payment.from}</span>
            <ArrowRight size={13} className="text-[#2DD4BF] shrink-0" />
            <span className="truncate">{payment.to}</span>
          </div>
          {(payment.fromWallet || payment.toWallet) && (
            <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1">
              {payment.fromWallet && (
                <WalletAddressBadge address={payment.fromWallet} />
              )}
              {payment.fromWallet && payment.toWallet && (
                <ArrowRight size={10} className="shrink-0 text-[#AAA]" />
              )}
              {payment.toWallet && (
                <WalletAddressBadge address={payment.toWallet} />
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between sm:justify-end gap-2">
          <span className="text-sm font-bold">
            <MoneyDisplay amount={payment.amount} asset={payment.asset} />
          </span>

          {hasPendingRetry && paymentState.status === "partial_success" ? (
            <div className="flex flex-col gap-1 items-end">
              <span className="text-[10px] text-orange-600 font-medium">
                {payment.asset} sent. Pool record failed.
              </span>
              <button
                onClick={retryOnChainRecord}
                disabled={isLoading}
                className="bg-orange-100 hover:bg-orange-200 text-orange-800 text-[10px] px-2 py-1 rounded-md font-bold transition-colors disabled:opacity-50"
              >
                {isLoading ? "Retrying..." : "Retry contract record"}
              </button>
            </div>
          ) : settled ? (
            <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 bg-[#2DD4BF]/30 text-[#134E4A] rounded-full">
              {isOnChain && !done ? (
                <><Database size={9} /> On-chain</>
              ) : (
                <><CheckCircle2 size={9} /> Paid</>
              )}
            </span>
          ) : (
            <div className="flex items-center gap-1.5">
              <PayButton
                amount={payment.amount}
                asset={payment.asset}
                recipientName={payment.to}
                onClick={handlePay}
                isLoading={isLoading}
                disabled={!canPay}
                size="sm"
              />
              <button
                type="button"
                onClick={handleOpenPathPayment}
                disabled={!canPay || isLoading}
                title="Convert & pay using an asset you already hold (Stellar DEX path payment)"
                className="inline-flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-xl border border-[#E5E5E5] text-[#555] hover:border-[#2DD4BF] hover:text-[#0F0F14] disabled:opacity-40 disabled:cursor-not-allowed transition-all font-semibold"
              >
                <ArrowRightLeft size={11} className="text-[#2DD4BF]" />
                <span>Convert</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {(done || paymentState.status === "partial_success") && txHash && (
        <div className="pl-1">
          <TransactionHash hash={txHash} compact />
        </div>
      )}

      {gate.mode === "proposal" && (
        <p className="pl-1 text-[10px] font-semibold text-[#134E4A]">
          From proposal <code className="rounded bg-[#F0F0F0] px-1">{gate.reference}</code> · memo {gate.memo}
        </p>
      )}
      {gate.mode === "blocked" && !settled && (
        <p className="pl-1 text-[10px] text-[#888]">{gate.message}</p>
      )}
      {gate.mode === "direct" && gate.note && !settled && (
        <p className="pl-1 text-[10px] text-orange-600">{gate.note}</p>
      )}

      {isOnChain && !done && (
        <p className="text-[10px] text-[#5a9400] pl-1 flex items-center gap-1">
          <Database size={9} />
          Confirmed on Stellar - ledger proof recorded
        </p>
      )}

      {!settled && isIdle && publicKey && publicKey !== payment.fromWallet && (
        <p className="text-[10px] text-[#AAA] pl-1">
          Connect {payment.from}&apos;s wallet to pay
        </p>
      )}

      <PathPaymentConfirm
        open={showPathConfirm}
        onClose={() => {
          setShowPathConfirm(false);
          clearPathQuote();
        }}
        recipientName={payment.to}
        path={path}
        referenceRate={referenceRate}
        loading={pathLoading}
        failure={pathFailure}
        slippageBps={slippageBps}
        onSlippageChange={setSlippageBps}
        onRefreshQuote={refreshQuote}
        onConfirm={handleConfirmPathPayment}
      />
    </motion.div>
  );
}

export function SettlementSummary({ trip, expenses, onChainEvents = [] }: SettlementSummaryProps) {
  const proposalState = useSettlementProposal(trip, expenses);
  const rawDebts    = useMemo(() => deriveRawDebts(expenses, proposalState.disputedShares), [expenses, proposalState.disputedShares]);
  const netPayments = useMemo(() => computeNetPayments(rawDebts), [rawDebts]);

  const onChainPaymentKeys = useMemo(
    () => new Set(onChainEvents.map(buildPaymentEventKey)),
    [onChainEvents],
  );

  const isNetPaymentOnChain = (payment: NetPayment) =>
    payment.settledDebts.every((debt) => {
      const key = buildDebtKey(trip.id, debt);
      return key ? onChainPaymentKeys.has(key) : false;
    });

  if (!proposalState.disputesReady) {
    return <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
      Settlement is paused while dispute status is unavailable. Refresh the trip or reconnect to load the protected balance state.
    </div>;
  }

  if (netPayments.length === 0) {
    return (
      <div className="space-y-3">
        <SettlementProposalPanel state={proposalState} hasOutstanding={false} expenses={expenses} />
        <div className="flex flex-col items-center gap-2 py-8 text-center rounded-xl border border-dashed border-[#D0D0D0]">
          <Scale size={20} className="text-[#2DD4BF]" />
          <p className="text-sm font-semibold text-[#0F0F14]">{proposalState.disputes.some((d) => d.status === "open" || d.status === "upheld") ? "No undisputed amount is ready to settle" : "All settled up!"}</p>
          <p className="text-xs text-[#AAA]">{proposalState.disputes.some((d) => d.status === "open" || d.status === "upheld") ? "Open disputes are paused from fresh settlement proposals and payments." : "No outstanding balances in this trip."}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <DemoBoundaryNotice action="On-chain settlements and pool deposits" className="mb-2" />
      <SettlementProposalPanel state={proposalState} hasOutstanding={netPayments.length > 0} expenses={expenses} />

      <FirstSettlementChecklist
        assetKey={netPayments[0]?.asset ?? "native"}
        amount={netPayments[0]?.amount}
        recipientAddress={netPayments[0]?.toWallet}
      />

      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <Scale size={14} className="text-[#2DD4BF]" />
          <h3 className="text-sm font-bold text-[#0F0F14]">
            Settlement ({netPayments.length} payment{netPayments.length !== 1 ? "s" : ""})
          </h3>
        </div>
        {onChainEvents.length > 0 && (
          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-[#134E4A] bg-[#2DD4BF]/20 px-2 py-0.5 rounded-full">
            <Database size={9} />
            {onChainEvents.length} on-chain
          </span>
        )}
      </div>

      {netPayments.map((p, i) => (
        <NetPaymentRow
          key={`${p.from}-${p.to}-${i}`}
          payment={p}
          index={i}
          tripName={trip.name}
          tripId={trip.id}
          expenses={expenses}
          isOnChain={isNetPaymentOnChain(p)}
          gate={proposalPaymentGate(proposalState.proposal, proposalState.evaluation, {
            fromId: p.fromId ?? "",
            toId: p.toId ?? "",
            asset: p.asset,
            amount: p.amount,
          })}
        />
      ))}
    </div>
  );
}
