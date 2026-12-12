"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import LogDialog, { type LogTarget } from "@/components/LogDialog";
import { draftStore, setDraftAccount } from "@/lib/client/draftAccount";
import { sweepDrafts, takeReturn, type DraftReturn } from "@/lib/logDraft";

/**
 * Mounted by the root layout while signed in. Tells the log sheet whose
 * drafts it may use, and reopens the sheet (with its draft) when someone
 * comes back to the page they left for a sign-in from it (Friends / Private
 * notes): see @/lib/logDraft.
 */
export default function LogDraftReopener({ did }: { did: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const [reopen, setReopen] = useState<DraftReturn<LogTarget> | null>(null);

  useEffect(() => {
    setDraftAccount(did);
    return () => setDraftAccount(null);
  }, [did]);

  useEffect(() => {
    const store = draftStore();
    if (!store) return;
    const now = Date.now();
    sweepDrafts(store, now);
    const r = takeReturn<LogTarget>(store, did, `${window.location.pathname}${window.location.search}`, now);
    if (r) setReopen(r);
  }, [did, pathname]);

  if (!reopen) return null;
  return (
    <LogDialog
      target={reopen.target}
      editRkey={reopen.rkey}
      returnedFromSignIn
      onClose={() => setReopen(null)}
      onLogged={() => router.refresh()}
    />
  );
}
