"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * Re-renders the page's Server Components every few seconds while receipts are being read. The
 * page stops rendering this component once nothing is pending, which stops the timer. Gives up
 * after `maxMs` so a stuck receipt cannot poll forever.
 */
export function AutoRefresh({ intervalMs = 2_000, maxMs = 90_000 }: { intervalMs?: number; maxMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - started > maxMs) clearInterval(timer);
      else router.refresh();
    }, intervalMs);
    return () => clearInterval(timer);
  }, [router, intervalMs, maxMs]);
  return null;
}
