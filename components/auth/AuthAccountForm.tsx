"use client";

import { DemoButton } from "./DevelopmentDemo";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { ArrowRight, LogOut, RefreshCw, User, Wallet } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import type { AuthChallengeErrorCode, AuthRecoveryAction } from "@/context/AuthContext";

export interface AuthRecoveryInfo {
  code: AuthChallengeErrorCode;
  message: string;
  recovery: AuthRecoveryAction;
  retryAtMs?: number;
}

interface AuthAccountFormProps {
  publicKey?: string | null;
  displayName: string;
  isSignUpMode: boolean;
  isSubmitting: boolean;
  isLoading: boolean;
  error: string;
  recovery?: AuthRecoveryInfo | null;
  onDisplayNameChange: (value: string) => void;
  onModeChange: (isSignUpMode: boolean) => void;
  onSubmit: (event: FormEvent) => void;
  onRetry?: () => void;
  onReconnect?: () => void;
  onDisconnect?: () => void;
}

function remainingSeconds(retryAtMs?: number): number {
  if (!retryAtMs) return 0;
  return Math.max(0, Math.ceil((retryAtMs - Date.now()) / 1000));
}

function recoveryHeading(code?: AuthChallengeErrorCode): string | null {
  switch (code) {
    case "SERVER_NOT_CONFIGURED":
      return "Server setup required";
    case "RATE_LIMITED":
      return "Please wait before retrying";
    case "NETWORK_ERROR":
      return "Connection interrupted";
    case "SIGNATURE_DECLINED":
      return "Wallet signature cancelled";
    case "WALLET_MISMATCH":
      return "Wallet changed or needs reconnection";
    case "SIGNING_FAILED":
      return "Wallet signing error";
    case "SERVICE_UNAVAILABLE":
      return "Verification service unavailable";
    case "ACCOUNT_EXISTS":
      return "Account already exists";
    case "ACCOUNT_NOT_FOUND":
      return "No account found for this wallet";
    default:
      return null;
  }
}

export function AuthAccountForm({
  publicKey,
  displayName,
  isSignUpMode,
  isSubmitting,
  isLoading,
  error,
  recovery,
  onDisplayNameChange,
  onModeChange,
  onSubmit,
  onRetry,
  onReconnect,
  onDisconnect,
}: AuthAccountFormProps) {
  const [cooldownSeconds, setCooldownSeconds] = useState(() =>
    remainingSeconds(recovery?.retryAtMs),
  );

  const nameInputRef = useRef<HTMLInputElement>(null);
  const submitButtonRef = useRef<HTMLButtonElement>(null);
  const retryButtonRef = useRef<HTMLButtonElement>(null);
  const reconnectButtonRef = useRef<HTMLButtonElement>(null);
  const switchModeButtonRef = useRef<HTMLButtonElement>(null);
  const disconnectButtonRef = useRef<HTMLButtonElement>(null);
  const errorAlertRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const retryAtMs = recovery?.retryAtMs;
    if (!retryAtMs) {
      setCooldownSeconds(0);
      return;
    }
    const update = () => setCooldownSeconds(remainingSeconds(retryAtMs));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [recovery?.retryAtMs]);

  // Restore keyboard focus to the relevant recovery action when a failure appears
  // or when a rate-limit cooldown finishes.
  const prevErrorKeyRef = useRef<string>("");
  const prevCooldownRef = useRef<number>(cooldownSeconds);

  useEffect(() => {
    const errorKey = error ? `${recovery?.code ?? "PLAIN"}:${error}` : "";
    const cooldownFinished =
      prevCooldownRef.current > 0 && cooldownSeconds === 0 && Boolean(error);

    if (error && !isSubmitting && (errorKey !== prevErrorKeyRef.current || cooldownFinished)) {
      if (recovery?.recovery === "reconnect") {
        (reconnectButtonRef.current ?? disconnectButtonRef.current)?.focus();
      } else if (recovery?.recovery === "switch_mode") {
        switchModeButtonRef.current?.focus();
      } else if (recovery?.recovery === "wait") {
        if (remainingSeconds(recovery.retryAtMs) > 0) {
          errorAlertRef.current?.focus();
        } else {
          (retryButtonRef.current ?? submitButtonRef.current)?.focus();
        }
      } else if (recovery?.recovery === "retry") {
        (retryButtonRef.current ?? submitButtonRef.current)?.focus();
      } else if (recovery?.recovery === "contact_support") {
        errorAlertRef.current?.focus();
      } else if (isSignUpMode && !displayName.trim() && nameInputRef.current) {
        nameInputRef.current.focus();
      } else {
        errorAlertRef.current?.focus();
      }
    }

    prevErrorKeyRef.current = errorKey;
    prevCooldownRef.current = cooldownSeconds;
  }, [cooldownSeconds, displayName, error, isSignUpMode, isSubmitting, recovery]);

  const heading = recoveryHeading(recovery?.code);
  const reconnectHandler = onReconnect ?? onDisconnect;
  const isWaitingCooldown = cooldownSeconds > 0;

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#F6F6F6] px-4 py-12">
      <div className="absolute inset-0 bg-hero-grid bg-[length:40px_40px] opacity-40" />
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5 }}
        className="relative max-w-lg w-full bg-white rounded-3xl shadow-[0_8px_60px_-12px_rgba(0,0,0,0.25)] p-6 sm:p-10"
      >
        <div className="text-center mb-8">
          <h1 className="text-3xl sm:text-4xl font-black text-[#0F0F14] mb-2">
            {isSignUpMode ? "Create Account" : "Welcome Back"}
          </h1>
          <p className="text-[#666] text-base">
            {isSignUpMode ? "Join Stellar-star and start splitting bills" : "Sign in to your account"}
          </p>
        </div>

        <ConnectedWallet
          publicKey={publicKey}
          onDisconnect={onDisconnect}
          disconnectButtonRef={disconnectButtonRef}
        />
        <AuthModeToggle isSignUpMode={isSignUpMode} onModeChange={onModeChange} />

        <form onSubmit={onSubmit} className="space-y-5">
          {isSignUpMode && (
            <div>
              <div className="relative">
                <User size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-[#888]" />
                <Input
                  ref={nameInputRef}
                  label="Your name"
                  type="text"
                  placeholder="Enter your full name"
                  value={displayName}
                  onChange={(event) => onDisplayNameChange(event.target.value)}
                  className="w-full pl-12 h-12 rounded-xl border-2 border-[#E5E5E5] focus:border-[#2DD4BF] transition-colors"
                  required
                />
              </div>
              <p className="text-xs text-[#888] mt-2">This name will be visible to other members</p>
            </div>
          )}

          {error && (
            <motion.div
              ref={errorAlertRef}
              tabIndex={-1}
              role="alert"
              aria-live="assertive"
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              className="p-4 bg-[#FF6B6B]/10 border border-[#FF6B6B]/30 rounded-xl space-y-2.5 outline-none focus-visible:ring-2 focus-visible:ring-[#0F766E]"
            >
              {heading && (
                <p className="text-xs font-bold uppercase tracking-wider text-red-900">
                  {heading}
                </p>
              )}
              <p className="text-sm font-medium text-red-800">{error}</p>

              {recovery?.recovery === "wait" && (
                <p className="text-xs font-semibold text-red-900">
                  {isWaitingCooldown
                    ? `Retry available in ${cooldownSeconds}s.`
                    : "You can retry now."}
                </p>
              )}

              {recovery?.code === "SERVER_NOT_CONFIGURED" && (
                <p className="text-xs text-red-900">
                  Contact the site administrator to complete authentication setup.
                </p>
              )}

              <div className="flex flex-wrap gap-2 pt-0.5 empty:hidden">
                {(recovery?.recovery === "retry" || recovery?.recovery === "wait") &&
                  onRetry && (
                    <button
                      ref={retryButtonRef}
                      type="button"
                      onClick={onRetry}
                      disabled={isSubmitting || isWaitingCooldown}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F0F14] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#2a2a2f] disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <RefreshCw size={12} />
                      {recovery.code === "SIGNATURE_DECLINED" ? "Try signing again" : "Try again"}
                    </button>
                  )}

                {recovery?.recovery === "reconnect" && reconnectHandler && (
                  <button
                    ref={reconnectButtonRef}
                    type="button"
                    onClick={reconnectHandler}
                    disabled={isSubmitting}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F0F14] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#2a2a2f] disabled:opacity-40"
                  >
                    <LogOut size={12} />
                    Reconnect wallet
                  </button>
                )}

                {recovery?.recovery === "switch_mode" && (
                  <button
                    ref={switchModeButtonRef}
                    type="button"
                    onClick={() => onModeChange(!isSignUpMode)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F0F14] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#2a2a2f]"
                  >
                    {isSignUpMode ? "Switch to Sign In" : "Switch to Sign Up"}
                  </button>
                )}
              </div>
            </motion.div>
          )}

          <Button
            ref={submitButtonRef}
            type="submit"
            disabled={isSubmitting || isLoading || isWaitingCooldown}
            className="w-full bg-[#0F0F14] text-white hover:bg-[#2a2a2f] h-14 text-base font-bold rounded-xl transition-all flex items-center justify-center gap-2"
          >
            {isSubmitting ? (
              <span>Processing...</span>
            ) : isWaitingCooldown ? (
              <span>Retry available in {cooldownSeconds}s</span>
            ) : (
              <>
                {isSignUpMode ? "Create Account" : "Sign In"}
                <ArrowRight size={18} />
              </>
            )}
          </Button>
        </form>
        <div className="mt-3 grid empty:hidden"><DemoButton /></div>

        <p className="mt-8 text-xs text-center text-[#888] leading-relaxed">
          Your wallet address is your identity. No passwords needed.
          <br />
          {isSignUpMode ? "Already have an account?" : "New to Stellar-star?"} Use the toggle above.
        </p>
      </motion.div>
    </div>
  );
}

function ConnectedWallet({
  publicKey,
  onDisconnect,
  disconnectButtonRef,
}: {
  publicKey?: string | null;
  onDisconnect?: () => void;
  disconnectButtonRef?: React.RefObject<HTMLButtonElement>;
}) {
  return (
    <div className="mb-6 p-5 bg-gradient-to-br from-[#F6F6F6] to-[#FAFAFA] rounded-2xl border border-[#E5E5E5]">
      <div className="flex items-center gap-3 mb-2">
        <div className="w-8 h-8 rounded-lg bg-[#2DD4BF]/20 flex items-center justify-center">
          <Wallet size={16} className="text-[#134E4A]" />
        </div>
        <p className="text-xs font-semibold text-[#888] uppercase tracking-wider">Connected Wallet</p>
      </div>
      <p className="text-sm font-mono text-[#0F0F14] break-all bg-white px-3 py-2 rounded-lg">
        {publicKey}
      </p>
      {onDisconnect && (
        <Button
          ref={disconnectButtonRef}
          type="button"
          onClick={onDisconnect}
          className="mt-4 w-full border border-[#E5E5E5] bg-white text-[#0F0F14] hover:bg-[#F6F6F6] h-11 text-sm font-semibold rounded-xl transition-all flex items-center justify-center gap-2"
        >
          <LogOut size={16} />
          Disconnect Wallet
        </Button>
      )}
    </div>
  );
}

interface AuthModeToggleProps {
  isSignUpMode: boolean;
  onModeChange: (isSignUpMode: boolean) => void;
}

function AuthModeToggle({ isSignUpMode, onModeChange }: AuthModeToggleProps) {
  return (
    <div className="flex gap-2 mb-6 p-1 bg-[#F6F6F6] rounded-xl">
      <button
        type="button"
        onClick={() => onModeChange(true)}
        className={`flex-1 py-2.5 text-sm font-semibold rounded-lg transition-all ${
          isSignUpMode ? "bg-white text-[#0F0F14] shadow-sm" : "text-[#888] hover:text-[#0F0F14]"
        }`}
      >
        Sign Up
      </button>
      <button
        type="button"
        onClick={() => onModeChange(false)}
        className={`flex-1 py-2.5 text-sm font-semibold rounded-lg transition-all ${
          !isSignUpMode ? "bg-white text-[#0F0F14] shadow-sm" : "text-[#888] hover:text-[#0F0F14]"
        }`}
      >
        Sign In
      </button>
    </div>
  );
}
