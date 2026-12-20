"use client";

import { useLocale } from "@/context/LocaleContext";
import Link from "next/link";
import { Zap } from "lucide-react";
import { ConnectWalletButton } from "@/components/wallet/ConnectWalletButton";

export function DashboardNav() {
  const { t } = useLocale();
  return (
    <nav className="sticky top-0 z-40 flex flex-wrap gap-2 items-center justify-between px-4 sm:px-6 py-3 border-b border-[#E5E5E5] bg-white/90 backdrop-blur-xl">
      <Link href="/" className="flex items-center gap-2">
        <div className="w-8 h-8 rounded-xl bg-[#2DD4BF] flex items-center justify-center">
          <Zap size={15} className="text-[#0F0F14] fill-[#0F0F14]" />
        </div>
        <span className="text-lg font-black tracking-tight text-[#0F0F14]">
          Stellar<span className="text-[#2DD4BF]">-star</span>
        </span>
      </Link>
      <div className="order-last flex w-full flex-wrap justify-center gap-1 lg:order-none lg:w-auto">
        {[
          { href: "/expenses", label: t("nav.expenses") },
          { href: "/trips-view", label: t("nav.tripsView"), description: t("guide.browse") },
          { href: "/trips", label: t("trips.myTrips"), description: t("guide.organize") },
        ].map(({ href, label, description }) => (
          <Link key={href} href={href} title={description}
            className="rounded-xl px-2 py-1.5 text-sm font-medium text-[#555] transition hover:bg-black/5 hover:text-[#0F0F14]">
            {label}
          </Link>
        ))}
      </div>
      <ConnectWalletButton />
    </nav>
  );
}
