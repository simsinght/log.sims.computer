"use client";

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { hasInAppHistory } from "@/lib/client/backButton";

// Back to wherever the user came from in the app, or home when there is
// nothing of ours to go back to (a page opened from a shared link, a fresh
// launch, the page after sign-in). Used by /search's × Close button and
// the floating Back button (src/components/BackButton.tsx).
export function useHistoryBack() {
  const router = useRouter();
  return useCallback(() => {
    if (hasInAppHistory()) router.back();
    else router.push("/");
  }, [router]);
}
