"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { usePathname, useRouter } from "next/navigation";
import Search from "@/components/search2/Search";
import { useHistoryBack } from "@/lib/useHistoryBack";

/**
 * Search lives in the root layout as an overlay, shown whenever the URL is
 * /search — and, for a moment, before it is: the floating search button
 * mounts it straight away (flushSync) and its field takes focus inside the
 * tap, then the router catches up to /search behind it. That is what iOS
 * needs to raise the keyboard every time (a focus() made after a client
 * navigation, outside the tap, is not allowed to), and it means the first
 * frame after the tap is the search view itself: never the previous page's
 * loading skeleton while /search's payload is fetched on a cold start.
 *
 * The /search page itself renders nothing; this overlay covers it.
 */

// The pathname search was opened from while the router is still on it
// (between the tap and arriving at /search), or null.
let openingFrom: string | null = null;
// Closed during that moment: go back again once /search lands.
let cancelPending = false;
const listeners = new Set<() => void>();

function setOpeningFrom(value: string | null) {
  openingFrom = value;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Open search from a tap: call it synchronously inside the click handler. */
export function useOpenSearch() {
  const router = useRouter();
  const pathname = usePathname();
  return useCallback(() => {
    if (pathname === "/search") return;
    cancelPending = false;
    // Renders the overlay now; its layout effect focuses the field before
    // this returns, i.e. still inside the user's gesture.
    flushSync(() => setOpeningFrom(pathname));
    router.push("/search");
  }, [pathname, router]);
}

export default function SearchOverlay({ signedIn }: { signedIn: boolean }) {
  const pathname = usePathname();
  const historyBack = useHistoryBack();
  const opening = useSyncExternalStore(
    subscribe,
    () => openingFrom,
    () => null
  );
  const onSearch = pathname === "/search";
  const open = onSearch || (opening !== null && opening === pathname);

  // Arrived (or went somewhere else): the URL decides from here.
  useEffect(() => {
    if (opening !== null && opening !== pathname) setOpeningFrom(null);
    if (onSearch && cancelPending) {
      cancelPending = false;
      historyBack();
    }
  }, [opening, pathname, onSearch, historyBack]);

  const onClose = useCallback(() => {
    if (pathname === "/search") {
      historyBack();
    } else {
      // Closed before the router reached /search: hide now, undo the push
      // when it lands.
      cancelPending = true;
      setOpeningFrom(null);
    }
  }, [pathname, historyBack]);

  if (!open) return null;
  return <Search signedIn={signedIn} onUrl={onSearch} onClose={onClose} />;
}
