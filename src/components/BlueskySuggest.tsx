"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { apiJson } from "@/lib/client/apiFetch";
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
