"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Image from "next/image";
import Link from "next/link";
import { HeartIcon } from "@/components/ui/icons/HeartIcon";
import { Sheet, SheetClose, SheetHandle } from "@/components/ui/Sheet";
import { showToast } from "@/components/Toaster";
import { startFriendsGrant } from "@/components/NoteVisibility";
import { apiFetch, readJson } from "@/lib/client/apiFetch";
import { initials } from "@/lib/format";
import { profileHref } from "@/lib/routes";
import type { LikeView, NoteAudience } from "@/lib/likes";

/** What a note row hands the heart (src/lib/likes.ts likeView, plus the note). */
export interface NoteLikeProps {
  /** The note's author and their log's rkey. */
  author: string;
  rkey: string;
  audience: NoteAudience;
  view: LikeView;
  /** The signed-in viewer (for "Sign in again"). */
  viewer: string;
  /** What the note is on, for labels ("S2E9"). */
  label: string;
}

// Liked: the Favorite heart's rose, but smaller and on the note row (owner's
// choice), so it reads as the same "liked" without being the Favorite control.
const ON = "text-rose-400";
const OFF = "text-gray-600 hover:text-gray-400";

/**
 * The small heart on a note row. Someone else's note: tap to like / unlike
 * (optimistic; a failure flips it back with a toast), with the count when
 * this viewer is told one (public notes; likes.ts). The viewer's own note:
 * the count only when someone liked it, and a tap lists who (a sheet).
 * Nothing at all on your own note nobody has liked.
 */
export default function NoteLike({ author, rkey, audience, view, viewer, label }: NoteLikeProps) {
  const [liked, setLiked] = useState(view.liked);
  const [count, setCount] = useState(view.count);
  const [signIn, setSignIn] = useState<null | "like" | "friends">(null);
  const [listOpen, setListOpen] = useState(false);
  const busy = useRef(false);

  if (!view.canLike) {
    if (!view.canList || !count) return null;
    return (
      <>
        <button
          type="button"
          onClick={() => setListOpen(true)}
          aria-haspopup="dialog"
          aria-label={`${count} ${count === 1 ? "like" : "likes"} on your note for ${label}. Show who`}
          className="-my-3 -mr-2 flex min-h-11 shrink-0 items-center gap-1 px-2 text-xs tabular-nums text-gray-500 transition-colors hover:text-gray-300"
          data-note-like="own"
        >
          <HeartIcon filled size={13} className={`block ${ON}`} />
          {count}
        </button>
        {listOpen && createPortal(<LikersSheet rkey={rkey} label={label} onClose={() => setListOpen(false)} />, document.body)}
      </>
    );
  }

  async function toggle() {
    if (busy.current) return;
    busy.current = true;
    setSignIn(null);
    const next = !liked;
    const before = { liked, count };
    setLiked(next);
    if (count !== null) setCount(Math.max(0, count + (next ? 1 : -1)));
    try {
      const res = next
        ? await apiFetch("/api/likes", { method: "PUT", json: { author, rkey, audience } })
        : await apiFetch(`/api/likes?author=${encodeURIComponent(author)}&rkey=${encodeURIComponent(rkey)}`, { method: "DELETE" });
      const body = await readJson(res);
      if (res.status === 403 && (body.reauth === "like" || body.reauth === "friends")) {
        setLiked(before.liked);
        setCount(before.count);
        setSignIn(body.reauth);
        return;
      }
      if (!res.ok) throw new Error(body.error ?? "");
    } catch (err) {
      setLiked(before.liked);
      setCount(before.count);
      const reason = err instanceof Error && err.message ? err.message : null;
      showToast(reason ?? (next ? "Couldn't like the note" : "Couldn't remove the like"), "warning");
    } finally {
      busy.current = false;
    }
  }

  function startSignIn() {
    if (signIn === "friends") return startFriendsGrant();
    const next = window.location.pathname + window.location.search;
    window.location.href = `/api/auth/login?handle=${encodeURIComponent(viewer)}&next=${encodeURIComponent(next)}`;
  }

  return (
    <span className="relative -my-3 -mr-2 flex shrink-0">
      <button
        type="button"
        onClick={() => void toggle()}
        aria-pressed={liked}
        aria-label={liked ? `Unlike the note on ${label}` : `Like the note on ${label}`}
        className={`flex min-h-11 items-center gap-1 px-2 text-xs tabular-nums transition-colors active:opacity-70 ${liked ? ON : OFF}`}
        data-note-like={liked ? "on" : "off"}
      >
        <HeartIcon filled={liked} size={13} className="block" />
        {count ? <span className="text-gray-500">{count}</span> : null}
      </button>
      {signIn && (
        <span
          role="status"
          className="absolute right-1 top-[34px] z-20 whitespace-nowrap rounded-lg bg-sheet px-2.5 py-1.5 text-xs text-gray-400 shadow-lg ring-1 ring-white/10"
        >
          Sign in again to like.{" "}
          <button type="button" onClick={startSignIn} className="font-semibold text-gray-200 underline-offset-2 hover:underline">
            Sign in
          </button>
        </span>
      )}
    </span>
  );
}

interface Liker {
  did: string;
  name: string;
  handle: string | null;
  avatar: string | null;
}

/** Who liked your note: a small sheet of avatars and names, each opening their profile. */
function LikersSheet({ rkey, label, onClose }: { rkey: string; label: string; onClose: () => void }) {
  const headingId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const [likers, setLikers] = useState<Liker[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    fetch(`/api/likes?rkey=${encodeURIComponent(rkey)}`)
      .then(async (res) => {
        if (!res.ok) throw new Error();
        const body = (await res.json()) as { likers?: Liker[] };
        if (live) setLikers(body.likers ?? []);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [rkey]);
  return (
    <Sheet onClose={onClose} panelRef={panelRef} maxHeight="max-h-[70dvh]" labelledBy={headingId}>
      <div className="shrink-0">
        <SheetHandle />
        <div className="flex items-start justify-between gap-3 px-5 pb-2 pt-4 sm:pt-6">
          <div id={headingId} className="min-w-0">
            <h2 className="text-lg font-semibold leading-tight">Liked by</h2>
            <p className="mt-1 truncate text-sm text-gray-400">Your note on {label}</p>
          </div>
          <SheetClose onClick={onClose} />
        </div>
      </div>
      <div className="sheet-pad-bottom min-h-0 flex-1 overflow-y-auto overscroll-contain px-5">
        {likers === null && !failed && <p className="py-3 text-sm text-gray-500">Loading…</p>}
        {failed && <p className="py-3 text-sm text-red-300">Couldn&apos;t load who liked it.</p>}
        {likers && (
          <ul className="divide-y divide-white/5">
            {likers.map((l) => (
              <li key={l.did}>
                <Link
                  href={profileHref(l.handle ?? l.did)}
                  prefetch={false}
                  onClick={onClose}
                  className="flex min-h-12 items-center gap-3 py-2"
                >
                  <span className="relative inline-flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#2a2a2a] text-xs font-semibold text-gray-300">
                    {l.avatar ? (
                      <Image src={l.avatar} alt="" fill sizes="32px" className="object-cover" />
                    ) : (
                      <span aria-hidden>{initials(l.name).slice(0, 1)}</span>
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] text-gray-100">{l.name}</span>
                    {l.handle && <span className="block truncate text-xs text-gray-500">@{l.handle}</span>}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Sheet>
  );
}
