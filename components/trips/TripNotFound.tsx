"use client";

import Link from "next/link";
import { AuthGuard } from "@/components/auth/AuthGuard";
import { useDemoMode } from "@/components/auth/DevelopmentDemo";

export function TripNotFound() {
  const demo = useDemoMode();

  return (
    <AuthGuard>
      <div className="min-h-screen bg-[#F6F6F6] flex flex-col items-center justify-center gap-4 px-4 text-center">
        <p className="text-[#888]">Trip not found.</p>
        {demo && (
          <p className="max-w-sm text-xs text-[#AAA]">
            This demo trip may have been deleted or cleared when the demo ended.
          </p>
        )}
        <Link href="/trips" className="text-sm font-semibold text-[#0F0F14] underline">
          Back to Trips
        </Link>
      </div>
    </AuthGuard>
  );
}
