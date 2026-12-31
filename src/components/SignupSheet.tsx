"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Sheet, SheetClose, SheetHandle } from "@/components/ui/Sheet";
import { SmallCheckIcon } from "@/components/ui/icons/SmallCheckIcon";
import { Spinner } from "@/components/ui/Spinner";
import {
  DEFAULT_SIGNUP_PROVIDER,
  SIGNUP_PROVIDERS,
  signupStartPath,
  type SignupProvider,
  type SignupProviderIcon,
} from "@/lib/signupProviders";

const DRAG_START_PX = 8;

// The provider's mark, one size and corner for all rows. Decorative: the
// name is beside it.
// The row's radio mark: a filled white circle with a dark check when
// chosen, an empty grey ring otherwise (the filter sheet's small tick was
// too hard to see here).
function RadioMark({ on }: { on: boolean }) {
  return on ? (
    <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white text-black">
      <SmallCheckIcon strokeWidth={2.4} className="h-4 w-4" />
    </span>
  ) : (
    <span aria-hidden="true" className="h-6 w-6 shrink-0 rounded-full border-[1.5px] border-gray-600" />
  );
}

function ProviderIcon({ icon }: { icon: SignupProviderIcon }) {
  const box = "flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-[10px] ring-1 ring-inset ring-white/10";
  return (
    <span aria-hidden="true" className={`${box} ${icon.tile === "light" ? "bg-gray-100 p-2" : ""}`}>
      {/* eslint-disable-next-line @next/next/no-img-element -- a small local static file */}
      <img src={icon.src} alt="" width={44} height={44} className="h-full w-full object-contain" />
    </span>
  );
}
const DISMISS_PX = 90;

/**
 * /login's "Create an account": choose an account provider, then Continue
 * starts the normal OAuth flow against it in create mode
 * (/api/auth/signup). `failed` is the provider whose start just failed
 * (/login?signup=<id>): the sheet opens on it and links its own sign-up page.
 */
export function SignupSheet({
  onClose,
  next,
  failed,
}: {
  onClose: () => void;
  next: string | null;
  failed: SignupProvider | null;
}) {
  const [chosen, setChosen] = useState<SignupProvider>(failed ?? DEFAULT_SIGNUP_PROVIDER);
  const [pending, setPending] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; y: number; dy: number } | null>(null);

  // Back from the provider's page (back/forward cache): not pending any more.
  useEffect(() => {
    const reset = (e: PageTransitionEvent) => {
      if (e.persisted) setPending(false);
    };
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);

  function onContinue() {
    setPending(true);
    window.location.assign(signupStartPath(chosen, next));
  }

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    drag.current = { id: e.pointerId, y: e.clientY, dy: 0 };
  }
  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    const panel = panelRef.current;
    if (!d || !panel || d.id !== e.pointerId) return;
    d.dy = Math.max(0, e.clientY - d.y);
    if (d.dy < DRAG_START_PX) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    panel.style.animation = "none";
    panel.style.transition = "none";
    panel.style.transform = `translateY(${d.dy}px)`;
  }
  function onPointerEnd(e: React.PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    const panel = panelRef.current;
    drag.current = null;
    if (!d || !panel || d.id !== e.pointerId || d.dy < DRAG_START_PX) return;
    if (d.dy > DISMISS_PX) return onClose();
    panel.style.transition = "transform .2s cubic-bezier(.32,.72,0,1)";
    panel.style.transform = "translateY(0)";
  }

  const showFallback = failed !== null && chosen.id === failed.id;

  return createPortal(
    <Sheet onClose={onClose} panelRef={panelRef} maxHeight="max-h-[92dvh]" labelledBy="signup-title">
      <div
        className="shrink-0 touch-none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
      >
        <SheetHandle />
        <div className="flex items-start justify-between px-5 pt-3 sm:pt-5">
          <h2 id="signup-title" className="text-lg font-semibold">
            Create an account
          </h2>
          <SheetClose onClick={onClose} />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5">
        <p className="text-sm text-gray-400">
          tvlog doesn&apos;t hold your account. Your logs, notes and lists
          are stored with the provider you choose, and they stay yours if you
          ever leave tvlog. The same account also signs you in to Bluesky and
          other apps.
        </p>

        <ul role="radiogroup" aria-label="Account provider" className="mt-3 divide-y divide-white/[0.06]">
          {SIGNUP_PROVIDERS.map((p) => {
            const on = p.id === chosen.id;
            return (
              <li key={p.id}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => setChosen(p)}
                  disabled={pending}
                  className="flex min-h-16 w-full items-center gap-3 py-2.5 text-left"
                >
                  <ProviderIcon icon={p.icon} />
                  <span className="min-w-0 flex-1 leading-tight">
                    <span className="flex min-w-0 items-baseline gap-2">
                      <span className={`shrink-0 text-[15px] ${on ? "text-foreground" : "text-gray-300"}`}>
                        {p.name}
                      </span>
                      {/* The host, unless it is the name. */}
                      {p.host !== p.name && (
                        <span className="min-w-0 truncate text-[13px] text-gray-500">{p.host}</span>
                      )}
                    </span>
                    <span className="mt-1 line-clamp-2 text-[13px] leading-snug text-gray-500">
                      {p.blurb}
                    </span>
                  </span>
                  <RadioMark on={on} />
                </button>
              </li>
            );
          })}
        </ul>

        {showFallback && (
          <p role="alert" className="mt-3 text-sm text-gray-400">
            Couldn&rsquo;t start sign-up with {failed.name}. Create your account at{" "}
            <a
              href={failed.signUpUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-gray-200 underline underline-offset-2"
            >
              {new URL(failed.signUpUrl).host}
            </a>
            , then come back and sign in.
          </p>
        )}
      </div>

      <div className="shrink-0 px-5 pt-4">
        <button
          type="button"
          onClick={onContinue}
          disabled={pending}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-gray-100 px-4 py-3.5 text-base font-medium text-black transition-colors hover:bg-white disabled:bg-gray-100/70"
        >
          {pending && <Spinner />}
          {pending ? `Opening ${chosen.name}…` : "Continue"}
        </button>
        <p className="mt-3 pb-2 text-center text-[13px] text-gray-500">
          Already have an account? Just sign in.
        </p>
      </div>
      <div className="sheet-spacer shrink-0" />
    </Sheet>,
    document.body,
  );
}
