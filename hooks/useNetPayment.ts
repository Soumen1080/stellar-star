"use client";

import { useCallback, useState, useEffect } from "react";
import { buildPaymentTransaction, buildPathPaymentTransaction } from "@/lib/stellar/buildTransaction";
import { submitSignedTransaction } from "@/lib/stellar/submitTransaction";
import { isQuoteFresh, type PricedPath } from "@/lib/stellar/pathPayment";
import { formatAssetLabel } from "@/lib/stellar/assets";
import {
  recordNetSettlementOnChain,
  precheckPoolBalance,
  getPoolBalanceStroops,
  depositPoolBalance,
  stroopsToXlm,
} from "@/lib/stellar/contract";
import { fetchAttestationsForDebts } from "@/lib/settlement/settleOnChain";
import { signXDR } from "@/lib/freighter";
import { useWallet } from "@/hooks/useWallet";
import { useDemoMode } from "@/components/auth/DevelopmentDemo";
import { useLocale } from "@/context/LocaleContext";
import { formatMoney } from "@/lib/money/format";
import { useExpense } from "@/hooks/useExpense";
import { useToast } from "@/components/ui/Toast";
import {
  NETWORK_PASSPHRASE,
  STELLAR_EXPLORER,
  CONTRACT_ID,
  STELLAR_NETWORK,
  getNetworkConfigErrors,
} from "@/lib/utils/constants";
import { reportError } from "@/lib/observability/reportError";
import { createRequestId } from "@/lib/observability/requestId";
import { networkMismatchMessage } from "@/lib/stellar/networkMismatch";
import {
  savePendingNetSettlement,
  loadPendingNetSettlement,
  clearPendingNetSettlement,
  type PendingNetSettlementRecord,
} from "@/lib/utils/pendingOnChain";
import {
  acquireSettlementIntent,
  markIntentSubmitted,
  markIntentRecorded,
  markIntentFailed,
  type SettlementIntent,
} from "@/lib/settlement/intent";
import { reconcilePendingIntentsForWallet } from "@/lib/settlement/reconcile";
import { prepareSettlementAmount } from "@/lib/settlement/settle";

type OnChainStep = "simulating" | "signing" | "sending" | "confirming";

export type PaymentState =
  | { status: "idle" }
  | { status: "building" }
  | { status: "blocked"; message: string }
  | { status: "signing" }
  | { status: "submitting" }
  | { status: "recording"; step: OnChainStep }
  | { status: "success"; hash: string; ledger: number; onChain: boolean }
  | { status: "partial_success"; hash: string; ledger: number; onChain: boolean; message: string }
  | { status: "error"; message: string };

interface UseNetPaymentOpts {
  tripId: string;
}

/**
 * Re-exported from lib/settlement/simplify, the canonical definition.
 *
 * This module used to declare its own copy that typed `amount` as `number`,
 * which both contradicted the exact-arithmetic invariant (money must never pass
 * through a float) and made the canonical `RawDebt[]` from the settlement layer
 * unassignable to this hook's own parameters.
 */
import type { RawDebt } from "@/lib/settlement/simplify";
export type { RawDebt };

interface PayNetParams {
  debts: RawDebt[];
  totalAmount: string;
  asset: string;
  payerWalletAddress: string;
  tripName: string;
  /** Overrides the memo, e.g. a settlement proposal's `SSP:<ref>` (#328). */
  memoText?: string;
}

export interface PayNetPathParams {
  debts: RawDebt[];
  tripName: string;
  payerWalletAddress: string;
  path: PricedPath;
  /** Overrides the memo, e.g. a settlement proposal's `SSP:<ref>` (#328). */
  memoText?: string;
}

export function useNetPayment({ tripId }: UseNetPaymentOpts) {
  const demo = useDemoMode();
  const { publicKey, refreshBalance, network } = useWallet();
  const { markSharePaid } = useExpense();
  const { success: toastSuccess, error: toastError, info: toastInfo } = useToast();
  const { locale } = useLocale();

  const [paymentState, setPaymentState] = useState<PaymentState>({ status: "idle" });
  const [pendingNetSettlement, setPendingNetSettlementState] = useState<PendingNetSettlementRecord | null>(null);
  const [poolBalance, setPoolBalance] = useState<string | null>(null);
  const [depositLoading, setDepositLoading] = useState(false);

  const persistPending = useCallback(
    (record: PendingNetSettlementRecord) => {
      if (publicKey) savePendingNetSettlement(publicKey, record);
      setPendingNetSettlementState(record);
    },
    [publicKey],
  );

  const clearPersistedPending = useCallback(
    (payerPublicKey: string) => {
      if (publicKey) clearPendingNetSettlement(publicKey, tripId, payerPublicKey);
      setPendingNetSettlementState(null);
    },
    [publicKey, tripId],
  );

  const buildAndPersistPending = useCallback(
    (
      txHash: string,
      ledger: number,
      payerPublicKey: string,
      totalAmountXlm: string,
      debts: { expenseId: string; amountXlm: string }[],
      memoText: string,
    ) => {
      if (!publicKey) return;
      const record: PendingNetSettlementRecord = {
        memberPublicKey: publicKey,
        tripId,
        payerPublicKey,
        totalAmountXlm,
        memoText,
        txHash,
        ledger,
        debts,
      };
      persistPending(record);
    },
    [publicKey, tripId, persistPending],
  );

  const loadPendingForPayer = useCallback((payerPublicKey: string) => {
    if (!publicKey) return;
    const restored = loadPendingNetSettlement(publicKey, tripId, payerPublicKey);
    if (restored) {
      setPendingNetSettlementState(restored);
      setPaymentState({
        status: "partial_success",
        hash: restored.txHash,
        ledger: restored.ledger,
        onChain: false,
        message: "A previous on-chain recording attempt failed. Click Retry to complete it.",
      });
    }
  }, [publicKey, tripId]);

  useEffect(() => {
    if (demo || !publicKey) return;
    reconcilePendingIntentsForWallet(publicKey).catch(() => {});
  }, [demo, publicKey]);

  const loadPoolBalance = useCallback(async () => {
    if (demo || !publicKey) {
      setPoolBalance(null);
      return;
    }
    try {
      const balanceStroops = await getPoolBalanceStroops(publicKey, publicKey);
      setPoolBalance(stroopsToXlm(balanceStroops));
    } catch (err) {
      console.error("Failed to load pool balance:", err);
      setPoolBalance(null);
    }
  }, [demo, publicKey]);

  useEffect(() => {
    loadPoolBalance();
  }, [loadPoolBalance]);

  const depositPool = useCallback(
    async (amountXlm: string) => {
      if (demo) {
        setPaymentState({
          status: "blocked",
          message: "Pool deposits are unavailable in demo mode. Exit demo mode to continue.",
        });
        toastError("Unavailable in demo mode", "Exit demo mode and sign in with your wallet to deposit into the pool.");
        return false;
      }
      if (!publicKey) {
        toastError("Wallet not connected", "Please connect your Freighter wallet first.");
        return false;
      }
      setDepositLoading(true);
      try {
        const result = await depositPoolBalance(publicKey, amountXlm);
        if (result.success) {
          const { formatted } = formatMoney(amountXlm, "XLM", locale);
          toastSuccess(
            "Deposit successful",
            `Deposited ${formatted} into pool.`,
          );
          await loadPoolBalance();
          return true;
        }
        toastError("Deposit failed", result.error ?? "Unknown error");
        return false;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Deposit failed.";
        toastError("Deposit failed", msg);
        return false;
      } finally {
        setDepositLoading(false);
      }
    },
    [demo, publicKey, loadPoolBalance, toastError, toastSuccess, locale],
  );

  const reset = useCallback((payerPublicKey: string) => {
    setPaymentState({ status: "idle" });
    clearPersistedPending(payerPublicKey);
  }, [clearPersistedPending]);

  const retryOnChainRecord = useCallback(async () => {
    if (!pendingNetSettlement) return;
    const requestId = createRequestId();

    const poolCheck = await precheckPoolBalance(
      pendingNetSettlement.memberPublicKey,
      pendingNetSettlement.memberPublicKey,
      pendingNetSettlement.totalAmountXlm,
    );
    if (!poolCheck.ok) {
      const msg = poolCheck.error ?? "Pool balance precheck failed.";
      setPaymentState({
        status: "partial_success",
        hash: pendingNetSettlement.txHash,
        ledger: pendingNetSettlement.ledger,
        onChain: false,
        message: msg,
      });
      toastError("On-chain retry blocked", msg);
      return;
    }

    setPaymentState({ status: "recording", step: "simulating" });

    const attested = await fetchAttestationsForDebts(
      {
        requestId,
        tripId: pendingNetSettlement.tripId,
        payerPublicKey: pendingNetSettlement.payerPublicKey,
        memberPublicKey: pendingNetSettlement.memberPublicKey,
        txHash: pendingNetSettlement.txHash,
      },
      pendingNetSettlement.debts,
    );

    if (!attested.ok) {
      reportError(
        "payment.attestation-failed",
        new Error(attested.message),
        {
          stage: "retryNetSettlement",
          tripId: pendingNetSettlement.tripId,
          txHash: pendingNetSettlement.txHash,
          retryable: attested.retryable,
        },
        "error",
        requestId,
      );
      setPaymentState({
        status: "partial_success",
        hash: pendingNetSettlement.txHash,
        ledger: pendingNetSettlement.ledger,
        onChain: false,
        message: attested.message,
      });
      toastError(
        attested.retryable ? "On-chain proof unavailable" : "On-chain retry blocked",
        attested.message,
      );
      return;
    }

    const contractResult = await recordNetSettlementOnChain({
      ...pendingNetSettlement,
      requestId,
      debts: pendingNetSettlement.debts.map((debt, index) => ({
        ...debt,
        attestation: attested.attestations[index],
      })),
      onStatus: (step) => setPaymentState({ status: "recording", step }),
    });

    if (!contractResult.success) {
      const msg = contractResult.error ?? "On-chain retry failed.";
      reportError(
        "payment.contract-recording-failed",
        new Error(msg),
        {
          stage: "retryNetSettlement",
          tripId: pendingNetSettlement.tripId,
          txHash: pendingNetSettlement.txHash,
        },
        "error",
        requestId,
      );
      setPaymentState({
        status: "partial_success",
        hash: pendingNetSettlement.txHash,
        ledger: pendingNetSettlement.ledger,
        onChain: false,
        message: msg,
      });
      toastError("On-chain retry failed", msg);
      return;
    }

    clearPersistedPending(pendingNetSettlement.payerPublicKey);
    setPaymentState({
      status: "success",
      hash: pendingNetSettlement.txHash,
      ledger: contractResult.ledger ?? pendingNetSettlement.ledger,
      onChain: true,
    });
    toastSuccess("On-chain record recovered", "Net settlement is now confirmed in the contract.");
    loadPoolBalance();
  }, [pendingNetSettlement, toastError, toastSuccess, loadPoolBalance, clearPersistedPending]);

  const payNetSettlement = useCallback(
    async ({ debts, totalAmount, asset, payerWalletAddress, tripName, memoText: memoOverride }: PayNetParams) => {
      if (demo) {
        setPaymentState({
          status: "blocked",
          message: "Demo mode is active. Exit demo mode to sign payments with your wallet.",
        });
        toastError("Unavailable in demo mode", "Exit demo mode and sign in with your wallet to settle.");
        return;
      }

      const requestId = createRequestId();

      if (typeof navigator !== "undefined" && !navigator.onLine) {
        setPaymentState({ status: "blocked", message: "A live connection is required for signing and submitting payments." });
        toastError("Connection required", "Signing, payment submission, and settlement recording are online-only. Reconnect to continue.");
        return;
      }

      if (!publicKey) {
        toastError("Wallet not connected", "Please connect your Freighter wallet first.");
        return;
      }

      // Invariant 1: network configuration must be consistent and safe.
      const configErrors = getNetworkConfigErrors();
      if (configErrors.length > 0) {
        const errorMsg = `Payment blocked: network configuration is invalid (${configErrors[0]})`;
        setPaymentState({ status: "blocked", message: errorMsg });
        toastError("Configuration invalid", errorMsg);
        reportError(
          "payment.blocked-config-invalid",
          new Error(errorMsg),
          { stage: "payNetSettlement", configErrors },
          "error",
          requestId,
        );
        return;
      }

      // Invariant 2: block signing when the wallet is on a different network
      // than the app (the wallet's network can change mid-session).
      const mismatchMsg = networkMismatchMessage(network);
      if (mismatchMsg) {
        setPaymentState({ status: "blocked", message: mismatchMsg });
        toastError("Network mismatch", mismatchMsg);
        reportError(
          "payment.blocked-network-mismatch",
          new Error(mismatchMsg),
          {
            stage: "payNetSettlement",
            totalAmount,
            tripId,
            walletNetwork: network,
            appNetwork: STELLAR_NETWORK,
          },
          "error",
          requestId,
        );
        return;
      }

      if (!payerWalletAddress) {
        toastError("No wallet address", "The recipient doesn't have a Stellar address.");
        return;
      }

      let ledgerAmount: string;
      let debtLedgerAmounts: string[];
      try {
        ledgerAmount = prepareSettlementAmount(totalAmount, asset);
        debtLedgerAmounts = debts.map((debt) =>
          prepareSettlementAmount(debt.amount.toString(), asset),
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : "Invalid settlement amount.";
        setPaymentState({ status: "blocked", message });
        toastError("Invalid settlement amount", message);
        return;
      }

      // Pre-flight: Acquire durable settlement intents for all debts
      const acquiredIntents: SettlementIntent[] = [];
      for (const [index, debt] of debts.entries()) {
        try {
          const res = await acquireSettlementIntent({
            requestId,
            tripId,
            expenseId: debt.expenseId,
            memberId: debt.fromId,
            payerWallet: payerWalletAddress,
            memberWallet: publicKey,
            amount: debtLedgerAmounts[index],
          });
          if (res.ok) {
            acquiredIntents.push(res.intent);
          } else if (res.code === "IN_PROGRESS") {
            setPaymentState({ status: "blocked", message: res.message });
            toastError("Settlement in progress", res.message);
            return;
          }
        } catch (err) {
          reportError(
            "settlement.intent-acquire-failed",
            err,
            { stage: "payNetSettlement", tripId, expenseId: debt.expenseId },
            "warning",
            requestId,
          );
        }
      }

      try {
        // Pool check only applies to XLM settlements since the pool only stores XLM.
        if (CONTRACT_ID && tripId && asset === "native") {
          const poolCheck = await precheckPoolBalance(publicKey, publicKey, ledgerAmount);
          if (!poolCheck.ok) {
            const msg =
              poolCheck.error ?? "Add enough pool credit before sending this settlement.";
            setPaymentState({ status: "blocked", message: msg });
            toastError("Pool credit required", msg);
            await loadPoolBalance();
            for (const intent of acquiredIntents) {
              markIntentFailed(intent.id, msg).catch(() => {});
            }
            return;
          }
        }

        setPaymentState({ status: "building" });
        const memoText = memoOverride ?? tripName;
        const { xdr } = await buildPaymentTransaction({
          sourcePublicKey:      publicKey,
          destinationPublicKey: payerWalletAddress,
          amount:               ledgerAmount,
          asset:                asset,
          memoText,
        });

        setPaymentState({ status: "signing" });
        toastInfo("Waiting for wallet signature...", "Review and confirm the net settlement.");
        const signedXDR = await signXDR(xdr, NETWORK_PASSPHRASE, publicKey);

        setPaymentState({ status: "submitting" });
        const result = await submitSignedTransaction(signedXDR, requestId);

        for (const intent of acquiredIntents) {
          markIntentSubmitted(intent.id, result.hash, result.ledger).catch(() => {});
        }

        let onChain = false;
        let onChainError: string | null = null;
        
        const mappedDebts = debts.map((debt, index) => ({
          expenseId: debt.expenseId,
          amountXlm: debtLedgerAmounts[index],
        }));

        // We only attempt to record on-chain if the asset is native (XLM)
        // because the contract currently uses SETTLEMENT_ASSET_ID which is XLM.
        if (CONTRACT_ID && tripId && asset === "native") {
          setPaymentState({ status: "recording", step: "simulating" });

          // One attestation per debt: the contract records each expense
          // separately, so each needs its own single-use proof. The oracle's
          // allocation ledger keeps their total within what was actually paid.
          const attested = await fetchAttestationsForDebts(
            {
              requestId,
              tripId,
              payerPublicKey: payerWalletAddress,
              memberPublicKey: publicKey,
              txHash: result.hash,
            },
            mappedDebts,
          );

          if (!attested.ok) {
            onChainError = attested.message;
            reportError(
              "payment.attestation-failed",
              new Error(attested.message),
              {
                stage: "payNetSettlement",
                tripId,
                txHash: result.hash,
                retryable: attested.retryable,
              },
              "error",
              requestId,
            );
            buildAndPersistPending(result.hash, result.ledger, payerWalletAddress, ledgerAmount, mappedDebts, memoText);
          } else {
            const contractResult = await recordNetSettlementOnChain({
              requestId,
              memberPublicKey: publicKey,
              tripId,
              payerPublicKey: payerWalletAddress,
              txHash: result.hash,
              debts: mappedDebts.map((debt, index) => ({
                ...debt,
                attestation: attested.attestations[index],
              })),
              onStatus: (step) => setPaymentState({ status: "recording", step }),
            });

            if (contractResult.success) {
              onChain = true;
              loadPoolBalance();
            } else {
              onChainError = contractResult.error ?? "On-chain recording failed.";
              reportError(
                "payment.contract-recording-failed",
                new Error(onChainError),
                {
                  stage: "payNetSettlement",
                  tripId,
                  txHash: result.hash,
                },
                "error",
                requestId,
              );
              buildAndPersistPending(result.hash, result.ledger, payerWalletAddress, ledgerAmount, mappedDebts, memoText);
            }
          }
        }

        // Always sync local state after successful XLM transfer
        for (const debt of debts) {
          try {
            await markSharePaid(debt.expenseId, debt.fromId, result.hash);
          } catch {
            // non-fatal
          }
        }

        for (const intent of acquiredIntents) {
          markIntentRecorded(intent.id, result.ledger, onChain).catch(() => {});
        }

        if (onChainError) {
          setPaymentState({
            status: "partial_success",
            hash: result.hash,
            ledger: result.ledger,
            onChain: false,
            message: onChainError,
          });
          reportError(
            "payment.onchain-proof-failed",
            new Error(onChainError),
            {
              stage: "payNetSettlement",
              hash: result.hash,
              ledger: result.ledger,
              totalAmount: ledgerAmount,
              tripId,
            },
            "error",
            requestId,
          );
          toastInfo(
            "Payment sent — recorded off-chain only",
            "The XLM transfer succeeded, but this settlement has no on-chain proof yet. Use retry to add it.",
          );
          setTimeout(() => refreshBalance(), 3000);
          setTimeout(() => refreshBalance(), 8000);
          return;
        }

        setPaymentState({ status: "success", hash: result.hash, ledger: result.ledger, onChain });
        const displayAsset = asset === "native" ? "XLM" : asset.split(":")[0];
        const { formatted: displayAmount } = formatMoney(ledgerAmount, displayAsset, locale);
        toastSuccess(
          `Settlement sent!`,
          onChain
            ? `Paid ${displayAmount}. TX: ${result.hash.slice(0, 12)}... · Recorded on-chain`
            : `Paid ${displayAmount}. TX: ${result.hash.slice(0, 12)}...`,
        );

        setTimeout(() => refreshBalance(), 3000);
        setTimeout(() => refreshBalance(), 8000);
      } catch (err) {
        const message    = err instanceof Error ? err.message : "Payment failed. Please try again.";
        const isRejected = /reject|denied|cancel/i.test(message.toLowerCase());
        const display    = isRejected ? "Transaction cancelled in wallet." : message;

      setPaymentState({ status: "error", message: display });
      reportError(
        "payment.failed",
        err,
        {
          stage: "payNetSettlement",
          totalAmount: ledgerAmount,
          tripId,
        },
        "error",
        requestId,
      );
      toastError("Payment failed", display);
    }
    },
    [
      demo,
      publicKey,
      tripId,
      markSharePaid,
      refreshBalance,
      toastSuccess,
      toastError,
      toastInfo,
      loadPoolBalance,
      buildAndPersistPending,
      network,
      locale,
    ],
  );

  const payNetPathSettlement = useCallback(
    async ({ debts, tripName, payerWalletAddress, path, memoText: memoOverride }: PayNetPathParams) => {
      if (demo) {
        setPaymentState({
          status: "blocked",
          message: "Demo mode is active. Exit demo mode to sign payments with your wallet.",
        });
        toastError("Unavailable in demo mode", "Exit demo mode and sign in with your wallet to settle.");
        return;
      }

      const requestId = createRequestId();

      if (typeof navigator !== "undefined" && !navigator.onLine) {
        setPaymentState({ status: "blocked", message: "A live connection is required for signing and submitting payments." });
        toastError("Connection required", "Signing, payment submission, and settlement recording are online-only. Reconnect to continue.");
        return;
      }

      if (!publicKey) {
        toastError("Wallet not connected", "Please connect your Freighter wallet first.");
        return;
      }

      // Invariant 1: network configuration must be consistent and safe.
      const configErrors = getNetworkConfigErrors();
      if (configErrors.length > 0) {
        const errorMsg = `Payment blocked: network configuration is invalid (${configErrors[0]})`;
        setPaymentState({ status: "blocked", message: errorMsg });
        toastError("Configuration invalid", errorMsg);
        reportError(
          "payment.blocked-config-invalid",
          new Error(errorMsg),
          { stage: "payNetPathSettlement", configErrors },
          "error",
          requestId,
        );
        return;
      }

      const mismatchMsg = networkMismatchMessage(network);
      if (mismatchMsg) {
        setPaymentState({ status: "blocked", message: mismatchMsg });
        toastError("Network mismatch", mismatchMsg);
        reportError(
          "payment.blocked-network-mismatch",
          new Error(mismatchMsg),
          {
            stage: "payNetPathSettlement",
            tripId,
            walletNetwork: network,
            appNetwork: STELLAR_NETWORK,
          },
          "error",
          requestId,
        );
        return;
      }

      if (!payerWalletAddress) {
        toastError("No wallet address", "The recipient doesn't have a Stellar address.");
        return;
      }

      if (!isQuoteFresh(path)) {
        toastError("Quote expired", "The exchange rate quote has expired. Refresh quote before confirming.");
        return;
      }

      const acquiredIntents: SettlementIntent[] = [];
      for (const debt of debts) {
        try {
          const res = await acquireSettlementIntent({
            requestId,
            tripId,
            expenseId: debt.expenseId,
            memberId: debt.fromId,
            payerWallet: payerWalletAddress,
            memberWallet: publicKey,
            amount: debt.amount.toString(),
            quoteMetadata: ({
              type: "stellar-path-payment-estimate",
              quotedAt: path.quotedAt,
              sourceAsset: path.sourceAsset,
              sourceAmount: path.sourceAmount,
              destinationAsset: path.destinationAsset,
              destinationAmount: path.destinationAmount,
              route: path.path,
              slippageBps: path.slippageBps,
              sendMax: path.sendMax,
              routePriceImpactBps: path.priceImpactBps,
            } as any),
          });
          if (res.ok) {
            acquiredIntents.push(res.intent);
          } else if (res.code === "IN_PROGRESS") {
            setPaymentState({ status: "blocked", message: res.message });
            toastError("Settlement in progress", res.message);
            return;
          }
        } catch (err) {
          reportError(
            "settlement.intent-acquire-failed",
            err,
            { stage: "payNetPathSettlement", tripId, expenseId: debt.expenseId },
            "warning",
            requestId,
          );
        }
      }

      try {
        setPaymentState({ status: "building" });
        const memoText = memoOverride ?? tripName;
        const { xdr } = await buildPathPaymentTransaction({
          sourcePublicKey: publicKey,
          destinationPublicKey: payerWalletAddress,
          path,
          memoText,
        });

        setPaymentState({ status: "signing" });
        toastInfo("Waiting for wallet signature...", "Confirm path payment in Freighter.");
        const signedXDR = await signXDR(xdr, NETWORK_PASSPHRASE, publicKey);

        setPaymentState({ status: "submitting" });
        const result = await submitSignedTransaction(signedXDR, requestId);

        for (const intent of acquiredIntents) {
          markIntentSubmitted(intent.id, result.hash, result.ledger).catch(() => {});
        }

        for (const debt of debts) {
          try {
            await markSharePaid(debt.expenseId, debt.fromId, result.hash);
          } catch {
            // non-fatal
          }
        }

        for (const intent of acquiredIntents) {
          markIntentRecorded(intent.id, result.ledger, false).catch(() => {});
        }

        setPaymentState({ status: "success", hash: result.hash, ledger: result.ledger, onChain: false });
        const destLabel = formatAssetLabel(path.destinationAsset);
        const srcLabel = formatAssetLabel(path.sourceAsset);
        toastSuccess(
          "Path payment sent!",
          `Spent up to ${path.sendMax} ${srcLabel} -> recipient received exact ${path.destinationAmount} ${destLabel}.`,
        );

        setTimeout(() => refreshBalance(), 3000);
        setTimeout(() => refreshBalance(), 8000);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Path payment failed.";
        const isRejected = /reject|denied|cancel/i.test(message.toLowerCase());
        const display = isRejected ? "Transaction cancelled in wallet." : message;

        setPaymentState({ status: "error", message: display });
        reportError(
          "payment.path-failed",
          err,
          {
            stage: "payNetPathSettlement",
            tripId,
          },
          "error",
          requestId,
        );
        toastError("Payment failed", display);
      }
    },
    [
      demo,
      publicKey,
      tripId,
      markSharePaid,
      refreshBalance,
      toastSuccess,
      toastError,
      toastInfo,
      network,
    ],
  );

  return {
    paymentState,
    payNetSettlement,
    payNetPathSettlement,
    reset,
    retryOnChainRecord,
    loadPendingForPayer,
    poolBalance,
    depositLoading,
    depositPool,
    loadPoolBalance,
    hasPendingRetry: pendingNetSettlement !== null,
    isIdle:    paymentState.status === "idle",
    isLoading: ["building", "signing", "submitting", "recording"].includes(paymentState.status),
    isSuccess: paymentState.status === "success",
    isError:   paymentState.status === "error",
    txHash:
      paymentState.status === "success" || paymentState.status === "partial_success"
        ? paymentState.hash
        : null,
    onChain:
      paymentState.status === "success" || paymentState.status === "partial_success"
        ? paymentState.onChain
        : false,
    explorerUrl:
      paymentState.status === "success" || paymentState.status === "partial_success"
        ? `${STELLAR_EXPLORER}/tx/${paymentState.hash}`
        : null,
  };
}
