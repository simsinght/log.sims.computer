"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiFetch, apiJson, readJson } from "@/lib/client/apiFetch";
import { profileHref } from "@/lib/routes";
import { POSTER_ROW_SECTION_GAP } from "@/components/PosterRow";
import { followChipClass } from "@/components/FollowButton";

const outlined =
  "inline-flex items-center rounded-full border border-gray-700 px-4 py-1.5 text-sm font-semibold text-gray-200 transition-colors hover:border-gray-500 hover:text-white disabled:opacity-50";
const textButton = "text-sm transition-colors disabled:opacity-50";

async function setBluesky(on: boolean): Promise<number> {
  const body = await apiJson<{ found: number }>(
    "/api/suggestions/bluesky",
    { method: on ? "PUT" : "DELETE" },
    "Something went wrong",
  );
  return typeof body.found === "number" ? body.found : 0;
}

// After "Sign in again" from the question: finish Follow all once back.
// Session storage, never the URL (a link must not be able to follow anyone).
const PENDING_FOLLOW_ALL = "tvlog.pendingFollowAll";

type FollowAllBody = {
  followed?: number;
  names?: { did: string; handle: string | null; name: string }[];
  stopped?: boolean;
  reauth?: boolean;
  error?: string;
};

/** "Following Alex Garcia." / "Following A and B." / "Following 12 people." (names link to profiles when ≤ 3). */
function FollowedLine({ body }: { body: FollowAllBody }) {
  const n = body.followed ?? 0;
  if (n === 0) {
    return <p className="text-sm text-gray-400">{body.stopped ? "Couldn’t follow anyone just now. Try Find friends." : "No one you follow on Bluesky is here yet."}</p>;
  }
  const names = body.names ?? [];
  const link = (p: { did: string; handle: string | null; name: string }) => (
    <Link key={p.did} href={profileHref(p.handle ?? p.did)} prefetch={false} className="font-semibold text-gray-200 hover:text-white">
      {p.name}
    </Link>
  );
  const rest = body.stopped ? (
    <>
      {" "}More in{" "}
      <Link href="/settings/friends" prefetch={false} className="text-gray-200 hover:text-white">
        Find friends
      </Link>
      .
    </>
  ) : null;
  if (n <= 3 && names.length === n) {
    const parts = names.map(link);
    const joined =
      parts.length === 1 ? parts : parts.length === 2 ? [parts[0], " and ", parts[1]] : [parts[0], ", ", parts[1], " and ", parts[2]];
    return (
      <p className="text-sm text-gray-400" data-follow-all-result>
        Following {joined}.{rest}
      </p>
    );
  }
  return (
    <p className="text-sm text-gray-400" data-follow-all-result>
      Following {n} people.{rest}
    </p>
  );
}

/**
 * The home's one-time question, where the rows sit, for an account that
 * hasn't answered: "Follow the people you know?" Nothing is read from
 * Bluesky before a tap. Follow all: opts in and follows, on the server,
 * everyone they follow on Bluesky who is on tvlog and not followed yet
 * (src/lib/followAll.ts), then says who in one line (gone on the next
 * visit). Choose: opts in and opens Find friends. Not now: remembered, never
 * asked again (Find friends keeps its button). A sign-in without the follow
 * grant signs in again and finishes Follow all once back.
 */
export function BlueskyPrompt({ first = false, viewer }: { first?: boolean; viewer: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<FollowAllBody | null>(null);
  const [gone, setGone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resumed = useRef(false);

  async function followAll(afterSignIn = false) {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch("/api/suggestions/follow-all", { method: "POST" });
      const body = (await readJson<FollowAllBody>(res)) as FollowAllBody;
      if (res.status === 403 && body.reauth) {
        if (afterSignIn) {
          setError("Couldn’t follow yet. Try again later.");
          return;
        }
        try {
          window.sessionStorage.setItem(PENDING_FOLLOW_ALL, "1");
        } catch {
          // then it just isn't finished automatically
        }
        window.location.href = `/api/auth/login?handle=${encodeURIComponent(viewer)}&next=${encodeURIComponent("/")}`;
        return;
      }
      if (!res.ok) throw new Error(body.error ?? "Something went wrong");
      setResult(body);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  // Back from signing in for Follow all: finish it, once.
  useEffect(() => {
    if (resumed.current) return;
    resumed.current = true;
    let pending = false;
    try {
      pending = window.sessionStorage.getItem(PENDING_FOLLOW_ALL) === "1";
      if (pending) window.sessionStorage.removeItem(PENDING_FOLLOW_ALL);
    } catch {
      pending = false;
    }
    if (pending) void followAll(true);
    // Once per mount, by design.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function choose() {
    setBusy(true);
    try {
      await setBluesky(true);
      router.push("/settings/friends");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
      setBusy(false);
    }
  }

  async function notNow() {
    setBusy(true);
    try {
      await setBluesky(false);
      setGone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  if (gone) return null;
  return (
    <section aria-labelledby="bsky-prompt" className={first ? "" : POSTER_ROW_SECTION_GAP} data-bluesky-prompt>
      {result ? (
        <FollowedLine body={result} />
      ) : (
        <>
          <p id="bsky-prompt" className="text-sm font-semibold text-gray-200">
            Follow the people you know?
          </p>
          <p className="mt-0.5 text-balance text-sm text-gray-500">Follows everyone you follow on Bluesky who is on tvlog.</p>
          <div className="mt-1 flex items-center gap-5">
            <button
              type="button"
              onClick={() => void followAll()}
              disabled={busy}
              className={`${textButton} -my-2 py-2 font-semibold text-white hover:text-gray-300`}
            >
              {busy ? "Following…" : "Follow all"}
            </button>
            <button
              type="button"
              onClick={() => void choose()}
              disabled={busy}
              className={`${textButton} -my-2 py-2 text-gray-300 hover:text-white`}
            >
              Choose
            </button>
            <button
              type="button"
              onClick={() => void notNow()}
              disabled={busy}
              className={`${textButton} -my-2 py-2 text-gray-500 hover:text-gray-300`}
            >
              Not now
            </button>
          </div>
        </>
      )}
      {error && <p className="mt-1 text-xs text-red-300">{error}</p>}
    </section>
  );
}

/** Find friends, before opting in: the plain button and what it does. */
export function BlueskyOptIn() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div>
      <button
        type="button"
        disabled={busy}
        className={outlined}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await setBluesky(true);
            router.refresh();
          } catch (err) {
            setError(err instanceof Error ? err.message : "Something went wrong");
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Checking…" : "Find people I follow on Bluesky"}
      </button>
      <p className="mt-2 text-sm text-gray-500">
        tvlog reads your public Bluesky follows to suggest people who are here. Nothing is followed for you.
      </p>
      {error && <p className="mt-1 text-xs text-red-300">{error}</p>}
    </div>
  );
}

/** Find friends, while opted in: turns it off and deletes the stored list. */
export function BlueskyOptOut() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      className={`${textButton} text-gray-500 hover:text-gray-300`}
      onClick={async () => {
        setBusy(true);
        try {
          await setBluesky(false);
          router.refresh();
        } catch {
          // stays on; the button can be tapped again
        } finally {
          setBusy(false);
        }
      }}
    >
      Stop suggesting from Bluesky
    </button>
  );
}

/** "Follow all" for 2+ suggestions: one tvlog follow record each, in turn. */
export function FollowAll({ dids }: { dids: string[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (dids.length < 2) return null;
  return (
    <div className="flex flex-col items-end">
      <button
        type="button"
        disabled={busy}
        className={`${followChipClass} border-gray-600 text-gray-200 hover:border-gray-400 hover:text-white`}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            for (const did of dids) {
              await apiJson("/api/follow", { method: "PUT", json: { did } }, "Couldn't follow everyone");
            }
          } catch (err) {
            setError(err instanceof Error ? err.message : "Something went wrong");
          } finally {
            setBusy(false);
            router.refresh();
          }
        }}
      >
        {busy ? "Following…" : "Follow all"}
      </button>
      {error && <p className="mt-1 text-xs text-red-300">{error}</p>}
    </div>
  );
}
