"use client";

import { useEffect } from "react";

// Registers /sw.js (production only) and tells it which account is signed in,
// as an opaque key (null when signed out). The worker scopes its saved pages
// to that key and wipes them when it changes (docs/architecture.md "Offline").
export default function ServiceWorkerRegister({
  accountKey,
}: {
  accountKey: string | null;
}) {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;
    const sw = navigator.serviceWorker;
    const announce = () =>
      sw.controller?.postMessage({ type: "account", key: accountKey });
    sw.register("/sw.js").catch(() => {
      /* registration is best-effort; the app works without it */
    });
    announce();
    sw.ready.then(announce).catch(() => {});
    sw.addEventListener("controllerchange", announce);
    return () => sw.removeEventListener("controllerchange", announce);
  }, [accountKey]);

  return null;
}
