"use client";

import { useState } from "react";

// The same sign-out the old header menu did: clear the session, then a full
// load of the home (the signed-out landing). Remembered accounts stay.
export default function SignOutButton({ className = "" }: { className?: string }) {
  const [busy, setBusy] = useState(false);

  async function onSignOut() {
    setBusy(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      window.location.href = "/";
    }
  }

  return (
    <button type="button" onClick={onSignOut} disabled={busy} className={className}>
      {busy ? "Signing out…" : "Sign out"}
    </button>
  );
}
