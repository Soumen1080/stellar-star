"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { clearWalletReadOnlyCache } from "@/lib/supabase/cacheInvalidation";
import { isSupabaseConfigured, resetSupabaseClient } from "@/lib/supabase/client";
import { fetchUserByWallet, updateUserDisplayName, DatabaseError } from "@/lib/supabase/queries";
import {
  setSession,
  clearSession,
  getSessionWallet,
  isExpiringSoon,
  refreshSession,
  decodeClaims,
} from "@/lib/supabase/session";
import { useAccessToken } from "@/lib/supabase/useSession";
import { useWalletContext } from "./WalletContext";
import { LS_USER, LS_PUBLIC_KEY, NETWORK_PASSPHRASE } from "@/lib/utils/constants";

// ─── Types ────────────────────────────────────────────────────────────────────

export type AuthChallengeErrorCode =
  | "SERVER_NOT_CONFIGURED"
  | "RATE_LIMITED"
  | "NETWORK_ERROR"
  | "SIGNATURE_DECLINED"
  | "WALLET_MISMATCH"
  | "SERVICE_UNAVAILABLE"
  | "ACCOUNT_EXISTS"
  | "ACCOUNT_NOT_FOUND"
  | "SIGNING_FAILED";

export type AuthRecoveryAction =
  | "retry"
  | "reconnect"
  | "wait"
  | "contact_support"
  | "switch_mode";

export class AuthChallengeError extends Error {
  readonly code: AuthChallengeErrorCode;
  readonly retryAfterSeconds?: number;
  readonly recovery: AuthRecoveryAction;

  constructor(
    code: AuthChallengeErrorCode,
    message: string,
    recovery: AuthRecoveryAction,
    retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "AuthChallengeError";
    this.code = code;
    this.recovery = recovery;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface User {
  id: string;
  walletAddress: string;
  displayName: string;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string;
}

interface AuthContextType {
  user: User | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  /** Set when the database itself is unreachable or not yet installed. */
  error: string | null;
  signUp: (displayName: string) => Promise<void>;
  signIn: () => Promise<void>;
  signOut: () => void;
  updateProfile: (updates: Partial<Pick<User, "displayName">>) => Promise<void>;
  /** Re-reads the profile from the database and checks for session refresh if near expiry. */
  refresh: () => Promise<void>;
  /** Explicitly triggers a silent session renewal if the session is nearing expiry. */
  renewSession: () => Promise<boolean>;
}

const AuthContext = createContext<AuthContextType | null>(null);
AuthContext.displayName = "AuthContext";

// ─── Profile cache (per wallet) ───────────────────────────────────────────────
// Keyed by wallet so switching wallets can never show the previous wallet's
// name while the new profile loads.

function cacheKey(walletAddress: string) {
  return `${LS_USER}:${walletAddress}`;
}

function saveUserToCache(user: User) {
  try {
    if (user.walletAddress) {
      localStorage.setItem(cacheKey(user.walletAddress), JSON.stringify(user));
    }
  } catch {}
}

function loadUserFromCache(walletAddress?: string | null): User | null {
  try {
    const key = walletAddress ?? localStorage.getItem(LS_PUBLIC_KEY);
    if (!key) return null;
    const raw = localStorage.getItem(cacheKey(key));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as User;
    // Guard against a cache entry written under a different wallet.
    return parsed?.walletAddress === key ? parsed : null;
  } catch {
    return null;
  }
}

function clearUserCache(walletAddress?: string | null) {
  try {
    const key = walletAddress ?? localStorage.getItem(LS_PUBLIC_KEY);
    if (key) localStorage.removeItem(cacheKey(key));
  } catch {}
}

// ─── Wallet challenge / response ──────────────────────────────────────────────

interface VerifyResult {
  token: string | null;
  user: User | null;
  needsSignUp?: boolean;
}

function parseRetryAfterSeconds(
  res: Response,
  body: Record<string, unknown>,
): number | undefined {
  if (
    typeof body.retryAfterSeconds === "number" &&
    Number.isFinite(body.retryAfterSeconds) &&
    body.retryAfterSeconds > 0
  ) {
    return Math.ceil(body.retryAfterSeconds);
  }
  const header = res.headers?.get?.("Retry-After");
  if (!header) return undefined;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) {
    const parsed = Number(trimmed);
    return parsed > 0 ? parsed : undefined;
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isFinite(timestamp)) {
    const delta = Math.ceil((timestamp - Date.now()) / 1000);
    return delta > 0 ? delta : 1;
  }
  return undefined;
}

function classifyChallengeHttpFailure(
  status: number,
  body: Record<string, unknown>,
  retryAfterSeconds?: number,
): AuthChallengeError {
  const code = typeof body.code === "string" ? body.code : "";
  if (code === "AUTH_NOT_CONFIGURED") {
    return new AuthChallengeError(
      "SERVER_NOT_CONFIGURED",
      "Wallet sign-in is unavailable because authentication is not configured on this server.",
      "contact_support",
    );
  }
  if (status === 429 || code === "RATE_LIMITED") {
    return new AuthChallengeError(
      "RATE_LIMITED",
      "Too many verification requests. Wait until the timer ends before trying again.",
      "wait",
      retryAfterSeconds,
    );
  }
  if (
    status === 503 ||
    code === "RATE_LIMITER_UNAVAILABLE" ||
    code === "CHALLENGE_UNAVAILABLE"
  ) {
    return new AuthChallengeError(
      "SERVICE_UNAVAILABLE",
      "The verification service is temporarily unavailable. Please try again shortly.",
      retryAfterSeconds ? "wait" : "retry",
      retryAfterSeconds,
    );
  }
  if (status === 400 || code === "INVALID_WALLET_ADDRESS") {
    return new AuthChallengeError(
      "WALLET_MISMATCH",
      "The connected wallet address could not be verified. Reconnect your wallet and try again.",
      "reconnect",
    );
  }
  return new AuthChallengeError(
    "SERVICE_UNAVAILABLE",
    "Could not start wallet verification. Please try again.",
    "retry",
  );
}

function classifyWalletSigningError(err: unknown): AuthChallengeError {
  if (err instanceof AuthChallengeError) return err;
  const errObj = typeof err === "object" && err !== null ? (err as Record<string, unknown>) : null;
  const rawMessage = err instanceof Error ? err.message : String(err ?? "");
  const rawCode = errObj?.code;

  if (/active wallet address changed|account changed|mismatch/i.test(rawMessage)) {
    return new AuthChallengeError(
      "WALLET_MISMATCH",
      "The active wallet changed before signing. Reconnect the intended wallet and try again.",
      "reconnect",
    );
  }
  if (
    /reject|declin|cancel|denied|abort|refused/i.test(rawMessage) ||
    rawCode === 4001 ||
    rawCode === -1
  ) {
    return new AuthChallengeError(
      "SIGNATURE_DECLINED",
      "Signature request was declined in your wallet. Approve the signature to continue — no account changes were made.",
      "retry",
    );
  }
  return new AuthChallengeError(
    "SIGNING_FAILED",
    "Your wallet could not complete the signature request. Reconnect your wallet or try again.",
    "reconnect",
  );
}

/**
 * Runs the full wallet handshake: fetch a challenge, have the wallet sign it,
 * and exchange the signature for a session.
 *
 * When `displayName` is supplied the server also creates the profile, so
 * sign-up completes in this single exchange rather than in a follow-up insert
 * that could fail on its own and leave a token without an account behind it.
 */
async function authenticateWallet(
  publicKey: string,
  displayName: string | undefined,
  isStale: () => boolean,
): Promise<VerifyResult> {
  const staleWalletError = () =>
    new AuthChallengeError(
      "WALLET_MISMATCH",
      "The connected wallet changed before verification finished. Try again with the active wallet.",
      "reconnect",
    );

  let challengeRes: Response;
  try {
    challengeRes = await fetch(
      `/api/auth/challenge?address=${encodeURIComponent(publicKey)}`,
      { cache: "no-store" },
    );
  } catch {
    if (isStale()) throw staleWalletError();
    throw new AuthChallengeError(
      "NETWORK_ERROR",
      "Could not reach the authentication server. Check your internet connection and try again.",
      "retry",
    );
  }

  if (isStale()) throw staleWalletError();

  if (!challengeRes.ok) {
    const err = (await challengeRes.json().catch(() => ({}))) as Record<string, unknown>;
    if (isStale()) throw staleWalletError();
    const retryAfter = parseRetryAfterSeconds(challengeRes, err);
    throw classifyChallengeHttpFailure(challengeRes.status, err, retryAfter);
  }

  const challenge = await challengeRes.json();

  let signedXdr: string;
  try {
    const { signXDR } = await import("@/lib/freighter");
    signedXdr = await signXDR(challenge.xdr, NETWORK_PASSPHRASE, publicKey);
  } catch (err) {
    if (isStale()) throw staleWalletError();
    throw classifyWalletSigningError(err);
  }

  if (isStale()) throw staleWalletError();

  let verifyRes: Response;
  try {
    verifyRes = await fetch("/api/auth/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        address: publicKey,
        signedXdr,
        nonce: challenge.nonce,
        expiration: challenge.expiration,
        signature: challenge.signature,
        ...(displayName ? { displayName } : {}),
      }),
    });
  } catch {
    if (isStale()) throw staleWalletError();
    throw new AuthChallengeError(
      "NETWORK_ERROR",
      "Could not reach the authentication server to verify your signature. Check your connection and try again.",
      "retry",
    );
  }

  if (isStale()) throw staleWalletError();

  const payload = (await verifyRes.json().catch(() => ({}))) as Record<string, any>;

  if (!verifyRes.ok) {
    if (payload?.needsSignUp) {
      return { token: null, user: null, needsSignUp: true };
    }
    const retryAfter = parseRetryAfterSeconds(verifyRes, payload);
    if (verifyRes.status === 429 || payload?.code === "RATE_LIMITED") {
      throw new AuthChallengeError(
        "RATE_LIMITED",
        "Too many verification attempts. Please wait before trying again.",
        "wait",
        retryAfter,
      );
    }
    if (payload?.code === "AUTH_NOT_CONFIGURED") {
      throw new AuthChallengeError(
        "SERVER_NOT_CONFIGURED",
        "Wallet sign-in is unavailable because authentication is not configured on this server.",
        "contact_support",
      );
    }
    const rawMsg = typeof payload?.error === "string" ? payload.error : "";
    if (
      verifyRes.status === 409 ||
      /already registered|sign in instead|23505/i.test(rawMsg)
    ) {
      throw new AuthChallengeError(
        "ACCOUNT_EXISTS",
        "This wallet already has an account. Please sign in.",
        "switch_mode",
      );
    }
    if (verifyRes.status >= 500) {
      throw new AuthChallengeError(
        "SERVICE_UNAVAILABLE",
        "Verification service is temporarily unavailable. Please try again.",
        "retry",
        retryAfter,
      );
    }
    throw new AuthChallengeError(
      "SIGNING_FAILED",
      "Wallet signature verification failed. Please try signing again.",
      "retry",
    );
  }

  return { token: payload.token ?? null, user: payload.user ?? null };
}

// ─── Provider ─────────────────────────────────────────────────────────────────

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const { publicKey, isConnected, isHydrated } = useWalletContext();
  const token = useAccessToken();

  const [user, setUser] = useState<User | null>(() =>
    typeof window !== "undefined" ? loadUserFromCache() : null
  );
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Identifies the in-flight load, so a slow response for a wallet the user has
  // already switched away from is discarded instead of overwriting state.
  const loadIdRef = useRef(0);
  const authAttemptRef = useRef(0);
  const activeWalletRef = useRef<string | null>(publicKey);
  activeWalletRef.current = publicKey;
  const previousWalletRef = useRef<string | null>(null);

  useEffect(() => {
    const previousWallet = previousWalletRef.current;
    if (previousWallet !== publicKey) {
      // Invalidate any in-flight wallet challenge/verify attempt from a previous wallet.
      authAttemptRef.current++;
    }
    if (previousWallet && previousWallet !== publicKey) {
      clearWalletReadOnlyCache(previousWallet);
      clearUserCache(previousWallet);
    }
    previousWalletRef.current = publicKey;
  }, [publicKey]);

  const isAuthenticated = Boolean(user) && isConnected && Boolean(token);

  const loadProfile = useCallback(
    async (walletAddress: string) => {
      const loadId = ++loadIdRef.current;
      const isStale = () => loadId !== loadIdRef.current;

      if (!isSupabaseConfigured()) {
        if (!isStale()) {
          setError(
            "Supabase is not configured. Add NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY to .env.local."
          );
          setIsLoading(false);
        }
        return;
      }

      try {
        const profile = await fetchUserByWallet(walletAddress);
        if (isStale()) return;

        if (profile) {
          setUser(profile);
          saveUserToCache(profile);
          setError(null);
        } else {
          // Authenticated, but the profile row is gone — treat as signed out
          // rather than showing a stale cached name.
          setUser(null);
          clearUserCache(walletAddress);
          clearSession();
        }
      } catch (err) {
        if (isStale()) return;
        // The wallet is verified and the profile is cached; a database hiccup
        // should not eject the user, so keep the cached profile and surface
        // the problem instead.
        const message =
          err instanceof DatabaseError || err instanceof Error
            ? err.message
            : "Could not reach the database.";
        setError(message);

        const cached = loadUserFromCache(walletAddress);
        if (cached) setUser(cached);
      } finally {
        if (!isStale()) setIsLoading(false);
      }
    },
    []
  );

  // ── Keep the profile in step with the wallet + session ────────────────────
  // Depends on `token`, so the moment sign-up or sign-in mints one this re-runs
  // and the profile loads. The old implementation read the token straight out
  // of localStorage, so nothing re-rendered when it appeared and the app stayed
  // on empty data until a manual reload.

  useEffect(() => {
    if (!isHydrated) return;

    if (!publicKey) {
      loadIdRef.current++;
      setUser(null);
      setError(null);
      setIsLoading(false);
      return;
    }

    if (!token) {
      // Wallet connected but not signed in yet.
      loadIdRef.current++;
      setUser(null);
      setIsLoading(false);
      return;
    }

    if (getSessionWallet() !== publicKey) {
      // The session belongs to a different wallet — drop it and require a
      // fresh signature rather than showing another wallet's data.
      loadIdRef.current++;
      clearSession();
      setUser(null);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    void loadProfile(publicKey);
  }, [publicKey, token, isHydrated, loadProfile]);

  // ── Silent session renewal ────────────────────────────────────────────────
  // Periodically and on tab focus, silently renews unexpired sessions nearing expiry
  // so users aren't abruptly signed out after 24 hours while using the app.
  useEffect(() => {
    if (!token || !publicKey) return;

    const checkAndRenew = async () => {
      const claims = decodeClaims(token);
      if (claims && isExpiringSoon(claims)) {
        await refreshSession();
      }
    };

    void checkAndRenew();

    const interval = setInterval(() => {
      void checkAndRenew();
    }, 5 * 60 * 1000);

    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        void checkAndRenew();
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }

    return () => {
      clearInterval(interval);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, [token, publicKey]);


  // ── Sign up ───────────────────────────────────────────────────────────────

  const signUp = useCallback(
    async (displayName: string) => {
      if (!publicKey) {
        throw new AuthChallengeError(
          "WALLET_MISMATCH",
          "Connect your wallet first.",
          "reconnect",
        );
      }

      const name = displayName?.trim();
      if (!name) throw new Error("Display name is required");

      const expectedWallet = publicKey;
      const attemptId = ++authAttemptRef.current;
      const isStale = () =>
        authAttemptRef.current !== attemptId || activeWalletRef.current !== expectedWallet;

      const result = await authenticateWallet(expectedWallet, name, isStale);

      if (isStale()) {
        throw new AuthChallengeError(
          "WALLET_MISMATCH",
          "The connected wallet changed before sign-up finished. Try again with the active wallet.",
          "reconnect",
        );
      }

      if (!result.token || !result.user || result.user.walletAddress !== expectedWallet) {
        throw new AuthChallengeError(
          "SERVICE_UNAVAILABLE",
          "Sign up did not complete. Please try again.",
          "retry",
        );
      }

      setSession(result.token);
      setUser(result.user);
      saveUserToCache(result.user);
      setError(null);
      setIsLoading(false);
    },
    [publicKey]
  );

  // ── Sign in ───────────────────────────────────────────────────────────────

  const signIn = useCallback(async () => {
    if (!publicKey) {
      throw new AuthChallengeError(
        "WALLET_MISMATCH",
        "Connect your wallet first.",
        "reconnect",
      );
    }

    const expectedWallet = publicKey;
    const attemptId = ++authAttemptRef.current;
    const isStale = () =>
      authAttemptRef.current !== attemptId || activeWalletRef.current !== expectedWallet;

    const result = await authenticateWallet(expectedWallet, undefined, isStale);

    if (isStale()) {
      throw new AuthChallengeError(
        "WALLET_MISMATCH",
        "The connected wallet changed before sign-in finished. Try again with the active wallet.",
        "reconnect",
      );
    }

    if (result.needsSignUp) {
      throw new AuthChallengeError(
        "ACCOUNT_NOT_FOUND",
        "No account found for this wallet. Please sign up first.",
        "switch_mode",
      );
    }
    if (!result.token || !result.user || result.user.walletAddress !== expectedWallet) {
      throw new AuthChallengeError(
        "SERVICE_UNAVAILABLE",
        "Sign in did not complete. Please try again.",
        "retry",
      );
    }

    setSession(result.token);
    setUser(result.user);
    saveUserToCache(result.user);
    setError(null);
    setIsLoading(false);
  }, [publicKey]);

  // ── Sign out ──────────────────────────────────────────────────────────────

  const signOut = useCallback(() => {
    loadIdRef.current++;
    setUser(null);
    setError(null);
    clearUserCache(publicKey);
    if (publicKey) clearWalletReadOnlyCache(publicKey);
    // Drops the session and tears down every open Realtime channel, so the
    // next wallet does not inherit subscriptions opened for this one.
    resetSupabaseClient();
  }, [publicKey]);

  // ── Update profile ────────────────────────────────────────────────────────

  const updateProfile = useCallback(
    async (updates: Partial<Pick<User, "displayName">>) => {
      if (!publicKey || !user) throw new Error("Not authenticated");

      const displayName = updates.displayName?.trim();
      if (!displayName) throw new Error("Display name is required");
      if (displayName === user.displayName) return;

      const updated = await updateUserDisplayName(publicKey, displayName);
      setUser(updated);
      saveUserToCache(updated);
    },
    [publicKey, user]
  );

  const renewSession = useCallback(async (): Promise<boolean> => {
    if (!token) return false;
    const res = await refreshSession();
    return Boolean(res);
  }, [token]);

  const refresh = useCallback(async () => {
    if (!publicKey || !token) return;
    const claims = decodeClaims(token);
    if (claims && isExpiringSoon(claims)) {
      await refreshSession();
    }
    await loadProfile(publicKey);
  }, [publicKey, token, loadProfile]);

  const value: AuthContextType = {
    user,
    isLoading,
    isAuthenticated,
    error,
    signUp,
    signIn,
    signOut,
    updateProfile,
    refresh,
    renewSession,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within AuthProvider");
  }
  return ctx;
}
