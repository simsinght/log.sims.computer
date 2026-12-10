"use client";

import { useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PosterRowSection, POSTER_ROW_SECTION_GAP } from "@/components/PosterRow";
import { Avatar } from "@/components/FriendsRow";
import { CloseIcon } from "@/components/ui/icons/CloseIcon";
import { friendsWhat } from "@/lib/friends/feed";
import { apiFetch } from "@/lib/client/apiFetch";
import { initials } from "@/lib/format";
import { episodeHref, profileHref, showHref } from "@/lib/routes";
import type { SuggestionCard } from "@/lib/friends/server";

/**
 * "People you know" on the home, under Following: people on tvlog the
 * viewer doesn't follow and hasn't hidden — who follow them on tvlog, or
 * (only if they asked) whom they follow on Bluesky (src/lib/friends/core.ts
 * suggestionsWithin). The Following row's card: what they've been watching
 * lately when they have public logs (still + "3 eps Show"), else their
 * avatar in the art's frame. Under it, their name (to their profile) and a
 * Follow text action; over the art's corner, a small x that hides them for
 * good. Following moves them into Following (the page refreshes).
 */
export default function PeopleYouKnowRow({ people, first = false }: { people: SuggestionCard[]; first?: boolean }) {
  const router = useRouter();
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [followed, setFollowed] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);

  const toggle = (set: Set<string>, did: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(did);
    else next.delete(did);
    return next;
  };

  async function follow(did: string) {
    setBusy(did);
    setFollowed((s) => toggle(s, did, true));
    try {
      const res = await apiFetch("/api/follow", { method: "PUT", json: { did } });
      if (!res.ok) throw new Error();
      router.refresh();
    } catch {
      setFollowed((s) => toggle(s, did, false));
    } finally {
      setBusy(null);
    }
  }

  async function dismiss(did: string) {
    setHidden((s) => toggle(s, did, true));
    try {
      const res = await apiFetch("/api/suggestions/dismiss", { method: "POST", json: { did } });
      if (!res.ok) throw new Error();
    } catch {
      setHidden((s) => toggle(s, did, false));
    }
  }

  const shown = people.filter((p) => !hidden.has(p.did));
  return (
    <PosterRowSection
      id="people-you-know"
      heading="People you know"
      shape="still"
      eager={3}
      className={first ? "" : POSTER_ROW_SECTION_GAP}
      data-people-you-know
      items={shown.map((p) => {
        const it = p.item;
        const profile = profileHref(p.handle ?? p.did);
        const what = it ? friendsWhat(it) : null;
        const isFollowed = followed.has(p.did);
        return {
          key: p.did,
          href: it ? (it.episodes > 1 ? showHref(it.tmdbId) : episodeHref(it.tmdbId, it.season, it.episode)) : profile,
          posterUrl: it?.posterUrl ?? null,
          stillUrl: it?.stillUrl ?? null,
          backdropUrl: it?.backdropUrl ?? null,
          label: it ? `${p.name}: ${it.title}, ${what}` : p.name,
          art: it ? undefined : (
            <div className="flex aspect-video w-full items-center justify-center rounded-md bg-raised">
              <span className="relative flex h-12 w-12 items-center justify-center overflow-hidden rounded-full bg-[#2a2a2a] text-base font-semibold text-gray-400">
                {p.avatar ? (
                  <Image src={p.avatar} alt="" fill sizes="48px" loading="lazy" className="object-cover" />
                ) : (
                  <span aria-hidden>{initials(p.name).slice(0, 1)}</span>
                )}
              </span>
            </div>
          ),
          overlay: (
            <button
              type="button"
              onClick={() => void dismiss(p.did)}
              aria-label={`Hide ${p.name}`}
              className="flex h-8 w-8 items-center justify-center"
            >
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-black/60 text-gray-300">
                <CloseIcon className="h-3 w-3" strokeWidth={2.5} />
              </span>
            </button>
          ),
          byline: (
            <div className="flex h-4 items-center gap-2">
              <Link
                href={profile}
                prefetch={false}
                className="flex min-w-0 flex-1 items-center gap-1 text-xs leading-4 text-gray-400 hover:text-gray-200"
              >
                <Avatar url={p.avatar} name={p.name} />
                <span className="min-w-0 truncate">{p.name}</span>
              </Link>
              <button
                type="button"
                onClick={() => void follow(p.did)}
                disabled={isFollowed || busy === p.did}
                aria-label={isFollowed ? `Following ${p.name}` : `Follow ${p.name}`}
                className={`-my-2 shrink-0 py-2 text-xs font-semibold leading-4 ${isFollowed ? "text-gray-500" : "text-white hover:text-gray-300"}`}
              >
                {isFollowed ? "Following" : "Follow"}
              </button>
            </div>
          ),
          caption: (
            <p className="h-4 truncate text-xs leading-4 text-gray-200">
              {it ? (
                <>
                  <span className="text-gray-500">{what}</span> {it.title}
                </>
              ) : (
                <span className="text-gray-500">{p.followsYou ? "Follows you" : "On tvlog"}</span>
              )}
            </p>
          ),
        };
      })}
    />
  );
}
