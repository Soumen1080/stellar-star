"use client";

import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AuthAccountForm, type AuthRecoveryInfo } from "@/components/auth/AuthAccountForm";
import { AuthWalletConnectPrompt } from "@/components/auth/AuthWalletConnectPrompt";
import { useToast } from "@/components/ui/Toast";
import { AuthChallengeError, useAuth } from "@/context/AuthContext";
import { useWalletContext } from "@/context/WalletContext";

export default function AuthPage() {
  const { signUp, signIn, isLoading } = useAuth();
  const { publicKey, isConnected, connect, disconnect } = useWalletContext();
  const [displayName, setDisplayName] = useState("");
  const [isSignUpMode, setIsSignUpMode] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [recovery, setRecovery] = useState<AuthRecoveryInfo | null>(null);
  const submittingRef = useRef(false);
  const router = useRouter();
  const { success } = useToast();

  // Clear stale error/recovery notices when switching wallets, while keeping
  // any display name the traveler already entered.
  useEffect(() => {
    setError("");
    setRecovery(null);
  }, [publicKey]);

  const handleModeChange = (nextSignUpMode: boolean) => {
    setIsSignUpMode(nextSignUpMode);
    setError("");
    setRecovery(null);
  };

  const handleDisplayNameChange = (value: string) => {
    setDisplayName(value);
    setError("");
    setRecovery(null);
  };

  const submitAuth = useCallback(async () => {
    if (submittingRef.current) return;

    setError("");
    setRecovery(null);

    if (isSignUpMode && !displayName.trim()) {
      setError("Please enter your name");
      return;
    }

    submittingRef.current = true;
    setIsSubmitting(true);

    try {
      if (isSignUpMode) {
        await signUp(displayName.trim());
        success("Account created successfully!");
      } else {
        await signIn();
        success("Welcome back!");
      }
      router.push("/dashboard");
    } catch (err: unknown) {
      if (err instanceof AuthChallengeError) {
        if (isSignUpMode && err.code === "ACCOUNT_EXISTS") {
          setIsSignUpMode(false);
        } else if (!isSignUpMode && err.code === "ACCOUNT_NOT_FOUND") {
          setIsSignUpMode(true);
        }
        setError(err.message);
        setRecovery({
          code: err.code,
          message: err.message,
          recovery: err.recovery,
          retryAtMs:
            typeof err.retryAfterSeconds === "number" && err.retryAfterSeconds > 0
              ? Date.now() + err.retryAfterSeconds * 1000
              : undefined,
        });
      } else {
        const message = err instanceof Error ? err.message : "";
        if (isSignUpMode && isExistingWalletError(message)) {
          setIsSignUpMode(false);
          const msg = "This wallet already has an account. Please sign in.";
          setError(msg);
          setRecovery({
            code: "ACCOUNT_EXISTS",
            message: msg,
            recovery: "switch_mode",
          });
        } else {
          const msg =
            message ||
            (isSignUpMode
              ? "Sign up failed. Please try again."
              : "Sign in failed. Please try again.");
          setError(msg);
          setRecovery({
            code: "SERVICE_UNAVAILABLE",
            message: msg,
            recovery: "retry",
          });
        }
      }
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  }, [displayName, isSignUpMode, router, signIn, signUp, success]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submitAuth();
  };

  const handleReconnect = () => {
    setError("");
    setRecovery(null);
    disconnect();
  };

  if (!isConnected) {
    return <AuthWalletConnectPrompt onConnect={connect} />;
  }

  return (
    <AuthAccountForm
      publicKey={publicKey}
      displayName={displayName}
      isSignUpMode={isSignUpMode}
      isSubmitting={isSubmitting}
      isLoading={isLoading}
      error={error}
      recovery={recovery}
      onDisplayNameChange={handleDisplayNameChange}
      onModeChange={handleModeChange}
      onSubmit={handleSubmit}
      onRetry={() => void submitAuth()}
      onReconnect={handleReconnect}
      onDisconnect={disconnect}
    />
  );
}

function isExistingWalletError(message: string) {
  return (
    message.includes("already registered") ||
    message.includes("sign in instead") ||
    message.includes("23505")
  );
}
