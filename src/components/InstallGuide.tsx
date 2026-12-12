"use client";

import { useEffect, useState, type ReactNode } from "react";
import {
  initialSteps,
  installPlatform,
  type InstallPlatform,
  type SafariSteps,
} from "@/lib/installPlatform";
import { IosShareIcon } from "@/components/ui/icons/IosShareIcon";
import { MoreIcon } from "@/components/ui/icons/MoreIcon";
import { PageMenuIcon } from "@/components/ui/icons/PageMenuIcon";

// Named by what the person sees in Safari, newest first; the iOS version it
// usually means is the line under the switch.
const OPTIONS: { v: SafariSteps; label: string; icon: ReactNode; note: string }[] = [
  {
    v: "27",
    label: "Menu",
    icon: <PageMenuIcon className="h-5 w-5" />,
    note: "A menu button at the left of the address bar: iOS 27.",
  },
  {
    v: "26",
    label: "More",
    icon: <MoreIcon className="h-5 w-5" />,
    note: "A ··· button at the right of the bottom bar: iOS 26.",
  },
  {
    v: "18",
    label: "Share",
    icon: <IosShareIcon className="h-5 w-5" />,
    note: "A Share button in the toolbar: iOS 18 or earlier, iPad, or Safari set to the Bottom or Top tab layout.",
  },
];

function isStandalone(): boolean {
  if (window.matchMedia("(display-mode: standalone)").matches) return true;
  return (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/**
 * /install's body: a line for where the person is (an in-app browser,
 * another iOS browser, Android, a computer, the installed app), then the
 * Safari steps, with a quiet switch between the three generations of
 * Safari's bar. The server picks the first guess from the request's UA
 * (no flash for most phones); on mount the client looks again (an iPad
 * sends a Mac UA; only the client knows it's installed) unless the person
 * has already switched.
 */
export default function InstallGuide({
  host,
  serverPlatform,
  sets,
  android,
}: {
  host: string;
  serverPlatform: InstallPlatform;
  sets: Record<SafariSteps, ReactNode>;
  android: ReactNode;
}) {
  const [platform, setPlatform] = useState(serverPlatform);
  const [steps, setSteps] = useState<SafariSteps>(initialSteps(serverPlatform));
  const [touched, setTouched] = useState(false);
  const [installed, setInstalled] = useState(false);

  useEffect(() => {
    const p = installPlatform(navigator.userAgent, navigator.maxTouchPoints);
    setPlatform(p);
    if (!touched) setSteps(initialSteps(p));
    setInstalled(isStandalone());
    // Once, on mount: later switches are the person's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const lead = installed ? (
    "You're in the installed app already. These steps are for adding it on another phone."
  ) : platform.kind === "ios-in-app" ? (
    <>
      You&apos;re in {platform.app ? `${platform.app}'s` : "an app's"} built-in
      browser, which can&apos;t add to the home screen. Open this page in Safari
      first (look for “Open in Safari” or “Open in browser” in its menu).
    </>
  ) : platform.kind === "ios-browser" ? (
    <>
      In {platform.browser}: tap its Share button{" "}
      <IosShareIcon className="inline-block h-[1.05em] w-[1.05em] align-[-0.15em]" />
      , then Add to Home Screen. Or open this page in Safari and follow the
      steps below.
    </>
  ) : platform.kind === "desktop" ? (
    `Open ${host} on your phone, then follow these steps.`
  ) : null;

  const androidFirst = platform.kind === "android" && !installed;
  const note = OPTIONS.find((o) => o.v === steps)!.note;

  return (
    <>
      {androidFirst && <div className="mt-8">{android}</div>}
      {lead && <p className="mt-6 text-sm text-gray-300">{lead}</p>}

      <section aria-labelledby="iphone-steps" className="mt-8">
        <h2 id="iphone-steps" className="text-base text-gray-300">
          On iPhone or iPad, in Safari. Which button do you see?
        </h2>
        {/* The date sheet's Time · Day · Month · Year row (WheelDatePicker),
            at the page's scale: three equal columns across the width, the
            chosen one bright with an underline, the others muted. */}
        <div
          role="radiogroup"
          aria-label="Which button Safari shows"
          className="mt-2 grid grid-cols-3"
        >
          {OPTIONS.map(({ v, label, icon }) => {
            const on = steps === v;
            return (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => {
                  setSteps(v);
                  setTouched(true);
                }}
                className={`flex h-12 items-center justify-center gap-2 text-lg transition-colors ${
                  on
                    ? "font-semibold text-white underline decoration-white/40 underline-offset-[6px]"
                    : "text-gray-500 hover:text-gray-300"
                }`}
              >
                {icon}
                {label}
              </button>
            );
          })}
        </div>
        <p className="mt-1 text-sm text-gray-500">{note}</p>
        <p className="mt-1 text-xs text-gray-500">
          Opened from another app, like Bluesky? If Share has no Add to Home
          Screen, open the page in Safari first.
        </p>

        {OPTIONS.map(({ v }) => (
          <div key={v} hidden={steps !== v}>
            {sets[v]}
          </div>
        ))}
      </section>

      {!androidFirst && <div className="mt-12">{android}</div>}
    </>
  );
}
