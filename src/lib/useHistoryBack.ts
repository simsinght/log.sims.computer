"use client";

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { popOnTap } from "@/components/PagePush";
import { hasInAppHistory } from "@/lib/client/backButton";
import { entryFrom } from "@/lib/client/historyIndex";

/** Which way a Back went: a real history back, or home in this entry's place. */
export type BackWay = "back" | "home";

// Back to wherever the user came from in the app (a real history back, so
// the browser's forward still returns), or home in this entry's place when
// there is nothing of ours to go back to (a page opened from a shared link,
// a fresh launch, a full page load such as the return from sign-in): a
// replace, so no entry is stacked on the page opened directly. Used by
// /search's × Close button and the floating Back button
// (src/components/BackButton.tsx), which also asks for the pop animation.
export function useHistoryBack({ pop = false }: { pop?: boolean } = {}) {
  const router = useRouter();
  return useCallback((): BackWay => {
    const state = window.history.state;
    if (hasInAppHistory(state)) {
      if (pop) popOnTap(entryFrom(state));
      router.back();
      return "back";
    }
    if (pop) popOnTap("/", true);
    router.replace("/");
    return "home";
  }, [router, pop]);
}
