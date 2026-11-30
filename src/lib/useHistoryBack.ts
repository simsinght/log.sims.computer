"use client";

import { useCallback } from "react";
import { useRouter } from "next/navigation";

// Back to wherever the user came from, or home on a direct load (no history to
// go back to). Used by /search's × Close button.
export function useHistoryBack() {
  const router = useRouter();
  return useCallback(() => {
    if (window.history.length > 1) router.back();
    else router.push("/");
  }, [router]);
}
