"use client";

import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { showToast } from "@/components/Toaster";
import { startFriendsGrant } from "@/components/NoteVisibility";
import { apiFetch, readJson } from "@/lib/client/apiFetch";
import { useKeyboardLift } from "@/lib/client/useKeyboardLift";
import { initials, shortAgo } from "@/lib/format";
import { MoreIcon } from "@/components/ui/icons/MoreIcon";
import { profileHref } from "@/lib/routes";
import type { NoteAudience } from "@/lib/likes";
import type { ReplyItem } from "@/lib/repliesServer";

/** Optimistic: not saved yet. */
type ThreadItem = ReplyItem & { pending?: boolean };

// The lexicon's limit (graphemes); the counter shows from NEAR on.
const MAX = 1000;
const NEAR = 900;

function graphemes(s: string): number {
  try {
    return [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s)].length;
  } catch {
    return s.length;
  }
}

function Avatar({ url, name }: { url: string | null; name: string }) {
  return (
    <span className="relative inline-flex h-5 w-5 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#2a2a2a] text-[10px] font-semibold leading-none text-gray-300">
      {url ? (
        <Image src={url} alt="" fill sizes="20px" loading="lazy" className="object-cover" />
      ) : (
        <span aria-hidden>{initials(name).slice(0, 1)}</span>
      )}
    </span>
  );
}

export interface NoteThreadProps {
  author: string;
  rkey: string;
  audience: NoteAudience;
  /** The signed-in viewer (for "Sign in again"). */
  viewer: string;
  /** What the note is on, for labels ("S2E9"). */
  label: string;
  initial: ReplyItem[];
  /** Some friends' replies weren't read in time: ask again shortly. */
  partial: boolean;
  /** The saved replies shown (the note's reply count on the page). */
  onCount?: (n: number) => void;
}

export interface NoteThreadHandle {
  /** Focuses the composer (the note's reply control on the page). */
  focus(): void;
}

/**
 * The note page's thread: the replies, oldest first (a hairline between,
 * no cards), and the composer fixed at the bottom, riding above the
 * keyboard. The note at the top says "Friends" once for a friends-only note;
 * the thread doesn't repeat it.
 */
export const NoteThread = forwardRef<NoteThreadHandle, NoteThreadProps>(function NoteThread(
  { author, rkey, audience, viewer, label, initial, partial, onCount },
  ref,
) {
  const [replies, setReplies] = useState<ThreadItem[]>(initial);
  const composer = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => ({ focus: () => composer.current?.focus() }), []);

  const load = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/replies?author=${encodeURIComponent(author)}&rkey=${encodeURIComponent(rkey)}&audience=${audience}`,
      );
      if (!res.ok) return;
      const body = (await res.json()) as { replies?: ReplyItem[] };
      setReplies((have) => [...(body.replies ?? []), ...have.filter((r) => r.pending)]);
    } catch {
      // what the page came with stays
    }
  }, [author, rkey, audience]);

  // Friends' replies still on their way: once more, shortly.
  useEffect(() => {
    if (!partial) return;
    const t = setTimeout(() => void load(), 2_000);
    return () => clearTimeout(t);
  }, [partial, load]);

  const saved = replies.filter((r) => !r.pending).length;
  useEffect(() => onCount?.(saved), [onCount, saved]);

  async function remove(item: ThreadItem) {
    setReplies((list) => list.filter((r) => r.rkey !== item.rkey));
    try {
      const res = await apiFetch(`/api/replies?rkey=${encodeURIComponent(item.rkey)}`, { method: "DELETE" });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? "");
    } catch (err) {
      setReplies((list) => [...list, item].sort((a, b) => a.createdMs - b.createdMs));
      showToast(err instanceof Error && err.message ? err.message : "Couldn't delete the reply", "warning");
    }
  }

  return (
    <>
      {replies.length > 0 && (
        <ul className="divide-y divide-gray-800/70" data-reply-thread={audience}>
          {replies.map((r) => (
            <ReplyRow key={r.rkey} item={r} onDelete={() => void remove(r)} />
          ))}
        </ul>
      )}
      <Composer
        ref={composer}
        author={author}
        rkey={rkey}
        audience={audience}
        viewer={viewer}
        label={label}
        onPending={(item) => {
          setReplies((list) => [...list, item]);
          // The new reply in view above the composer.
          requestAnimationFrame(() => window.scrollTo({ top: document.documentElement.scrollHeight }));
        }}
        onSaved={(tempKey, item) => setReplies((list) => list.map((r) => (r.rkey === tempKey ? item : r)))}
        onFailed={(tempKey) => setReplies((list) => list.filter((r) => r.rkey !== tempKey))}
      />
    </>
  );
});

function ReplyRow({ item, onDelete }: { item: ThreadItem; onDelete: () => void }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => setNow(Date.now()), []);
  return (
    <li className={`py-3 ${item.pending ? "opacity-60" : ""}`} data-reply={item.own ? "own" : "other"}>
      <div className="flex items-center gap-1.5 text-xs text-gray-500">
        <Link
          href={profileHref(item.handle ?? item.replier)}
          prefetch={false}
          className="flex min-w-0 shrink items-center gap-1.5 text-gray-400 transition-colors hover:text-gray-200"
        >
          <Avatar url={item.avatar} name={item.name} />
          <span className="min-w-0 truncate">{item.name}</span>
        </Link>
        {now !== null && (
          <>
            <span className="text-gray-600">·</span>
            <span className="shrink-0 tabular-nums">{item.pending ? "sending" : shortAgo(item.createdMs, now)}</span>
          </>
        )}
        {item.own && !item.pending && <ReplyMenu onDelete={onDelete} />}
      </div>
      <p className="whitespace-pre-wrap break-words pt-1 text-[15px] leading-relaxed text-gray-200">{item.text}</p>
    </li>
  );
}

/**
 * A reply's options behind three quiet dots (only on a reply the viewer may
 * delete): a small menu with "Delete", which acts at once (as the old Delete
 * button did; the reply comes back if the delete fails). Tap outside or
 * Escape closes it; Escape puts focus back on the dots.
 */
function ReplyMenu({ onDelete }: { onDelete: () => void }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    first.current?.focus();
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        button.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <span ref={wrap} className="relative -my-3 -mr-3 ml-auto flex shrink-0">
      <button
        ref={button}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label="Reply options"
        className="flex min-h-11 min-w-11 items-center justify-center text-gray-600 transition-colors hover:text-gray-300"
        data-reply-options
      >
        <MoreIcon size={18} className="block" />
      </button>
      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label="Reply options"
          className="absolute right-2 top-full z-20 -mt-1 min-w-32 rounded-xl bg-sheet py-1 shadow-lg ring-1 ring-white/10"
        >
          <button
            ref={first}
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onDelete();
            }}
            className="flex h-11 w-full items-center px-4 text-left text-[15px] text-red-300 outline-none active:bg-white/[0.12] focus-visible:bg-white/[0.08]"
          >
            Delete
          </button>
        </div>
      )}
    </span>
  );
}

/**
 * The composer, fixed at the bottom of the page (as /history's search bar):
 * one line that grows to a few ("Reply…"), Send as a text action. Return
 * inserts a line break (Cmd/Ctrl+Return sends). While it has focus it rides
 * just above the keyboard. Send is off when empty or over the limit; a quiet
 * counter shows near it. Optimistic: the reply appears at once and goes
 * again if the save fails (the text comes back). A spacer in the flow keeps
 * the last reply clear of it.
 */
const Composer = forwardRef<
  HTMLTextAreaElement,
  Omit<NoteThreadProps, "initial" | "partial" | "onCount"> & {
    onPending: (item: ThreadItem) => void;
    onSaved: (tempKey: string, item: ThreadItem) => void;
    onFailed: (tempKey: string) => void;
  }
>(function Composer({ author, rkey, audience, viewer, label, onPending, onSaved, onFailed }, ref) {
  const [value, setValue] = useState("");
  const [sending, setSending] = useState(false);
  const [focused, setFocused] = useState(false);
  const [signIn, setSignIn] = useState<null | "reply" | "friends">(null);
  const [height, setHeight] = useState(48);
  const ta = useRef<HTMLTextAreaElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => ta.current as HTMLTextAreaElement, []);
  useKeyboardLift(bar, focused);
  const id = useId();
  const n = graphemes(value.trim());
  const over = n > MAX;

  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
  }, [value]);

  // The spacer follows the bar's height (it grows with the text, the counter, "Sign in again").
  useEffect(() => {
    const el = bar.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setHeight(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // As /history's bar: scrolling the page (outside the bar) lowers the keyboard.
  useEffect(() => {
    if (!focused) return;
    const onTouchMove = (e: TouchEvent) => {
      if (!bar.current?.contains(e.target as Node)) ta.current?.blur();
    };
    document.addEventListener("touchmove", onTouchMove, { passive: true });
    return () => document.removeEventListener("touchmove", onTouchMove);
  }, [focused]);

  async function send() {
    const text = value.trim();
    if (!text || over || sending) return;
    setSending(true);
    setSignIn(null);
    const tempKey = `pending-${Date.now()}`;
    onPending({
      replier: viewer,
      rkey: tempKey,
      name: "You",
      handle: null,
      avatar: null,
      text,
      createdMs: Date.now(),
      own: true,
      friends: audience === "friends",
      pending: true,
    });
    setValue("");
    try {
      const res = await apiFetch("/api/replies", { method: "POST", json: { author, rkey, audience, text } });
      const body = await readJson<{ reply: ReplyItem }>(res);
      if (res.status === 403 && (body.reauth === "reply" || body.reauth === "friends")) {
        onFailed(tempKey);
        setValue(text);
        setSignIn(body.reauth);
        return;
      }
      if (!res.ok || !body.reply) throw new Error(body.error ?? "");
      onSaved(tempKey, body.reply as ReplyItem);
    } catch (err) {
      onFailed(tempKey);
      setValue(text);
      showToast(err instanceof Error && err.message ? err.message : "Couldn't send the reply", "warning");
    } finally {
      setSending(false);
    }
  }

  function startSignIn() {
    if (signIn === "friends") return startFriendsGrant();
    const next = window.location.pathname + window.location.search;
    window.location.href = `/api/auth/login?handle=${encodeURIComponent(viewer)}&next=${encodeURIComponent(next)}`;
  }

  return (
    <>
      <div aria-hidden style={{ height: `calc(${height}px + 2.5rem)` }} />
      <div ref={bar} className="note-composer glass-float" data-reply-bar>
        {signIn && (
          <p role="status" className="flex items-center gap-1 px-4 pt-2 text-xs text-gray-300">
            Sign in again to reply.
            <button type="button" onClick={startSignIn} className="font-semibold text-white underline-offset-2 hover:underline">
              Sign in
            </button>
          </p>
        )}
        <div className="flex items-end">
          <label htmlFor={id} className="sr-only">
            Reply to the note on {label}
          </label>
          <textarea
            id={id}
            ref={ta}
            value={value}
            rows={1}
            onChange={(e) => setValue(e.target.value)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void send();
              }
            }}
            placeholder="Reply…"
            // 16px: iOS zooms the page into any smaller field.
            className="block max-h-32 min-h-12 flex-1 resize-none bg-transparent py-3 pl-4 pr-1 text-base leading-snug text-[#f5f5f7] placeholder-gray-400 outline-none"
            data-reply-composer
          />
          <button
            type="button"
            // Keeps the keyboard up while sending.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void send()}
            disabled={!value.trim() || over || sending}
            className="min-h-12 shrink-0 px-4 text-base font-semibold text-white transition-colors hover:text-gray-200 disabled:text-gray-500"
          >
            Send
          </button>
        </div>
        {n >= NEAR && (
          <p className={`px-4 pb-2 text-right text-xs tabular-nums ${over ? "text-red-300" : "text-gray-400"}`}>
            {n}/{MAX}
          </p>
        )}
      </div>
      <div aria-hidden className="note-composer-fade" />
    </>
  );
});
