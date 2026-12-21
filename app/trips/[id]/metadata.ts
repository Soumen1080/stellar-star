import type { Metadata } from "next";
import { sanitizeMetadata, sanitizeWalletLabel } from "@/lib/utils";

/**
 * Builds safe page metadata and enforces a content security policy for trip details,
 * ensuring trip names, wallet labels, and IDs are sanitized to prevent stored or reflected XSS.
 */
export function generateTripMetadata({ tripName, walletAddress, tripId }: { tripName?: string; walletAddress?: string; tripId?: string }): Metadata {
  const safeId = sanitizeMetadata(tripId ?? "", 50);
  const safeName = tripName ? sanitizeMetadata(tripName, 100) : "";
  const safeWallet = walletAddress ? sanitizeWalletLabel(walletAddress, 60) : "";
  let title = "Trip Details | Stellar Star";
  if (safeName && safeWallet) title = `${safeName} (by ${safeWallet}) | Stellar Star`;
  else if (safeName) title = `${safeName} | Stellar Star`;
  else if (safeId) title = `Trip ${safeId} | Stellar Star`;
  const description = safeName ? `View and settle expenses for ${safeName} on Stellar Star.` : safeId ? `View details and expenses for trip ${safeId} on Stellar Star.` : "Group expense splitting on the Stellar blockchain.";
  return {
    title,
    description,
    openGraph: { title, description },
    other: {
      "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-eval' 'unsafe-inline'; style-src 'self' 'unsafe-inline';",
    },
  };
}
