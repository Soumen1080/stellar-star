"use client";

import React, { useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { CheckCircle2, AlertCircle, ArrowRight, ShieldCheck, Loader2, Sparkles } from "lucide-react";
import { useWallet } from "@/hooks/useWallet";
import { useSession } from "@/lib/supabase/useSession";
import { useToast } from "@/components/ui/Toast";
import type { TripInviteSummary } from "@/types/trip";
import {
  createIdempotencyKeyHolder,
  idempotencyHeaders,
  isIdempotencyConflict,
} from "@/lib/idempotency/client";

type Recovery = { message: string; action: "retry" | "wallet" | "organizer" | "verify" };

const temporaryFailure: Recovery = {
  message: "The invitation service is temporarily unavailable. Try again in a moment.",
  action: "retry",
};

function recoveryFor(status: number, code?: string): Recovery {
  if (status >= 500 || status === 429 || code === "IDEMPOTENCY_IN_PROGRESS") {
    return temporaryFailure;
  }
  switch (code) {
    case "INVITE_EXPIRED":
      return { message: "This invitation has expired. Ask the organizer for a new link.", action: "organizer" };
    case "INVITE_REVOKED":
      return { message: "The organizer revoked this invitation. Ask them for a new link.", action: "organizer" };
    case "INVITE_EXHAUSTED":
      return { message: "This invitation has no uses left. Ask the organizer for a new link.", action: "organizer" };
    case "WALLET_ALREADY_MEMBER":
      return { message: "This wallet already joined. Open Trips or switch wallets to use another account.", action: "wallet" };
    case "AUTH_REQUIRED":
    case "INVALID_CLAIM_WALLET":
      return { message: "Reconnect your wallet to sign in and join this trip.", action: "wallet" };
    case "SLOT_ALREADY_CLAIMED":
    case "MEMBER_NOT_FOUND":
      return { message: "This slot is unavailable. Check for other slots or ask the organizer for a new link.", action: "verify" };
    case "IDEMPOTENCY_CONFLICT":
      return { message: "The selected slot has changed. Confirm the slot and try again.", action: "retry" };
    default:
      return { message: "Check the invitation link or ask the organizer for a new one.", action: "organizer" };
  }
}

export default function JoinTripPage() {
  const params = useParams();
  const router = useRouter();
  const token = typeof params?.token === "string" ? params.token : "";

  const { isConnected, publicKey, connect, disconnect } = useWallet();
  const { sessionToken } = useSession();
  const { success: toastSuccess } = useToast();

  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState<TripInviteSummary | null>(null);
  const [recovery, setRecovery] = useState<Recovery | null>(null);
  const [verification, setVerification] = useState(0);
  const [selectedMemberId, setSelectedMemberId] = useState<string>("");
  const [claiming, setClaiming] = useState(false);

  // Reuse one key while retrying this claim.
  const claimKey = useRef(createIdempotencyKeyHolder());

  useEffect(() => {
    claimKey.current.reset();
  }, [token]);

  useEffect(() => {
    if (!token) {
      setRecovery(recoveryFor(400, "INVITE_TOKEN_REQUIRED"));
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    async function fetchSummary() {
      setLoading(true);
      setSummary(null);
      setRecovery(null);
      try {
        const res = await fetch(`/api/invitations/verify?token=${encodeURIComponent(token)}`, {
          signal: controller.signal,
        });
        const data = await res.json();
        if (controller.signal.aborted) return;
        if (!res.ok) {
          setRecovery(recoveryFor(res.status, data.code));
          return;
        }
        setSummary(data);
        setSelectedMemberId(data.memberId ?? data.unclaimedMembers?.[0]?.id ?? "");
      } catch {
        if (!controller.signal.aborted) setRecovery(temporaryFailure);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    void fetchSummary();
    return () => controller.abort();
  }, [token, verification]);

  const handleClaim = async () => {
    if (!isConnected || !publicKey) {
      connect();
      return;
    }

    setRecovery(null);
    setClaiming(true);
    try {
      const res = await fetch("/api/invitations/claim", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...idempotencyHeaders(claimKey.current.current()),
          ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
        },
        body: JSON.stringify({
          token,
          selectedMemberId: selectedMemberId || undefined,
        }),
      });

      const data = await res.json();
      if (res.ok || isIdempotencyConflict(res.status, data)) claimKey.current.reset();
      if (!res.ok) {
        setRecovery(recoveryFor(res.status, data.code));
        return;
      }

      toastSuccess(
        "Joined successfully!",
        `You have claimed the slot "${data.memberName}" for ${data.tripName}.`,
      );
      router.push(`/trips/${data.tripId}`);
    } catch {
      setRecovery(temporaryFailure);
    } finally {
      setClaiming(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-[70vh] flex flex-col items-center justify-center p-4">
        <Loader2 className="w-8 h-8 text-[#2DD4BF] animate-spin mb-3" />
        <p className="text-sm text-[#888]">Verifying invitation link...</p>
      </div>
    );
  }

  if (!summary || recovery?.action === "organizer") {
    const canRetry = recovery?.action === "retry";
    return (
      <div className="max-w-md mx-auto my-12 p-6 bg-white rounded-2xl border border-[#EEEEEE] shadow-sm text-center">
        <div className="w-12 h-12 rounded-full bg-red-50 text-red-500 flex items-center justify-center mx-auto mb-4">
          <AlertCircle size={24} />
        </div>
        <h2 className="text-lg font-bold text-[#0F0F14] mb-2">Invitation Unavailable</h2>
        <p role="alert" className="text-sm text-[#666] mb-6">{recovery?.message}</p>
        <button
          onClick={() => canRetry ? setVerification((previous) => previous + 1) : router.push("/trips")}
          className="w-full py-2.5 px-4 rounded-xl bg-[#0F0F14] text-white text-sm font-semibold hover:bg-[#222] transition-colors"
        >
          {canRetry ? "Try again" : "Go to Trips"}
        </button>
      </div>
    );
  }

  return (
    <div className="max-w-lg mx-auto my-8 p-6 bg-white rounded-2xl border border-[#EEEEEE] shadow-sm">
      <div className="text-center mb-6">
        <div className="w-12 h-12 rounded-2xl bg-[#2DD4BF]/10 text-[#0F766E] flex items-center justify-center mx-auto mb-3">
          <Sparkles size={24} />
        </div>
        <h1 className="text-xl font-extrabold text-[#0F0F14]">Join Trip</h1>
        <p className="text-xs text-[#888] mt-1">You were invited to participate in a group expense trip</p>
      </div>

      <div className="p-4 bg-[#F8F9FA] rounded-xl border border-[#E9ECEF] mb-5">
        <h2 className="text-base font-bold text-[#0F0F14]">{summary.tripName}</h2>
        {summary.tripDescription && (
          <p className="text-xs text-[#666] mt-1">{summary.tripDescription}</p>
        )}
        <div className="flex items-center gap-2 mt-3 pt-3 border-t border-[#E9ECEF] text-xs text-[#888]">
          <ShieldCheck size={14} className="text-[#2DD4BF]" />
          <span>Invited by <span className="font-mono text-[#333]">{summary.inviterWallet.slice(0, 6)}...{summary.inviterWallet.slice(-4)}</span></span>
        </div>
      </div>

      {summary.memberId ? (
        <div className="mb-6 p-3 bg-[#F0FDFA] border border-[#CCFBF1] rounded-xl text-xs text-[#0F766E]">
          <p className="font-semibold">Claiming slot: {summary.memberName}</p>
          <p className="text-[11px] text-[#115E59] mt-0.5">
            Connecting your wallet will link all existing shares and expenses assigned to {summary.memberName} to your Stellar address.
          </p>
        </div>
      ) : summary.unclaimedMembers.length > 0 ? (
        <div className="mb-6 space-y-2">
          <label className="block text-xs font-semibold text-[#444] uppercase tracking-wide">
            Select who you are in this trip:
          </label>
          <div className="space-y-1.5">
            {summary.unclaimedMembers.map((m) => (
              <label
                key={m.id}
                className={`flex items-center justify-between p-3 rounded-xl border cursor-pointer transition-all ${
                  selectedMemberId === m.id
                    ? "border-[#2DD4BF] bg-[#F0FDFA] text-[#0F766E]"
                    : "border-[#E5E5E5] bg-white text-[#333] hover:bg-[#F9F9F9]"
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <input
                    type="radio"
                    name="member_slot"
                    value={m.id}
                    checked={selectedMemberId === m.id}
                    disabled={claiming || recovery?.action === "retry"}
                    onChange={() => setSelectedMemberId(m.id)}
                    className="accent-[#2DD4BF]"
                  />
                  <span className="text-sm font-semibold">{m.name}</span>
                </div>
                <span className="text-[11px] text-[#888]">Unclaimed slot</span>
              </label>
            ))}
          </div>
        </div>
      ) : (
        <div className="mb-6 p-3 bg-[#F8F9FA] rounded-xl border border-[#E9ECEF] text-xs text-[#666]">
          All placeholder slots have been claimed. You will join this trip as a new member.
        </div>
      )}

      <div className="space-y-3">
        {recovery && <p role="alert" className="text-sm text-red-700">{recovery.message}</p>}
        {recovery?.action === "wallet" && isConnected ? (
          <div className="flex justify-center gap-4 text-sm font-semibold">
            <button onClick={disconnect}>Disconnect wallet</button>
            <button onClick={() => router.push("/trips")}>Go to Trips</button>
          </div>
        ) : recovery?.action === "verify" ? (
          <button onClick={() => setVerification((previous) => previous + 1)} className="text-sm font-semibold">
            Check available slots
          </button>
        ) : !isConnected ? (
          <button
            onClick={connect}
            className="w-full py-3 px-4 rounded-xl bg-[#0F0F14] text-[#2DD4BF] text-sm font-bold flex items-center justify-center gap-2 hover:bg-[#1A1A22] transition-colors"
          >
            Connect Wallet to Claim
            <ArrowRight size={16} />
          </button>
        ) : (
          <button
            onClick={handleClaim}
            disabled={claiming}
            className="w-full py-3 px-4 rounded-xl bg-[#0F0F14] text-[#2DD4BF] text-sm font-bold flex items-center justify-center gap-2 hover:bg-[#1A1A22] disabled:opacity-50 transition-colors"
          >
            {claiming ? (
              <>
                <Loader2 size={16} className="animate-spin" />
                Claiming Slot & Joining...
              </>
            ) : (
              <>
                <CheckCircle2 size={16} />
                {recovery?.action === "retry" ? "Try again" : "Confirm & Join Trip"}
              </>
            )}
          </button>
        )}

        {isConnected && publicKey && (
          <p className="text-[11px] text-[#888] text-center font-mono">
            Connected: {publicKey.slice(0, 6)}...{publicKey.slice(-4)}
          </p>
        )}
      </div>
    </div>
  );
}
