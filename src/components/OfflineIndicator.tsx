"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { showToast } from "@/components/Toaster";

// The service worker answers from a saved copy only when the server can't be
// reached (docs/architecture.md "Offline"). This slim line says so, with the
// time the copy was saved, and clears once a page comes from the server again.
// It also turns the worker's "write couldn't be sent" signal into a toast.

const PROBE_MS = 15_000;

function savedLabel(savedAt: number): string {
  const d = new Date(savedAt);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return time;
  const day = d.toLocaleDateString([], { month: "short", day: "numeric" });
  return `${day}, ${time}`;
}

// Was this document itself served from a saved copy? The worker adds a
// Server-Timing entry to saved responses.
function documentSavedAt(): number | null {
  try {
    const nav = performance.getEntriesByType("navigation")[0] as
      | (PerformanceNavigationTiming & { serverTiming?: PerformanceServerTiming[] })
      | undefined;
    const entry = nav?.serverTiming?.find((t) => t.name === "tvlog-saved");
    const at = entry ? Number(entry.description) : NaN;
    return Number.isFinite(at) && at > 0 ? at : null;
  } catch {
    return null;
  }
}

export default function OfflineIndicator() {
  const router = useRouter();
  const [savedAt, setSavedAt] = useState<number | null>(null);

  useEffect(() => {
    setSavedAt(documentSavedAt());
    if (!("serviceWorker" in navigator)) return;
    const sw = navigator.serviceWorker;
    const onMessage = (e: MessageEvent) => {
      const data = e.data as { type?: string; savedAt?: number } | null;
      switch (data?.type) {
        case "tvlog:saved":
          if (data.savedAt) setSavedAt(data.savedAt);
          break;
        case "tvlog:fresh":
          setSavedAt(null);
          break;
        case "tvlog:fresh-available":
          router.refresh();
          break;
        case "tvlog:write-offline":
          showToast("You're offline — not saved", "warning");
          break;
      }
    };
    sw.addEventListener("message", onMessage);
    // Messages sent before this listener existed are queued until start().
    sw.startMessages?.();
    sw.controller?.postMessage({ type: "hello" });
    return () => sw.removeEventListener("message", onMessage);
  }, [router]);

  // While showing a saved copy, check for the server now and then (and when
  // the device comes back online or the app is reopened); once it answers,
  // refresh — the fresh payload clears this line.
  useEffect(() => {
    if (savedAt === null) return;
    let stopped = false;
    let busy = false;
    const probe = async () => {
      if (stopped || busy || document.visibilityState !== "visible") return;
      if (navigator.onLine === false) return;
      busy = true;
      try {
        const res = await fetch("/api/auth/session", { cache: "no-store" });
        if (!stopped && res.ok) router.refresh();
      } catch {
        // still unreachable
      } finally {
        busy = false;
      }
    };
    const timer = window.setInterval(probe, PROBE_MS);
    window.addEventListener("online", probe);
    document.addEventListener("visibilitychange", probe);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener("online", probe);
      document.removeEventListener("visibilitychange", probe);
    };
  }, [savedAt, router]);

  if (savedAt === null) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 z-[110] flex justify-end px-4"
      style={{ top: "calc(env(safe-area-inset-top) + 10px)" }}
    >
      <span className="rounded-full border border-gray-800 bg-[#141414]/90 px-2.5 py-1 text-[11px] leading-4 text-gray-400 backdrop-blur-md">
        Offline · saved copy from {savedLabel(savedAt)}
      </span>
    </div>
  );
}
