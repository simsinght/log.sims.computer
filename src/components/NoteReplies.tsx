"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";
import { ReplyIcon } from "@/components/ui/icons/ReplyIcon";
import { showToast } from "@/components/Toaster";
import { startFriendsGrant } from "@/components/NoteVisibility";
import { apiFetch, readJson } from "@/lib/client/apiFetch";
import { initials, shortAgo } from "@/lib/format";
import { profileHref } from "@/lib/routes";
import type { NoteAudience } from "@/lib/likes";

/** What a note row hands its replies (src/lib/replies.ts replyView, plus the note). */
export interface NoteRepliesProps {
  /** The note's author and their log's rkey. */
  author: string;
  rkey: string;
  audience: NoteAudience;
  /** Replies this viewer may see (the row's count). */
  count: number;
  /** The signed-in viewer (for "Sign in again"). */
  viewer: string;
  /** What the note is on, for labels ("S2E9"). */
  label: string;
}

interface ReplyItem {
  replier: string;
  rkey: string;
  name: string;
  handle: string | null;
  avatar: string | null;
  text: string;
  createdMs: number;
  own: boolean;
  friends: boolean;
  /** Optimistic: not saved yet. */
  pending?: boolean;
}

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

/** The thread's anchor: a reply notification links to `<page>#replies-<rkey>`, which opens it. */
export function repliesAnchor(rkey: string): string {
  return `replies-${rkey}`;
}

/**
 * Replies on one note row: `button` (a speech bubble with the count, for the
 * row's meta line beside the heart) and `thread` (inline under the note:
 * replies oldest first, then the composer), sharing one open state. Both
 * null without props (a private note, no index). The thread loads when
 * first opened; a link to `#replies-<rkey>` opens it on arrival.
 */
export function useNoteReplies(props: NoteRepliesProps | null | undefined): { button: ReactNode; thread: ReactNode } {
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(props?.count ?? 0);
  const rkey = props?.rkey;
  useEffect(() => {
    if (!rkey) return;
    if (window.location.hash === `#${repliesAnchor(rkey)}`) setOpen(true);
  }, [rkey]);
  if (!props) return { button: null, thread: null };
  const button = (
    <button
      type="button"
      onClick={() => setOpen((o) => !o)}
      aria-expanded={open}
      aria-label={`${count ? `${count} ${count === 1 ? "reply" : "replies"}` : "Reply"} on the note on ${props.label}`}
      className={`-my-3 -mr-2 flex min-h-11 shrink-0 items-center gap-1 px-2 text-xs tabular-nums transition-colors active:opacity-70 ${
        open ? "text-gray-300" : "text-gray-600 hover:text-gray-400"
      }`}
      data-note-replies={count}
    >
      <ReplyIcon size={13} className="block" />
      {count ? <span className="text-gray-500">{count}</span> : null}
    </button>
  );
  const thread = open ? <ReplyThread {...props} onCount={setCount} /> : null;
  return { button, thread };
}

function Avatar({ url, name }: { url: string | null; name: string }) {
  return (
    <span className="relative inline-flex h-4 w-4 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#2a2a2a] text-[8px] font-semibold leading-none text-gray-300">
      {url ? (
        <Image src={url} alt="" fill sizes="16px" loading="lazy" className="object-cover" />
      ) : (
        <span aria-hidden>{initials(name).slice(0, 1)}</span>
      )}
    </span>
  );
}

/**
 * The open thread: a hairline on the left, no cards. A friends-only note's
 * thread says "Friends" once, quietly, so the audience is plain.
 */
function ReplyThread({
  author,
  rkey,
  audience,
  viewer,
  label,
  onCount,
}: NoteRepliesProps & { onCount: (n: number) => void }) {
  const [replies, setReplies] = useState<ReplyItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const load = useCallback(
    async (retry: boolean) => {
      try {
        const res = await fetch(
          `/api/replies?author=${encodeURIComponent(author)}&rkey=${encodeURIComponent(rkey)}&audience=${audience}`,
        );
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as { replies?: ReplyItem[]; partial?: boolean };
        const list = body.replies ?? [];
        setReplies((have) => [...list, ...(have ?? []).filter((r) => r.pending)]);
        // Friends' replies still on their way: once more, shortly.
        if (body.partial && retry) setTimeout(() => void load(false), 2_000);
      } catch {
        setFailed(true);
      }
    },
    [author, rkey, audience],
  );
  useEffect(() => {
    void load(true);
  }, [load]);
  useEffect(() => {
    if (replies !== null) onCount(replies.filter((r) => !r.pending).length);
  }, [replies, onCount]);
  // Arriving from a notification: the thread in view.
  useEffect(() => {
    if (replies !== null && window.location.hash === `#${repliesAnchor(rkey)}`) {
      ref.current?.scrollIntoView({ block: "center" });
    }
  }, [replies, rkey]);

  async function remove(item: ReplyItem) {
    setReplies((list) => (list ?? []).filter((r) => r.rkey !== item.rkey));
    try {
      const res = await apiFetch(`/api/replies?rkey=${encodeURIComponent(item.rkey)}`, { method: "DELETE" });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? "");
    } catch (err) {
      setReplies((list) => [...(list ?? []), item].sort((a, b) => a.createdMs - b.createdMs));
      showToast(err instanceof Error && err.message ? err.message : "Couldn't delete the reply", "warning");
    }
  }

  return (
    <div
      ref={ref}
      id={repliesAnchor(rkey)}
      className="ml-1 mt-2 scroll-mt-24 border-l border-gray-800 pl-3"
      data-reply-thread={audience}
    >
      {audience === "friends" && <p className="pb-1 text-xs text-gray-600">Friends</p>}
      {replies === null && !failed && <p className="py-1 text-xs text-gray-600">Loading…</p>}
      {failed && <p className="py-1 text-xs text-gray-500">Couldn&apos;t load replies.</p>}
      {replies && replies.length > 0 && (
        <ul>
          {replies.map((r) => (
            <ReplyRow key={r.rkey} item={r} onDelete={() => void remove(r)} />
          ))}
        </ul>
      )}
      <Composer
        author={author}
        rkey={rkey}
        audience={audience}
        viewer={viewer}
        label={label}
        onPending={(item) => setReplies((list) => [...(list ?? []), item])}
        onSaved={(tempKey, item) => setReplies((list) => (list ?? []).map((r) => (r.rkey === tempKey ? item : r)))}
        onFailed={(tempKey) => setReplies((list) => (list ?? []).filter((r) => r.rkey !== tempKey))}
      />
    </div>
  );
}

function ReplyRow({ item, onDelete }: { item: ReplyItem; onDelete: () => void }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => setNow(Date.now()), []);
  return (
    <li className={`py-1.5 ${item.pending ? "opacity-60" : ""}`} data-reply={item.own ? "own" : "other"}>
      <div className="flex items-center gap-1.5 text-xs text-gray-500">
        <Link
          href={profileHref(item.handle ?? item.replier)}
          prefetch={false}
          className="flex min-w-0 shrink items-center gap-1 text-gray-400 transition-colors hover:text-gray-200"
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
        {item.own && !item.pending && (
          <button
            type="button"
            onClick={onDelete}
            className="-my-3 -mr-2 ml-auto min-h-11 px-2 text-xs text-gray-600 transition-colors hover:text-red-300"
          >
            Delete
          </button>
        )}
      </div>
      <p className="whitespace-pre-wrap break-words pt-0.5 text-sm leading-relaxed text-gray-300">{item.text}</p>
    </li>
  );
}

/**
 * One line that grows to a few ("Reply…"), Send as a text action. Return
 * inserts a line break (Cmd/Ctrl+Return sends). Send is off when empty or
 * over the limit; a quiet counter shows near it. Optimistic: the reply
 * appears at once and goes again if the save fails (the text comes back).
 */
function Composer({
  author,
  rkey,
  audience,
  viewer,
  label,
  onPending,
  onSaved,
  onFailed,
}: Omit<NoteRepliesProps, "count"> & {
  onPending: (item: ReplyItem) => void;
  onSaved: (tempKey: string, item: ReplyItem) => void;
  onFailed: (tempKey: string) => void;
}) {
  const [value, setValue] = useState("");
  const [sending, setSending] = useState(false);
  const [signIn, setSignIn] = useState<null | "reply" | "friends">(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const n = graphemes(value.trim());
  const over = n > MAX;

  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
  }, [value]);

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
    <div className="pt-2">
      <div className="flex items-end gap-2">
        <label htmlFor={id} className="sr-only">
          Reply to the note on {label}
        </label>
        <textarea
          id={id}
          ref={ta}
          value={value}
          rows={1}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void send();
            }
          }}
          placeholder="Reply…"
          className="block max-h-32 min-h-9 flex-1 resize-none border-0 border-b border-gray-800 bg-transparent px-0 py-1.5 text-base leading-snug text-gray-100 placeholder-gray-600 outline-none focus:border-gray-500"
          data-reply-composer
        />
        <button
          type="button"
          onClick={() => void send()}
          disabled={!value.trim() || over || sending}
          className="-mr-2 min-h-11 shrink-0 px-2 text-sm font-semibold text-white transition-colors hover:text-gray-200 disabled:text-gray-600"
        >
          Send
        </button>
      </div>
      {n >= NEAR && (
        <p className={`pt-1 text-right text-xs tabular-nums ${over ? "text-red-300" : "text-gray-600"}`}>
          {n}/{MAX}
        </p>
      )}
      {signIn && (
        <p role="status" className="flex items-center gap-1 pt-1 text-xs text-gray-500">
          Sign in again to reply.
          <button type="button" onClick={startSignIn} className="font-semibold text-gray-200 underline-offset-2 hover:underline">
            Sign in
          </button>
        </p>
      )}
    </div>
  );
}
