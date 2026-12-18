"use client";

import React, { useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Wallet,
  ChevronDown,
  Copy,
  Check,
  RefreshCw,
  LogOut,
  ExternalLink,
  AlertCircle,
} from "lucide-react";
import { useWallet } from "@/hooks/useWallet";
import { useDemoMode, useDemoExit } from "@/components/auth/DevelopmentDemo";
import { Spinner } from "@/components/ui/Spinner";
import { formatAddress, formatXLM } from "@/lib/utils";
import { STELLAR_EXPLORER, networkLabel } from "@/lib/utils/constants";
import { cn } from "@/lib/utils";

// ─── Network badge colour ─────────────────────────────────────────────────────

function NetworkBadge({ network }: { network: string | null }) {
  const isMainnet = network === "PUBLIC";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-md",
        isMainnet
          ? "bg-blue-100 text-blue-600"
          : "bg-[#2DD4BF]/20 text-[#134E4A]"
      )}
    >
      <span
        className={cn(
          "w-1 h-1 rounded-full",
          isMainnet ? "bg-blue-600" : "bg-[#134E4A] animate-pulse"
        )}
      />
      {networkLabel(network)}
    </span>
  );
}

// ─── Dropdown menu ────────────────────────────────────────────────────────────

interface WalletDropdownProps {
  id: string;
  publicKey: string;
  balance: string | null;
  network: string | null;
  isLoadingBalance: boolean;
  demo?: boolean;
  onExitDemo?: (() => void) | null;
  onRefreshBalance: () => void;
  onDisconnect: () => void;
  onClose: () => void;
}

function WalletDropdown({
  id,
  publicKey,
  balance,
  network,
  isLoadingBalance,
  demo = false,
  onExitDemo,
  onRefreshBalance,
  onDisconnect,
  onClose,
}: WalletDropdownProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(publicKey).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  const explorerUrl = `${STELLAR_EXPLORER}/account/${publicKey}`;

  return (
    <motion.div
      id={id}
      role="region"
      aria-label="Connected wallet actions"
      initial={{ opacity: 0, y: -8, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -8, scale: 0.96 }}
      transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
      className="absolute right-0 top-full mt-2 w-72 bg-white rounded-2xl border border-[#E5E5E5] shadow-[0_8px_40px_-8px_rgba(0,0,0,0.15)] overflow-hidden z-[100]"
    >
      {/* Header */}
      <div className="px-4 py-3 bg-[#F6F6F6] border-b border-[#E5E5E5]">
        <div className="flex items-center justify-between mb-1.5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[#AAA]">
            {demo ? "Wallet Paused (Demo)" : "Connected Wallet"}
          </p>
          <NetworkBadge network={network} />
        </div>
        {demo && (
          <p className="mb-2 rounded-lg border border-teal-200 bg-teal-50 px-2.5 py-1.5 text-[11px] text-teal-950">
            Demo mode is active. Wallet signing and live actions are unavailable until you exit.
          </p>
        )}

        {/* Address row */}
        <div className="flex items-center gap-2">
          <p className="text-sm font-mono font-semibold text-[#0F0F14] flex-1 truncate">
            {formatAddress(publicKey, 8)}
          </p>
          <button
            onClick={handleCopy}
            className="flex items-center justify-center min-w-11 min-h-11 rounded-lg hover:bg-[#E5E5E5] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F766E]"
            aria-label={copied ? "Wallet address copied" : "Copy wallet address"}
          >
            {copied ? (
              <Check size={13} className="text-[#134E4A]" />
            ) : (
              <Copy size={13} className="text-[#888]" />
            )}
          </button>
          <a
            href={explorerUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center justify-center min-w-11 min-h-11 rounded-lg hover:bg-[#E5E5E5] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F766E]"
            aria-label="View wallet on Stellar Explorer (opens in a new tab)"
          >
            <ExternalLink size={13} className="text-[#888]" />
          </a>
        </div>
      </div>

      {/* Balance row */}
      <div className="px-4 py-3 border-b border-[#E5E5E5]">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-[11px] text-[#AAA] font-medium mb-0.5">
              XLM Balance
            </p>
            {isLoadingBalance ? (
              <Spinner size={14} className="text-[#2DD4BF]" />
            ) : (
              <p className="text-lg font-black text-[#0F0F14]">
                {balance ? `${formatXLM(balance)} XLM` : "-"}
              </p>
            )}
          </div>
          <button
            onClick={onRefreshBalance}
            disabled={demo || isLoadingBalance}
            className="flex items-center justify-center min-w-11 min-h-11 rounded-xl hover:bg-[#F0F0F0] transition-colors disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F766E]"
            aria-label="Refresh wallet balance"
          >
            <RefreshCw
              size={14}
              className={cn(
                "text-[#888]",
                isLoadingBalance && "animate-spin"
              )}
            />
          </button>
        </div>
      </div>

      {/* Actions */}
      <div className="p-2 space-y-1">
        {demo && onExitDemo && (
          <button
            type="button"
            onClick={() => {
              onClose();
              onExitDemo();
            }}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-bold text-teal-900 bg-teal-50 border border-teal-200 rounded-xl hover:bg-teal-100 transition-colors"
          >
            Exit demo to use real wallet
          </button>
        )}
        <button
          onClick={() => {
            onDisconnect();
            onClose();
          }}
          disabled={demo}
          className="w-full flex items-center gap-2.5 px-3 py-2 text-sm font-medium text-red-500 rounded-xl hover:bg-red-50 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <LogOut size={15} />
          Disconnect Wallet
        </button>
      </div>
    </motion.div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

interface ConnectWalletButtonProps {
  /** Compact mode for mobile menus - shows text only, no balance */
  compact?: boolean;
  className?: string;
}

export function ConnectWalletButton({
  compact = false,
  className,
}: ConnectWalletButtonProps) {
  const {
    publicKey,
    balance,
    network,
    isConnected,
    isConnecting,
    isLoadingBalance,
    error,
    connect,
    disconnect,
    refreshBalance,
    clearError,
  } = useWallet();

  const demo = useDemoMode();
  const exitDemo = useDemoExit();
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!dropdownOpen) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setDropdownOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [dropdownOpen]);

  // Close dropdown on outside click
  useEffect(() => {
    function handler(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    }
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  // ── Connected ──────────────────────────────────────────────────────────────

  if (isConnected && publicKey) {
    if (compact) {
      return (
        <div className={cn("flex flex-col gap-1.5", className)}>
          <div className="flex items-center gap-2 px-3 py-2 bg-[#F6F6F6] rounded-xl border border-[#E5E5E5]">
            <div className="w-2 h-2 rounded-full bg-[#2DD4BF] animate-pulse" />
            <span className="text-sm font-mono font-medium text-[#0F0F14] flex-1 truncate">
              {demo ? `Demo · ${formatAddress(publicKey, 6)}` : formatAddress(publicKey, 6)}
            </span>
            {balance && (
              <span className="text-xs font-semibold text-[#134E4A]">
                {formatXLM(balance)} XLM
              </span>
            )}
          </div>
          {demo ? (
            <div className="rounded-xl border border-teal-200 bg-teal-50 px-3 py-2 text-xs text-teal-950">
              <p className="mb-1.5">Wallet signing is paused while demo mode is active.</p>
              {exitDemo && (
                <button
                  type="button"
                  onClick={exitDemo}
                  className="font-bold text-teal-900 underline"
                >
                  Exit demo
                </button>
              )}
            </div>
          ) : (
            <button
              onClick={disconnect}
              className="w-full px-3 py-2 text-sm font-medium text-red-500 rounded-xl border border-red-100 hover:bg-red-50 transition-colors text-left flex items-center gap-2"
            >
              <LogOut size={14} />
              Disconnect
            </button>
          )}
        </div>
      );
    }

    return (
      <div ref={ref} className={cn("relative", className)}>
        <button
          ref={triggerRef}
          onClick={() => setDropdownOpen((prev) => !prev)}
          aria-label={
            demo
              ? `Demo mode wallet paused ${formatAddress(publicKey, 5)}${dropdownOpen ? ", close wallet menu" : ", open wallet menu"}`
              : `Connected wallet ${formatAddress(publicKey, 5)}${dropdownOpen ? ", close wallet menu" : ", open wallet menu"}`
          }
          aria-expanded={dropdownOpen}
          aria-controls={dropdownOpen ? "connected-wallet-menu" : undefined}
          className={cn(
            "inline-flex items-center gap-2 pl-1 pr-2 sm:pr-3 py-1.5 rounded-xl border transition-all duration-200 max-w-[180px] sm:max-w-none",
            "bg-white border-[#E5E5E5] hover:border-[#2DD4BF]/60 hover:shadow-[0_2px_12px_-2px_rgba(185,255,102,0.3)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#0F766E]"
          )}
        >
          {/* Avatar dot */}
          <div className="w-7 h-7 rounded-lg bg-[#2DD4BF] flex items-center justify-center">
            <Wallet size={13} className="text-[#0F0F14]" />
          </div>

          {/* Address */}
          <div className="hidden sm:block text-left">
            <p className="text-[11px] text-[#AAA] leading-none mb-0.5">
              {demo ? "Demo · Paused" : "Connected"}
            </p>
            <p className="text-xs font-mono font-semibold text-[#0F0F14] leading-none">
              {formatAddress(publicKey, 5)}
            </p>
          </div>

          <span className="sm:hidden inline-flex items-center w-2 h-2 rounded-full bg-[#134E4A]" />

          {/* Balance pill */}
          {!isLoadingBalance && balance && (
            <span className="hidden sm:flex items-center text-[11px] font-bold text-[#134E4A] bg-[#2DD4BF]/15 px-2 py-0.5 rounded-lg">
              {formatXLM(balance)} XLM
            </span>
          )}
          {isLoadingBalance && (
            <Spinner size={12} className="text-[#2DD4BF]" />
          )}

          <ChevronDown
            size={13}
            className={cn(
              "text-[#AAA] transition-transform duration-200 shrink-0",
              dropdownOpen && "rotate-180"
            )}
          />
        </button>

        <AnimatePresence>
          {dropdownOpen && (
            <WalletDropdown
              id="connected-wallet-menu"
              publicKey={publicKey}
              balance={balance}
              network={network}
              isLoadingBalance={isLoadingBalance}
              demo={demo}
              onExitDemo={exitDemo}
              onRefreshBalance={refreshBalance}
              onDisconnect={disconnect}
              onClose={() => setDropdownOpen(false)}
            />
          )}
        </AnimatePresence>
      </div>
    );
  }

  if (demo) {
    if (compact) {
      return (
        <div className={cn("rounded-xl border border-teal-200 bg-teal-50 px-3 py-2 text-xs text-teal-950", className)}>
          <p className="font-semibold">Demo mode active</p>
          <p className="mt-0.5 text-[11px] text-teal-900">
            Wallet connection requires a real account.
          </p>
          {exitDemo && (
            <button
              type="button"
              onClick={exitDemo}
              className="mt-1.5 font-bold text-teal-900 underline"
            >
              Exit demo
            </button>
          )}
        </div>
      );
    }

    return (
      <div ref={ref} className={cn("relative", className)}>
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setDropdownOpen((prev) => !prev)}
          aria-expanded={dropdownOpen}
          aria-label="Demo mode wallet status"
          className="inline-flex items-center gap-2 px-3 sm:px-4 py-2 rounded-xl border border-teal-300 bg-teal-50 text-xs sm:text-sm font-semibold text-teal-950 hover:bg-teal-100 transition-colors"
        >
          <Wallet size={14} />
          <span>Demo mode</span>
          <ChevronDown
            size={13}
            className={cn("transition-transform duration-200", dropdownOpen && "rotate-180")}
          />
        </button>
        {dropdownOpen && (
          <div
            role="region"
            aria-label="Demo mode wallet notice"
            className="absolute right-0 top-full mt-2 w-64 rounded-2xl border border-teal-200 bg-white p-3.5 text-xs text-[#0F0F14] shadow-lg z-[100]"
          >
            <p className="font-bold text-teal-950">Wallet connection disabled in demo</p>
            <p className="mt-1 text-[#555]">
              Exit demo mode to connect a Stellar wallet and sign real transactions.
            </p>
            {exitDemo && (
              <button
                type="button"
                onClick={() => {
                  setDropdownOpen(false);
                  exitDemo();
                }}
                className="mt-2.5 w-full rounded-xl bg-teal-950 px-3 py-2 font-bold text-white hover:bg-teal-900"
              >
                Exit demo
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  // ── Error state ────────────────────────────────────────────────────────────

  if (error) {
    return (
      <div className={cn("flex items-center gap-2", className)}>
        <span role="alert" className="text-xs text-red-700 max-w-[160px]">{error}</span>
        <button
          onClick={() => { clearError(); connect(); }}
          className="text-xs font-semibold text-[#0F0F14] underline"
        >
          Retry
        </button>
      </div>
    );
  }

  // ── Default: connect button ────────────────────────────────────────────────

  return (
    <button
      onClick={connect}
      disabled={isConnecting}
      aria-label={isConnecting ? "Connecting wallet" : "Connect wallet"}
      className={cn(
        "inline-flex items-center gap-2 px-3 sm:px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-all duration-200",
        "bg-[#2DD4BF] text-[#0F0F14] hover:shadow-[0_4px_16px_-4px_rgba(185,255,102,0.6)] active:scale-95",
        "disabled:opacity-60 disabled:cursor-not-allowed disabled:active:scale-100",
        className
      )}
    >
      {isConnecting ? (
        <>
          <Spinner size={15} className="text-[#0F0F14]" />
          Connecting...
        </>
      ) : (
        <>
          <Wallet size={15} />
          Connect Wallet
        </>
      )}
    </button>
  );
}
