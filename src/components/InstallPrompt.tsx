"use client";

import { useEffect, useRef, useState, type MouseEvent } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { IosShareIcon } from "@/components/ui/icons/IosShareIcon";
import { MoreIcon } from "@/components/ui/icons/MoreIcon";
import { PageMenuIcon } from "@/components/ui/icons/PageMenuIcon";
import { installPlatform, type InstallPlatform } from "@/lib/installPlatform";

const DISMISS_KEY = "tvlog.installPromptDismissed";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

type Mode = "none" | "install" | "ios";

function isStandalone(): boolean {
  if (window.matchMedia("(display-mode: standalone)").matches) return true;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true;
}

const ICON = "inline-block h-3.5 w-3.5 align-[-2px]";

/** The banner's one-line start of the /install steps for this browser. */
function IosHint({ platform }: { platform: InstallPlatform }) {
  if (platform.kind === "ios-in-app") {
    return <>Open this page in Safari, then add it to your home screen</>;
  }
  if (platform.kind === "ios-safari" && platform.steps === "27") {
    return (
      <>
        Tap <PageMenuIcon className={ICON} /> in the address bar, then Share
      </>
    );
  }
  if (platform.kind === "ios-safari" && platform.steps === "26") {
    return (
      <>
        Tap <MoreIcon className={ICON} />, then Share, then &quot;Add to Home Screen&quot;
      </>
    );
  }
  return (
    <>
      Tap <IosShareIcon className={ICON} /> Share, then &quot;Add to Home Screen&quot;
    </>
  );
}

function wasDismissed(): boolean {
  try {
    return window.localStorage.getItem(DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}

function rememberDismissal() {
  try {
    window.localStorage.setItem(DISMISS_KEY, "1");
  } catch {
    // Storage can be unavailable (private mode); the banner still hides for
    // this page view.
  }
}

export default function InstallPrompt({
  clearance,
}: {
  // How far above the bottom safe area the phone's floating corner reaches
  // (FloatingNav's stackClearance); null when there is none.
  clearance: string | null;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("none");
  const [platform, setPlatform] = useState<InstallPlatform | null>(null);
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(
    null,
  );

  useEffect(() => {
    if (isStandalone() || wasDismissed()) return;

    // iPadOS 13+ sends a Mac UA; touch points tell an iPad from a Mac.
    const p = installPlatform(navigator.userAgent, navigator.maxTouchPoints);
    if (p.kind.startsWith("ios")) {
      setPlatform(p);
      setMode("ios");
      return;
    }

    function onBeforeInstallPrompt(e: Event) {
      e.preventDefault();
      setDeferred(e as BeforeInstallPromptEvent);
      setMode("install");
    }
    function onInstalled() {
      setMode("none");
      setDeferred(null);
    }

    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  const visible = mode !== "none" && pathname !== "/install";

  // While shown, the room it takes at the bottom of the screen, as
  // --install-banner-space on <html>, so a page whose own controls sit at
  // the bottom (/login's "Create an account") can keep them clear of it.
  const bannerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = bannerRef.current;
    const root = document.documentElement;
    if (!visible || !el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      root.style.setProperty("--install-banner-space", `${Math.ceil(window.innerHeight - rect.top + 8)}px`);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    window.addEventListener("resize", update);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", update);
      root.style.removeProperty("--install-banner-space");
    };
  }, [visible]);

  if (!visible) return null;

  async function onInstall() {
    if (!deferred) return;
    setDeferred(null);
    setMode("none");
    try {
      await deferred.prompt();
      await deferred.userChoice;
    } catch {
      router.push("/install");
    }
  }

  function onDismiss(e: MouseEvent) {
    e.stopPropagation();
    rememberDismissal();
    setDeferred(null);
    setMode("none");
  }

  return (
    <div
      ref={bannerRef}
      role="region"
      aria-label="Install tvlog"
      className="fixed left-4 right-4 z-[90] rounded-xl border border-gray-800 bg-surface p-3 shadow-xl"
      style={{
        // Above the floating corner (FloatingNav) with a 1rem gap.
        bottom: clearance
          ? `calc(${clearance} + 1rem + env(safe-area-inset-bottom))`
          : "calc(1.5rem + env(safe-area-inset-bottom))",
      }}
    >
      <div className="flex items-start gap-3">
        {mode === "ios" ? (
          <Link
            href="/install"
            className="min-w-0 flex-1 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-white"
          >
            <p className="text-sm font-medium text-foreground">Install tvlog</p>
            <p className="mt-0.5 text-xs text-gray-400">
              Add it to your home screen for one-tap logging.
            </p>
            <p className="mt-1.5 text-xs text-gray-300">
              {platform && <IosHint platform={platform} />}
              <span className="ml-2 font-semibold text-white">How &rarr;</span>
            </p>
          </Link>
        ) : (
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-foreground">Install tvlog</p>
            <p className="mt-0.5 text-xs text-gray-400">
              Add it to your home screen for one-tap logging.
            </p>
          </div>
        )}
        {mode === "install" && (
          <button
            type="button"
            onClick={onInstall}
            className="shrink-0 rounded-full bg-white px-4 py-1.5 text-xs font-semibold text-black transition-colors hover:bg-gray-200"
          >
            Install
          </button>
        )}
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Not now"
          className="shrink-0 text-xl leading-none text-gray-500 transition-colors hover:text-gray-300"
        >
          &times;
        </button>
      </div>
    </div>
  );
}
