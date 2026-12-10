"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import PeopleList from "@/components/PeopleList";
import { apiFetch, readJson } from "@/lib/client/apiFetch";
import type { Person } from "@/lib/social/people";

// The list read is bounded on the server; past this the screen gives up and
// goes home (src/lib/welcome.ts).
const GIVE_UP_MS = 5_500;

const primary =
  "flex min-h-11 w-full items-center justify-center rounded-full bg-white px-6 text-base font-semibold text-black transition-colors hover:bg-gray-200 disabled:opacity-60";

/**
 * /welcome, an account's first sign-in here: the people they follow on
 * Bluesky who are already on tvlog, with Follow all (the existing follow-all
 * endpoint: members only, the write budget, a cap) and a Follow chip on
 * each row; a quiet Skip (Continue once they follow anyone). Following
 * anyone opts them in to later "Just joined" tiles; Skip, nobody found, or
 * a read that can't finish in time goes home with nothing kept.
 */
export default function WelcomeScreen({ viewer }: { viewer: string }) {
  const router = useRouter();
  const [people, setPeople] = useState<Person[] | null>(null);
  const [more, setMore] = useState(0);
  const [busy, setBusy] = useState(false);
  const [followedAny, setFollowedAny] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const optedIn = useRef(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let live = true;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), GIVE_UP_MS);
    (async () => {
      try {
        const res = await fetch("/api/welcome", { signal: ctl.signal });
        const body = (await res.json()) as { people?: Person[]; more?: number };
        if (!live) return;
        if (!res.ok || !body.people?.length) return router.replace("/");
        setPeople(body.people);
        setMore(body.more ?? 0);
      } catch {
        if (live) router.replace("/");
      } finally {
        clearTimeout(timer);
      }
    })();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [router]);

  // A chip's follow: they chose someone from the list, so they're in for
  // later suggestions too (once).
  function onFollow() {
    setFollowedAny(true);
    if (optedIn.current) return;
    optedIn.current = true;
    void apiFetch("/api/suggestions/bluesky", { method: "PUT" }).catch(() => {});
  }

  async function followAll() {
    setBusy(true);
    setNote(null);
    try {
      const res = await apiFetch("/api/suggestions/follow-all", { method: "POST" });
      const body = await readJson<{ followed: number; stopped: boolean }>(res);
      if (!res.ok) throw new Error(body.error ?? "Couldn’t follow everyone. Try again.");
      optedIn.current = true;
      setFollowedAny(true);
      setPeople((have) => (have ?? []).map((p) => ({ ...p, iFollow: true })));
      setVersion((v) => v + 1);
      if (body.stopped) setNote("Some weren’t followed yet. Find friends has them.");
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Couldn’t follow everyone. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (people === null) {
    return (
      <div className="flex flex-col items-center pt-24 text-center" role="status" data-welcome-loading>
        <p className="text-sm text-gray-500">Looking for people you know…</p>
      </div>
    );
  }

  const allFollowed = people.every((p) => p.iFollow);
  return (
    <div data-welcome>
      <h1 className="text-2xl font-bold tracking-tight">People you know are here</h1>
      <p className="mt-1 text-sm text-gray-500">From your Bluesky follows.</p>
      <div className="mt-6">
        <PeopleList key={version} people={people} viewer={viewer} onFollow={onFollow} />
        {more > 0 && <p className="mt-2 text-sm text-gray-500">+{more} more</p>}
      </div>
      <div className="sticky bottom-0 -mx-4 mt-6 bg-background/95 px-4 pb-24 pt-3 sm:pb-8">
        {allFollowed || followedAny ? (
          <button type="button" className={primary} onClick={() => router.replace("/")}>
            Continue
          </button>
        ) : (
          <>
            <button type="button" className={primary} disabled={busy} onClick={() => void followAll()}>
              {busy ? "Following…" : "Follow all"}
            </button>
            <button
              type="button"
              onClick={() => router.replace("/")}
              className="mt-2 flex min-h-11 w-full items-center justify-center text-sm text-gray-500 hover:text-gray-300"
            >
              Skip
            </button>
          </>
        )}
        {note && <p className="mt-2 text-center text-xs text-gray-400">{note}</p>}
      </div>
    </div>
  );
}
