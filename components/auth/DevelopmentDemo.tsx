"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useAccessToken } from "@/lib/supabase/useSession";

const storageKey = "StellarStar:developmentDemo";
const DemoContext = createContext<{ active: boolean; start: () => void } | null>(null);

export function useDemoMode() {
  return useContext(DemoContext)?.active ?? false;
}

export function DemoButton() {
  const demo = useContext(DemoContext);
  if (!demo || demo.active) return null;
  return (
    <button type="button" onClick={demo.start}
      className="rounded-xl border border-teal-600 bg-teal-50 px-5 py-3 text-sm font-bold text-teal-900 hover:bg-teal-100">
      Try demo
    </button>
  );
}

// Remove this wrapper in app/layout.tsx to disable every demo entry point.
export function DevelopmentDemo({ children }: { children: ReactNode }) {
  const router = useRouter();
  const token = useAccessToken();
  const [active, setActive] = useState(false);

  useEffect(() => {
    if (process.env.NODE_ENV !== "development") return;
    if (token) setActive(false);
    try {
      if (token) sessionStorage.removeItem(storageKey);
      else setActive(sessionStorage.getItem(storageKey) === "1");
    } catch { /* In-memory navigation still works without storage. */ }
  }, [token]);

  const enabled = process.env.NODE_ENV === "development" && !token;

  function toggle(next: boolean) {
    try {
      if (next) sessionStorage.setItem(storageKey, "1");
      else sessionStorage.removeItem(storageKey);
    } catch { /* Keep the selection for this page lifetime. */ }
    setActive(next);
    router.replace(next ? "/dashboard" : "/auth");
  }

  return (
    <DemoContext.Provider value={enabled ? { active, start: () => toggle(true) } : null}>
      {children}
      {enabled && active && (
        <nav aria-label="Development demo" className="fixed bottom-4 left-4 z-40 flex items-center gap-3 rounded-xl bg-teal-950 px-4 py-3 text-xs font-semibold text-white shadow-lg print:hidden">
          <details className="relative">
            <summary className="cursor-pointer text-teal-200">Demo pages</summary>
            <div className="absolute bottom-full mb-4 grid max-h-[65vh] w-52 overflow-auto rounded-xl border bg-white p-2 text-gray-900 shadow-lg">
              <p className="p-2 font-normal">Preview only. Private data and payments require sign-in.</p>
              {["dashboard", "expenses", "trips", "contacts", "pay", "analytics", "developer", "privacy", "support", "reconciliation"].map(page => (
                <Link key={page} href={`/${page}`} prefetch={false}
                  onClick={event => event.currentTarget.closest("details")?.removeAttribute("open")}
                  className="rounded-lg p-2 capitalize hover:bg-teal-50">{page}</Link>
              ))}
            </div>
          </details>
          <button type="button" className="underline" onClick={() => toggle(false)}>Exit demo</button>
        </nav>
      )}
    </DemoContext.Provider>
  );
}
