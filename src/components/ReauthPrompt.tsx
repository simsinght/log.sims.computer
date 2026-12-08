"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";

// Mirrors src/lib/apiErrors.ts REAUTH_HEADER (that module is server-side).
const REAUTH_HEADER = "x-tvlog-reauth";
const DISMISS_KEY = "tvlog.reauthDismissed";

/**
 * "tvlog was updated: sign in again." Shown to a signed-in OAuth session
 * whose token was granted before tvlog's lists moved to its own records
 * (at.stim.tv.list / .listItem), so it can't write them. Reads keep working
 * (the shelves show from the Popfeed records until the move has run); a
 * write that needs the new grant is refused with 403 + X-Tvlog-Reauth
 * (src/lib/apiErrors.ts), which brings the card back even after "Later".
 *
 * Detected up front from the session's granted scope (/api/auth/scope),
 * once per page load. "Sign in again" goes straight through authorization
 * for this account (the login route with its DID and `next` = this page),
 * so the user sees the consent screen once and lands back where they were.
 */
export default function ReauthPrompt({ did }: { did: string }) {
  const pathname = usePathname();
  const [show, setShow] = useState(false);

  useEffect(() => {
    let dismissed = false;
    try {
      dismissed = window.sessionStorage.getItem(DISMISS_KEY) === did;
    } catch {
      // storage unavailable: ask anyway
    }
    if (!dismissed) {
      fetch("/api/auth/scope", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((b: { reauth?: boolean } | null) => {
          if (b?.reauth) setShow(true);
        })
        .catch(() => {});
    }

    // Any API answer that says "this needs a fresh sign-in" brings the card
    // up, whichever component made the request.
    const original = window.fetch;
    const patched: typeof window.fetch = async (...args) => {
      const res = await original(...args);
      if (res.status === 403 && res.headers.get(REAUTH_HEADER)) setShow(true);
      return res;
    };
    window.fetch = patched;
    return () => {
      if (window.fetch === patched) window.fetch = original;
    };
  }, [did]);

  if (!show || pathname === "/login") return null;

  const next =
    typeof window !== "undefined" ? window.location.pathname + window.location.search : pathname;
  const href = `/api/auth/login?handle=${encodeURIComponent(did)}&next=${encodeURIComponent(next)}`;

  function later() {
    try {
      window.sessionStorage.setItem(DISMISS_KEY, did);
    } catch {
      // hides for this page view only
    }
    setShow(false);
  }

  return (
    <div
      role="region"
      aria-label="Sign in again"
      className="fixed left-4 right-4 z-[95] mx-auto max-w-md rounded-xl border border-gray-800 bg-[#141414] p-3 shadow-xl"
      style={{ top: "calc(0.75rem + env(safe-area-inset-top))" }}
    >
      <p className="text-sm font-medium text-[#ededed]">tvlog was updated</p>
      <p className="mt-0.5 text-xs text-gray-400">
        Your watchlist and lists now live in tvlog&apos;s own records. Sign in again once so
        tvlog can keep them.
      </p>
      <div className="mt-3 flex items-center justify-end gap-4">
        <button type="button" onClick={later} className="text-xs text-gray-400 hover:text-gray-200">
          Later
        </button>
        <a
          href={href}
          className="rounded-full bg-white px-3.5 py-1.5 text-xs font-semibold text-black hover:bg-gray-200"
        >
          Sign in again
        </a>
      </div>
    </div>
  );
}
