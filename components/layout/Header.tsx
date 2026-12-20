"use client";

import React, { useState, useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { motion, AnimatePresence } from "framer-motion";
import { Menu, X, LogOut, User, LayoutDashboard, Receipt, Map, ChevronDown, Copy, BarChart2, Code, Shield, HelpCircle, Activity } from "lucide-react";
import { useWallet } from "@/hooks/useWallet";
import { useAuth } from "@/context/AuthContext";
import { cn, formatAddress, copyToClipboard } from "@/lib/utils";
import { StellarStarLogo } from "@/components/ui/Logo";
import { useToast } from "@/components/ui/Toast";
import { useLocale, type Locale } from "@/context/LocaleContext";

export default function Header() {
  const [isScrolled, setIsScrolled] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const userMenuRef = useRef<HTMLDivElement>(null);
  const { publicKey, disconnect } = useWallet();
  const { user, isAuthenticated, signOut } = useAuth();
  const { error: toastError } = useToast();
  const { locale, setLocale, t } = useLocale();

  const pathname = usePathname();
  const menuButton = useRef<HTMLButtonElement>(null);

  const closeMobileMenu = () => {
    setMobileOpen(false);
    menuButton.current?.focus();
  };

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMobileMenu();
    };
    const desktop = window.matchMedia("(min-width: 1280px)");
    const onResize = () => {
      if (desktop.matches) setMobileOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    desktop.addEventListener("change", onResize);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      desktop.removeEventListener("change", onResize);
    };
  }, [mobileOpen]);

  const navLinks = [
    { label: t("nav.tripsView"), href: "/trips-view", description: t("guide.browse") },
    { label: t("trips.myTrips"), href: "/trips", description: t("guide.organize") },
    // Anchor links must target the home page when the header is rendered on a subpage.
    { label: t("nav.features"), href: "/#features" },
    { label: t("nav.howItWorks"), href: "/#how-it-works" },
    { label: t("nav.pricing"), href: "/#pricing" },
  ];

  const handleSignOut = () => {
    signOut();
    disconnect();
    setUserMenuOpen(false);
    if (mobileOpen) closeMobileMenu();
  };

  const copyAddress = async () => {
    if (!publicKey) return;
    const ok = await copyToClipboard(publicKey);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } else {
      toastError(
        "Copy unavailable",
        t("nav.copyUnavailable")
      );
    }
  };

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    const onScroll = () => setIsScrolled(window.scrollY > 16);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <>
      <motion.header
        initial={false}
        className={cn(
          "fixed top-0 left-0 right-0 z-50 transition-all duration-300",
          isScrolled
            ? "top-3 mx-4 sm:mx-6 lg:mx-8"
            : "top-0 mx-0"
        )}
      >
        <div
          className={cn(
            "transition-all duration-300",
            isScrolled
              ? "bg-white/90 backdrop-blur-xl border border-[#E5E5E5] rounded-2xl shadow-[0_4px_32px_-8px_rgba(0,0,0,0.12)]"
              : "bg-white/80 backdrop-blur-sm border-b border-[#E5E5E5]/60"
          )}
        >
          <div className="max-w-7xl mx-auto px-5 sm:px-6 lg:px-8">
            <div className="flex items-center justify-between h-16">
              {/* Logo */}
              <Link href="/" className="group" aria-label="Stellar-star home">
                <StellarStarLogo
                  size="md"
                  className="group-hover:opacity-90 transition-opacity duration-150"
                />
              </Link>

              {/* Desktop Nav */}
              <nav className="hidden xl:flex items-center gap-1">
                {navLinks.map((link) => (
                  <Link
                    key={link.href}
                    aria-current={pathname === link.href ? "page" : undefined}
                    title={link.description}
                    href={link.href}
                    className="px-2 py-2 text-sm font-medium text-[#555] hover:text-[#0F0F14] rounded-xl hover:bg-black/5 aria-[current=page]:bg-teal-100 aria-[current=page]:text-teal-900 transition-all duration-150"
                  >
                    {link.label}
                  </Link>
                ))}
              </nav>

              {/* Desktop CTA */}
              <div className="hidden xl:flex items-center gap-3">
                <select
                  value={locale}
                  onChange={(e) => setLocale(e.target.value as Locale)}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-black/5 hover:bg-black/10 rounded-xl transition-all duration-150 text-sm font-semibold text-[#0F0F14] border-0 cursor-pointer focus:ring-2 focus:ring-[#2DD4BF]"
                  aria-label="Select Locale"
                  id="locale-selector"
                >
                  <option value="en-US">🇺🇸 EN</option>
                  <option value="de-DE">🇩🇪 DE</option>
                  <option value="hi-IN">🇮🇳 HI</option>
                  <option value="ja-JP">🇯🇵 JA</option>
                  <option value="ar-SA">🇸🇦 AR</option>
                  <option value="qps-ploc">🔤 PLOC</option>
                </select>
                {isAuthenticated ? (
                  <div ref={userMenuRef} className="relative">
                    {/* Trigger button */}
                    <button
                      onClick={() => setUserMenuOpen(!userMenuOpen)}
                      className="flex items-center gap-2 px-3 py-1.5 bg-black/5 hover:bg-black/10 rounded-xl transition-all duration-150"
                    >
                      <div className="w-7 h-7 rounded-lg bg-[#2DD4BF] flex items-center justify-center">
                        <User size={14} className="text-[#0F0F14]" />
                      </div>
                      <span className="max-w-36 truncate text-sm font-semibold text-[#0F0F14]">
                        {user?.displayName || (publicKey ? formatAddress(publicKey, 4) : '')}
                      </span>
                      <ChevronDown
                        size={14}
                        className={cn("text-[#888] transition-transform duration-200", userMenuOpen && "rotate-180")}
                      />
                    </button>

                    {/* Dropdown */}
                    <AnimatePresence>
                      {userMenuOpen && (
                        <motion.div
                          initial={{ opacity: 0, scale: 0.96, y: -6 }}
                          animate={{ opacity: 1, scale: 1, y: 0 }}
                          exit={{ opacity: 0, scale: 0.96, y: -6 }}
                          transition={{ duration: 0.15, ease: "easeOut" }}
                          className="absolute right-0 rtl:right-auto rtl:left-0 mt-2 w-60 bg-white border border-[#E5E5E5] rounded-2xl shadow-[0_8px_40px_-8px_rgba(0,0,0,0.18)] overflow-hidden z-50"
                        >
                          {/* Wallet address */}
                          <div className="px-4 pt-4 pb-3 border-b border-[#F0F0F0]">
                            <p className="text-xs font-semibold text-[#888] uppercase tracking-wider mb-1.5">{t("nav.wallet")}</p>
                            <button
                              onClick={copyAddress}
                              className="w-full flex items-center gap-2 px-2.5 py-1.5 bg-[#F6F6F6] hover:bg-[#EDEDED] rounded-lg transition-all group"
                            >
                              <span className="text-xs font-mono text-[#0F0F14] truncate flex-1 text-left rtl:text-right">
                                {publicKey ? formatAddress(publicKey, 8) : ''}
                              </span>
                              <Copy size={12} className="text-[#888] group-hover:text-[#0F0F14] shrink-0" />
                            </button>
                            {copied && <p className="text-xs text-[#134E4A] mt-1 text-center">{t("nav.copied")}</p>}
                          </div>

                          {/* Navigation links */}
                          <div className="px-2 py-2">
                            <Link
                              href="/dashboard"
                              onClick={() => setUserMenuOpen(false)}
                              className="flex items-center gap-3 px-3 py-2.5 text-sm font-medium text-[#0F0F14] hover:bg-[#F6F6F6] rounded-xl transition-all"
                            >
                              <LayoutDashboard size={16} className="text-[#555]" />
                              {t("nav.dashboard")}
                            </Link>
                            <Link
                              href="/expenses"
                              onClick={() => setUserMenuOpen(false)}
                              className="flex items-center gap-3 px-3 py-2.5 text-sm font-medium text-[#0F0F14] hover:bg-[#F6F6F6] rounded-xl transition-all"
                            >
                              <Receipt size={16} className="text-[#555]" />
                              {t("nav.expenses")}
                            </Link>
                            <Link
                              href="/trips"
                              onClick={() => setUserMenuOpen(false)}
                              className="flex items-center gap-3 px-3 py-2.5 text-sm font-medium text-[#0F0F14] hover:bg-[#F6F6F6] rounded-xl transition-all"
                            >
                              <Map size={16} className="text-[#555]" />
                              {t("trips.myTrips")}
                            </Link>
                            <Link
                              href="/analytics"
                              onClick={() => setUserMenuOpen(false)}
                              className="flex items-center gap-3 px-3 py-2.5 text-sm font-medium text-[#0F0F14] hover:bg-[#F6F6F6] rounded-xl transition-all"
                            >
                              <BarChart2 size={16} className="text-[#555]" />
                              Analytics
                            </Link>
                            <Link
                              href="/developer"
                              onClick={() => setUserMenuOpen(false)}
                              className="flex items-center gap-3 px-3 py-2.5 text-sm font-medium text-[#0F0F14] hover:bg-[#F6F6F6] rounded-xl transition-all"
                            >
                              <Code size={16} className="text-[#555]" />
                              Developer API
                            </Link>
                            <Link
                              href="/privacy"
                              onClick={() => setUserMenuOpen(false)}
                              className="flex items-center gap-3 px-3 py-2.5 text-sm font-medium text-[#0F0F14] hover:bg-[#F6F6F6] rounded-xl transition-all"
                            >
                              <Shield size={16} className="text-[#555]" />
                              Privacy & Data
                            </Link>
                            <Link
                              href="/support"
                              onClick={() => setUserMenuOpen(false)}
                              className="flex items-center gap-3 px-3 py-2.5 text-sm font-medium text-[#0F0F14] hover:bg-[#F6F6F6] rounded-xl transition-all"
                            >
                              <HelpCircle size={16} className="text-[#555]" />
                              Support Console
                            </Link>
                            <Link
                              href="/reconciliation"
                              onClick={() => setUserMenuOpen(false)}
                              className="flex items-center gap-3 px-3 py-2.5 text-sm font-medium text-[#0F0F14] hover:bg-[#F6F6F6] rounded-xl transition-all"
                            >
                              <Activity size={16} className="text-[#555]" />
                              Reconciliation
                            </Link>
                          </div>

                          {/* Logout */}
                          <div className="px-2 pb-2 border-t border-[#F0F0F0] pt-1">
                            <button
                              onClick={handleSignOut}
                              className="w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium text-[#FF6B6B] hover:bg-[#FF6B6B]/8 rounded-xl transition-all"
                            >
                              <LogOut size={16} />
                              {t("nav.signOut")}
                            </button>
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                ) : (
                  <Link
                    href="/auth"
                    className="px-4 py-2 text-sm font-semibold text-white bg-[#0F0F14] hover:bg-[#333] rounded-xl transition-all"
                  >
                    {t("nav.signIn")}
                  </Link>
                )}
              </div>

              {/* Mobile Hamburger */}
              <button
                ref={menuButton}
                aria-expanded={mobileOpen}
                aria-controls={mobileOpen ? "mobile-navigation" : undefined}
                onClick={() => setMobileOpen(!mobileOpen)}
                className="xl:hidden flex items-center justify-center w-9 h-9 rounded-xl hover:bg-black/5 transition-all"
                aria-label="Toggle menu"
              >
                {mobileOpen ? (
                  <X size={20} className="text-[#0F0F14]" />
                ) : (
                  <Menu size={20} className="text-[#0F0F14]" />
                )}
              </button>
            </div>
          </div>
        </div>
      </motion.header>

      {/* Mobile Menu */}
      <AnimatePresence>
        {mobileOpen && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            id="mobile-navigation"
            className="xl:hidden max-h-[calc(100dvh-6rem)] overflow-y-auto fixed top-20 left-4 right-4 z-50 bg-white rounded-2xl border border-[#E5E5E5] shadow-[0_8px_40px_-8px_rgba(0,0,0,0.15)] p-4"
          >
            <nav className="flex flex-col gap-1 mb-4">
              {navLinks.map((link) => (
                <Link
                  key={link.href}
                  aria-current={pathname === link.href ? "page" : undefined}
                  href={link.href}
                  onClick={closeMobileMenu}
                  className="px-4 py-2.5 text-sm font-medium text-[#555] hover:text-[#0F0F14] rounded-xl hover:bg-black/5 aria-[current=page]:bg-teal-100 aria-[current=page]:text-teal-900 transition-all"
                >
                  {link.label}
                  {link.description && <span className="block text-xs font-normal">{link.description}</span>}
                </Link>
              ))}
            </nav>
            <div className="flex flex-col gap-2 pt-3 border-t border-[#E5E5E5]">
              <div className="flex items-center justify-between px-3 py-1.5 bg-black/5 rounded-xl mb-1">
                <span className="text-sm font-semibold text-[#0F0F14]">{t("nav.language")}</span>
                <select
                  value={locale}
                  onChange={(e) => setLocale(e.target.value as Locale)}
                  className="bg-transparent text-sm font-semibold text-[#0F0F14] border-0 cursor-pointer focus:ring-0 focus:outline-none"
                  aria-label="Select Locale"
                  id="mobile-locale-selector"
                >
                  <option value="en-US">🇺🇸 EN</option>
                  <option value="de-DE">🇩🇪 DE</option>
                  <option value="hi-IN">🇮🇳 HI</option>
                  <option value="ja-JP">🇯🇵 JA</option>
                  <option value="ar-SA">🇸🇦 AR</option>
                  <option value="qps-ploc">🔤 PLOC</option>
                </select>
              </div>
              {isAuthenticated ? (
                <>
                  {/* User info */}
                  <div className="flex items-center gap-3 px-3 py-2.5 bg-[#F6F6F6] rounded-xl">
                    <div className="w-8 h-8 rounded-lg bg-[#2DD4BF] flex items-center justify-center shrink-0">
                      <User size={14} className="text-[#0F0F14]" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-[#0F0F14] truncate">
                        {user?.displayName || (publicKey ? formatAddress(publicKey, 4) : '')}
                      </p>
                      <p className="text-xs text-[#888] font-mono truncate">
                        {publicKey ? formatAddress(publicKey, 8) : ''}
                      </p>
                    </div>
                  </div>
                  {/* Nav links */}
                  <Link
                    href="/dashboard"
                    onClick={closeMobileMenu}
                    className="flex items-center gap-3 px-3 py-2.5 text-sm font-medium text-[#0F0F14] hover:bg-black/5 rounded-xl transition-all"
                  >
                    <LayoutDashboard size={16} className="text-[#555]" />
                    {t("nav.dashboard")}
                  </Link>
                  <Link
                    href="/expenses"
                    onClick={closeMobileMenu}
                    className="flex items-center gap-3 px-3 py-2.5 text-sm font-medium text-[#0F0F14] hover:bg-black/5 rounded-xl transition-all"
                  >
                    <Receipt size={16} className="text-[#555]" />
                    {t("nav.expenses")}
                  </Link>
                  <Link
                    href="/analytics"
                    onClick={closeMobileMenu}
                    className="flex items-center gap-3 px-3 py-2.5 text-sm font-medium text-[#0F0F14] hover:bg-black/5 rounded-xl transition-all"
                  >
                    <BarChart2 size={16} className="text-[#555]" />
                    Analytics
                  </Link>
                  <Link
                    href="/developer"
                    onClick={closeMobileMenu}
                    className="flex items-center gap-3 px-3 py-2.5 text-sm font-medium text-[#0F0F14] hover:bg-black/5 rounded-xl transition-all"
                  >
                    <Code size={16} className="text-[#555]" />
                    Developer API
                  </Link>
                  <Link
                    href="/support"
                    onClick={closeMobileMenu}
                    className="flex items-center gap-3 px-3 py-2.5 text-sm font-medium text-[#0F0F14] hover:bg-black/5 rounded-xl transition-all"
                  >
                    <HelpCircle size={16} className="text-[#555]" />
                    Support Console
                  </Link>
                  <button
                    onClick={handleSignOut}
                    className="flex items-center gap-3 px-3 py-2.5 text-sm font-medium text-[#FF6B6B] hover:bg-[#FF6B6B]/8 rounded-xl transition-all w-full"
                  >
                    <LogOut size={16} />
                    {t("nav.signOut")}
                  </button>
                </>
              ) : (
                <Link
                  href="/auth"
                  onClick={closeMobileMenu}
                  className="px-4 py-3 text-sm font-semibold text-center text-white bg-[#0F0F14] hover:bg-[#333] rounded-xl transition-all w-full"
                >
                  {t("nav.signIn")}
                </Link>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
