import type { Metadata, Viewport } from "next";
import { publicEnv } from "@/lib/config/publicEnv";
import { Poppins } from "next/font/google";
import "./globals.css";
import { WalletProvider } from "@/context/WalletContext";
import { AuthProvider } from "@/context/AuthContext";
import { DevelopmentDemo } from "@/components/auth/DevelopmentDemo";
import { ToastProvider } from "@/components/ui/Toast";
import { ExpenseProvider } from "@/context/ExpenseContext";
import { TripProvider } from "@/context/TripContext";
import { ConfigProvider } from "@/components/system/ConfigProvider";
import { NetworkMismatchBanner } from "@/components/system/NetworkMismatchBanner";


const poppins = Poppins({
  subsets: ["latin"],
  weight: ["300", "400", "500", "600", "700", "800", "900"],
  display: "swap",
});

const siteUrl = publicEnv.siteUrl ?? "https://stellar-star-five.vercel.app";

const metadataBase = (() => {
  try {
    return new URL(siteUrl);
  } catch {
    return new URL("http://localhost:3000");
  }
})();

export const metadata: Metadata = {
  manifest: "/manifest.webmanifest",
  metadataBase,
  title: {
    default: "Stellar-star - Split Bills on the Stellar Blockchain",
    template: "%s | Stellar-star",
  },
  description:
    "Stellar-star is a decentralized bill-splitting app built on the Stellar blockchain. Split expenses, pay instantly with XLM, track with QR codes - all trustless, all transparent.",
  keywords: [
    "Stellar",
    "blockchain",
    "bill splitting",
    "crypto payments",
    "XLM",
    "Freighter wallet",
    "decentralized",
    "group expenses",
    "web3",
  ],
  authors: [{ name: "Stellar-star Team" }],
  creator: "Stellar-star",
  openGraph: {
    type: "website",
    locale: "en_US",
    url: "/",
    siteName: "Stellar-star",
    title: "Stellar-star - Split Bills on the Stellar Blockchain",
    description:
      "Decentralized bill-splitting powered by Stellar. Split instantly, pay transparently.",
    images: [
      {
        url: "/og-image.png",
        width: 1200,
        height: 630,
        alt: "Stellar-star - Split Bills on Stellar",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Stellar-star - Split Bills on the Stellar Blockchain",
    description: "Decentralized bill-splitting powered by Stellar.",
    images: ["/og-image.png"],
  },
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml" },
    ],
    apple: "/icon.svg",
    shortcut: "/icon.svg",
  },
};

export const viewport: Viewport = {
  themeColor: "#2DD4BF",
  width: "device-width",
  initialScale: 1,
};

import { LocaleProvider } from "@/context/LocaleContext";
import { AnalyticsProvider } from "@/context/AnalyticsContext";
import { ConsentBanner } from "@/components/analytics/ConsentBanner";
import { ConsentModal } from "@/components/analytics/ConsentModal";
import { OfflineRuntime } from "@/components/system/OfflineRuntime";
import { MotionConfig } from "framer-motion";
import { headers } from "next/headers";
import { CSP_NONCE_HEADER } from "@/lib/security/csp";

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const nonce = (await headers()).get(CSP_NONCE_HEADER) ?? undefined;

  return (
    <html lang="en" suppressHydrationWarning>
      <body
        className={`${poppins.className} bg-[#F6F6F6] text-[#0F0F14] font-sans antialiased`}
        suppressHydrationWarning
        nonce={nonce}
      >
        <MotionConfig reducedMotion="user">
        <LocaleProvider>
          <AnalyticsProvider>
            <ToastProvider>
              <WalletProvider>
                <AuthProvider>
                  <ExpenseProvider>
                    <TripProvider>
                      <ConfigProvider>
                        <NetworkMismatchBanner />
                        <OfflineRuntime />
                        {process.env.NODE_ENV === "development" ? (
                          <DevelopmentDemo>{children}</DevelopmentDemo>
                        ) : children}
                        <ConsentBanner />
                        <ConsentModal />
                      </ConfigProvider>
                    </TripProvider>
                  </ExpenseProvider>
                </AuthProvider>
              </WalletProvider>
            </ToastProvider>
          </AnalyticsProvider>
        </LocaleProvider>
        </MotionConfig>
      </body>
    </html>
  );
}
