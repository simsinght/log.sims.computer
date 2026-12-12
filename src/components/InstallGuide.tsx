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
    icon: <PageMenuIcon className="h-6 w-6" />,
    note: "iOS 27",
  },
  {
    v: "26",
    label: "More",
    icon: <MoreIcon className="h-6 w-6" />,
    note: "iOS 26",
  },
  {
    v: "18",
    label: "Share",
    icon: <IosShareIcon className="h-6 w-6" />,
    note: "iOS 18 and earlier, iPad, or Safari’s Bottom or Top layout",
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
    "You're in the installed app already."
  ) : platform.kind === "ios-in-app" ? (
    <>
      This is {platform.app ? `${platform.app}'s` : "an app's"} browser, which
      can&apos;t install apps. Open this page in Safari first.
    </>
  ) : platform.kind === "ios-browser" ? (
    <>
      In {platform.browser}: tap Share{" "}
      <IosShareIcon className="inline-block h-[1.05em] w-[1.05em] align-[-0.15em]" />,
      then Add to Home Screen.
    </>
  ) : platform.kind === "desktop" ? (
    `Open ${host} on your phone.`
  ) : null;

  const androidFirst = platform.kind === "android" && !installed;
  // Preselected from this browser (an iOS guess) and not yet changed.
  const picked = !touched && "steps" in platform;
  const note = OPTIONS.find((o) => o.v === steps)!.note;

  return (
    <>
      {androidFirst && <div className="mt-8">{android}</div>}
      {lead && <p className="mt-4 text-sm text-gray-300">{lead}</p>}

      <section aria-labelledby="iphone-steps" className="mt-6">
        <p id="iphone-steps" className="text-center text-base text-gray-400">
          Which button is in your Safari bar?
        </p>
        {/* The date sheet's Time · Day · Month · Year row (WheelDatePicker),
            at the page's scale: three equal columns across the width, the
            chosen one bright with an underline, the others muted. */}
        <div
          role="radiogroup"
          aria-labelledby="iphone-steps"
          className="-mx-2 mt-1 grid grid-cols-3"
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
        <p className="mt-1 text-center text-sm text-gray-500">
          {note}
          {picked && " · picked for you"}
        </p>

        {OPTIONS.map(({ v }) => (
          <div key={v} hidden={steps !== v}>
            {sets[v]}
          </div>
        ))}

        <p className="mt-10 text-sm text-gray-500">
          Not seeing Add to Home Screen? Open this page in Safari itself, not
          inside another app (like Bluesky).
        </p>
      </section>

      {!androidFirst && <div className="mt-12">{android}</div>}
    </>
  );
}
