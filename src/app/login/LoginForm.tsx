"use client";

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import HandleTypeahead, {
  SuggestionAvatar,
  type Suggestion,
} from "@/components/HandleTypeahead";
import TvlogMark from "@/components/TvlogMark";
import { safeNextPath } from "@/lib/authGate";
import { CLOSED_MESSAGE } from "@/lib/tiers/messages";
import {
  forgetAccount,
  readRememberedAccounts,
  type RememberedAccount,
} from "@/lib/rememberedAccounts";
import { CloseIcon } from "@/components/ui/icons/CloseIcon";
import { Spinner } from "@/components/ui/Spinner";
import { SignupSheet } from "@/components/SignupSheet";
import { signupProviderById } from "@/lib/signupProviders";
import { apiJson } from "@/lib/client/apiFetch";
import {
  SIGNIN_PLACEHOLDERS,
  signinInfo,
  signinPlaceholder,
  type SigninInfo,
  type SigninPlaceholder,
} from "@/lib/client/signinDesign";
import { AccountsInfo, AccountsInfoText } from "./AccountsInfo";

// One quiet line each. "resolve" says a DID or PDS URL works too (a
// brand-new PDS handle may not resolve yet).
const ERROR_MESSAGES: Record<string, string> = {
  oauth: "Sign-in didn't complete. Try again.",
  resolve: "Couldn't find that account. Your DID or PDS URL works too.",
  missing: "Enter your handle to sign in.",
  closed: CLOSED_MESSAGE,
};

// Not an error: tvlog is just not taking new accounts. Shown plainly.
const NOTICE_CODES = new Set(["closed"]);

function AccountAvatar({ account }: { account: RememberedAccount }) {
  if (account.avatarData) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- a data: URL cached on the device
      <img
        src={account.avatarData}
        alt=""
        width={64}
        height={64}
        className="h-16 w-16 shrink-0 rounded-full bg-gray-800 object-cover"
      />
    );
  }
  const initial = (account.displayName || account.handle).trim().charAt(0);
  return (
    <span
      aria-hidden="true"
      className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full border border-gray-700 bg-raised text-2xl font-semibold uppercase text-gray-300"
    >
      {initial || "?"}
    </span>
  );
}

// One remembered account, as a tile: the profile picture with the handle under
// it. Tapping starts sign-in (OAuth accounts submit the same GET
// /api/auth/login form as the handle field, with `next`; an account remembered
// from a password sign-in does the same, unless the password form is on this
// page (testing only), which it then opens with the identifier filled in). In
// edit mode the tile forgets the account on this device instead.
function RememberedAccountTile({
  account,
  next,
  editing,
  onPassword,
  onForget,
}: {
  account: RememberedAccount;
  next: string | null;
  editing: boolean;
  onPassword: ((handle: string) => void) | null;
  onForget: (did: string) => void;
}) {
  const [pending, setPending] = useState(false);
  // Coming back from the authorize page via Back restores this page from the
  // back/forward cache with the tile still pending; reset it.
  useEffect(() => {
    const reset = (e: PageTransitionEvent) => {
      if (e.persisted) setPending(false);
    };
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);
  const body = (
    <>
      <span className="relative">
        <AccountAvatar account={account} />
        {editing && (
          <span
            aria-hidden="true"
            className="absolute -right-1 -top-1 flex h-6 w-6 items-center justify-center rounded-full border border-gray-600 bg-[#2a2a2a] text-gray-200"
          >
            <CloseIcon strokeWidth={2.5} className="h-3 w-3" />
          </span>
        )}
      </span>
      <span className="line-clamp-2 block w-full break-all text-center text-[13px] leading-tight text-gray-200">
        {pending ? "Signing in…" : account.handle}
      </span>
    </>
  );
  const tile =
    "flex w-28 flex-col items-center gap-2 rounded-xl py-2 transition-opacity active:opacity-70 disabled:opacity-60";

  if (editing) {
    return (
      <li>
        <button
          type="button"
          onClick={() => onForget(account.did)}
          aria-label={`Forget ${account.handle} on this device`}
          className={tile}
        >
          {body}
        </button>
      </li>
    );
  }
  return (
    <li>
      {account.method === "oauth" || !onPassword ? (
        <form
          action="/api/auth/login"
          method="get"
          onSubmit={() => setPending(true)}
        >
          <input type="hidden" name="handle" value={account.handle} />
          {next && <input type="hidden" name="next" value={next} />}
          <button
            type="submit"
            disabled={pending}
            aria-label={`Continue as ${account.handle}`}
            className={tile}
          >
            {body}
          </button>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => onPassword(account.handle)}
          aria-label={`Continue as ${account.handle}`}
          className={tile}
        >
          {body}
        </button>
      )}
    </li>
  );
}

// The visible height: shrinks when the on-screen keyboard opens (iOS keeps the
// layout viewport, and so 100dvh, at full height). Null before mount.
//
// Never more than the layout viewport: an installed iPhone app whose status
// bar is not translucent can report a visual viewport (and 100dvh) as tall
// as the whole screen while the page itself starts below the status bar, so
// a page that tall overflows by the status bar's height and its bottom line
// ("Create an account") ends up under the home indicator.
function useVisibleHeight(): number | null {
  const [height, setHeight] = useState<number | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    const update = () =>
      setHeight(
        Math.min(
          vv ? vv.height : Infinity,
          window.innerHeight,
          document.documentElement.clientHeight || Infinity,
        ),
      );
    update();
    (vv ?? window).addEventListener("resize", update);
    return () => (vv ?? window).removeEventListener("resize", update);
  }, []);
  return height;
}

// Below this visible height (a phone with the keyboard up) the mark steps
// aside so the field and its suggestions sit at the top of what is visible.
const COMPACT_BELOW_PX = 620;

const fieldClass =
  "w-full rounded-xl border border-gray-800 bg-surface px-4 py-3.5 text-base text-foreground placeholder-gray-600 outline-none transition-colors focus:border-gray-600";


// How long a sign-in may look pending before the page gives up waiting for
// the navigation (offline, or a navigation the browser dropped) and resets.
const PENDING_RESET_MS = 20_000;

export default function LoginForm({ passwordKey }: { passwordKey: string | null }) {
  const searchParams = useSearchParams();
  // Read once: the one-off params (error, signup, password) leave the
  // address bar right after (below), so an icon saved from here, or a later
  // launch, never shows a stale error.
  const [errorCode] = useState(() => searchParams.get("error"));
  const message = errorCode ? ERROR_MESSAGES[errorCode] : null;
  const isNotice = !!errorCode && NOTICE_CODES.has(errorCode);
  // Where to land after sign-in (set by the auth gate); same-origin paths only.
  const next = safeNextPath(searchParams.get("next"));

  const [oauthHandle, setOauthHandle] = useState("");
  const [pending, setPending] = useState(false);
  // The suggestion being signed in with: it replaces the field and button.
  const [chosen, setChosen] = useState<Suggestion | null>(null);
  const [pwHandle, setPwHandle] = useState("");
  const [password, setPassword] = useState("");
  const [pwLoading, setPwLoading] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const passwordSectionRef = useRef<HTMLElement>(null);
  // "Create an account": open on arrival when a sign-up start came back
  // failed (?signup=<provider id>, or ?signup=error).
  const [signupParam] = useState(() => searchParams.get("signup"));
  const [signupOpen, setSignupOpen] = useState(signupParam !== null);
  const signupFailed = signupProviderById(signupParam);
  const passwordForm = passwordKey !== null;
  // One-off params leave the address bar once read: an error or a failed
  // sign-up start (shown from state above), and the operator's key
  // (?password=<key>, production testing only; the form keeps it to send
  // with the sign-in). `next` stays: the sign-in still needs it.
  useEffect(() => {
    const url = new URL(window.location.href);
    const drop = ["error", "signup", ...(passwordKey ? ["password"] : [])].filter((k) => url.searchParams.has(k));
    if (!drop.length) return;
    for (const k of drop) url.searchParams.delete(k);
    window.history.replaceState(window.history.state, "", url.toString());
  }, [passwordKey]);
  // Read after mount (localStorage isn't there during the server render).
  const [accounts, setAccounts] = useState<RememberedAccount[]>([]);
  const [editingAccounts, setEditingAccounts] = useState(false);
  useEffect(() => {
    setAccounts(readRememberedAccounts());
  }, []);
  // Back from the authorization page restores this page from the back/forward
  // cache still "Signing in…"; reset it.
  useEffect(() => {
    const reset = (e: PageTransitionEvent) => {
      if (e.persisted) {
        setPending(false);
        setChosen(null);
      }
    };
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => {
      setPending(false);
      setChosen(null);
    }, PENDING_RESET_MS);
    return () => clearTimeout(timer);
  }, [pending]);

  // Which accounts work (src/lib/client/signinDesign.ts: ?signin= and ?ph=,
  // read after mount, as they live in the URL and the tab).
  const [infoStyle, setInfoStyle] = useState<SigninInfo>("info");
  const [phStyle, setPhStyle] = useState<SigninPlaceholder>("name");
  useEffect(() => {
    setInfoStyle(signinInfo());
    setPhStyle(signinPlaceholder());
  }, []);
  const [infoOpen, setInfoOpen] = useState(false);

  const visibleHeight = useVisibleHeight();
  const compact = visibleHeight !== null && visibleHeight < COMPACT_BELOW_PX;

  // A picked suggestion: show it as the sign-in in progress and navigate at
  // once (the same GET the form sends; the handle, which the guest check and
  // the authorization page's login hint use).
  function signInAs(account: Suggestion) {
    setChosen(account);
    setPending(true);
    const params = new URLSearchParams();
    if (next) params.set("next", next);
    params.set("handle", account.handle);
    window.location.assign(`/api/auth/login?${params}`);
  }

  function continueWithPassword(handle: string) {
    setPwHandle(handle);
    // Focus the password (keyboard up on iOS too, since this runs from the
    // tap) and bring the form into view.
    requestAnimationFrame(() => {
      passwordRef.current?.focus();
      passwordSectionRef.current?.scrollIntoView({ block: "nearest" });
    });
  }

  async function onPasswordLogin(e: React.FormEvent) {
    e.preventDefault();
    setPwLoading(true);
    setPwError(null);
    try {
      await apiJson(
        "/api/auth/password-login",
        { method: "POST", json: { handle: pwHandle.trim(), password, key: passwordKey } },
        "Login failed",
      );
      window.location.href = next ?? "/";
    } catch (err) {
      setPwError(err instanceof Error ? err.message : "Login failed");
    } finally {
      setPwLoading(false);
    }
  }

  return (
    <div
      className="flex min-h-[100dvh] flex-1 flex-col bg-background text-foreground"
      style={visibleHeight ? { minHeight: visibleHeight } : undefined}
    >
      <main
        className="mx-auto flex w-full max-w-sm flex-1 flex-col px-6 pt-[max(env(safe-area-inset-top),1.25rem)]"
        // Clear of the install banner while it shows (InstallPrompt sets the
        // variable to the room it takes, safe area included).
        style={{ paddingBottom: "max(env(safe-area-inset-bottom), 1.25rem, var(--install-banner-space, 0px))" }}
      >
        {!compact && (
          <>
            <div className="min-h-8 flex-[5]" />
            <div className="flex flex-col items-center">
              <TvlogMark className="h-[76px] w-[76px] text-foreground" />
              <h1 className="mt-3 text-[28px] font-bold leading-none tracking-tight">
                tvlog
              </h1>
            </div>
            <div className="min-h-10 flex-[2]" />
          </>
        )}
        {compact && <h1 className="sr-only">tvlog</h1>}

        {accounts.length > 0 && !compact && (
          <section aria-labelledby="remembered-heading" className="mb-6">
            <div className="relative flex min-h-11 items-center justify-center">
              <h2 id="remembered-heading" className="text-sm text-gray-500">
                {editingAccounts ? "Remove from this device" : "Continue as"}
              </h2>
              <button
                type="button"
                onClick={() => setEditingAccounts((v) => !v)}
                className="absolute -right-3 top-0 flex min-h-11 items-center px-3 text-sm text-gray-500 transition-colors hover:text-gray-200"
              >
                {editingAccounts ? "Done" : "Edit"}
              </button>
            </div>
            <ul className="-mx-1 mt-1 flex flex-wrap justify-center gap-x-2 gap-y-3">
              {accounts.map((account) => (
                <RememberedAccountTile
                  key={account.did}
                  account={account}
                  next={next}
                  editing={editingAccounts}
                  onPassword={passwordForm ? continueWithPassword : null}
                  onForget={(did) => setAccounts(forgetAccount(did))}
                />
              ))}
            </ul>
            <p className="mt-5 text-center text-sm text-gray-500">
              Or use a different account
            </p>
          </section>
        )}

        {chosen ? (
          <div
            role="status"
            className="flex min-h-[116px] flex-col justify-center"
          >
            <p className="px-2 text-sm text-gray-500">Signing in</p>
            <div className="mt-2 flex min-h-[52px] items-center gap-3 rounded-lg bg-white/[0.06] px-2 py-1.5">
              <SuggestionAvatar s={chosen} size={44} />
              <span className="min-w-0 flex-1 leading-tight">
                {chosen.displayName && (
                  <span className="block truncate text-[15px] text-gray-100">
                    {chosen.displayName}
                  </span>
                )}
                <span className="block truncate text-sm text-gray-500">
                  {chosen.handle}
                </span>
              </span>
              <Spinner />
            </div>
          </div>
        ) : (
          <form
            action="/api/auth/login"
            method="get"
            onSubmit={() => setPending(true)}
            className="flex flex-col gap-3"
          >
            {next && <input type="hidden" name="next" value={next} />}
            <div>
              <HandleTypeahead
                value={oauthHandle}
                onChange={(v) => {
                  // The field already shows an "@": one typed or pasted
                  // before the handle is dropped (the login route drops it
                  // too, for anything that gets past this).
                  setOauthHandle(v.replace(/^\s*@/, ""));
                  // Typing brings suggestions, which take the same place.
                  setInfoOpen(false);
                }}
                onPick={signInAs}
                pending={pending}
                at
                placeholder={SIGNIN_PLACEHOLDERS[phStyle]}
                describedBy={infoStyle === "line" ? "signin-line" : undefined}
                trailing={
                  infoStyle === "info" ? (
                    <AccountsInfo open={infoOpen} onOpenChange={setInfoOpen} />
                  ) : undefined
                }
              />
              {infoStyle === "line" && (
                <p id="signin-line" className="mt-2 px-1 text-[13px] leading-snug text-gray-500">
                  <AccountsInfoText />
                </p>
              )}
            </div>
            {message && !pending && (
              <p
                role={isNotice ? "status" : "alert"}
                className={`text-center text-sm ${isNotice ? "text-gray-400" : "text-red-300/90"}`}
              >
                {message}
              </p>
            )}
            <button
              type="submit"
              disabled={pending}
              className="flex items-center justify-center gap-2 rounded-xl bg-gray-100 px-4 py-3.5 text-base font-medium text-black transition-colors hover:bg-white disabled:bg-gray-100/70"
            >
              {pending && <Spinner />}
              {pending ? "Signing in…" : "Sign in"}
            </button>
          </form>
        )}

        <div className="min-h-10 flex-[4]" />

        <div className={`text-center ${pending ? "invisible" : ""}`}>
          <button
            type="button"
            onClick={() => setSignupOpen(true)}
            aria-haspopup="dialog"
            className="min-h-11 px-3 text-sm text-gray-500 transition-colors hover:text-gray-300"
          >
            Create an account
          </button>
        </div>

        {passwordForm && (
          // Testing only (see ./page.tsx): never rendered for people.
          <section
            ref={passwordSectionRef}
            aria-label="Password sign-in for testing"
            className="mt-6"
          >
            <form onSubmit={onPasswordLogin} className="flex flex-col gap-3">
              <input
                type="text"
                inputMode="email"
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                aria-label="Handle or DID"
                required
                value={pwHandle}
                onChange={(e) => setPwHandle(e.target.value)}
                placeholder="Handle or DID"
                className={fieldClass}
              />
              <input
                ref={passwordRef}
                type="password"
                autoComplete="current-password"
                aria-label="Password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password"
                className={fieldClass}
              />
              {pwError && (
                <p role="alert" className="px-1 text-sm text-red-300/90">
                  {pwError}
                </p>
              )}
              <button
                type="submit"
                disabled={pwLoading}
                className="rounded-xl border border-gray-700 px-4 py-3.5 text-base font-medium text-gray-200 transition-colors hover:border-gray-500 hover:text-white disabled:opacity-50"
              >
                {pwLoading ? "Signing in…" : "Sign in with password (testing)"}
              </button>
            </form>
          </section>
        )}
      </main>
      {signupOpen && (
        <SignupSheet
          onClose={() => setSignupOpen(false)}
          next={next}
          failed={signupFailed}
        />
      )}
    </div>
  );
}
