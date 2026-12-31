"use client";

import { Suspense, use, useEffect, useState } from "react";
import type { Finishes } from "@/lib/seasonFinish";
import type { WatchWhen } from "@/lib/watchDate";
import { historyDate } from "@/lib/timeBuckets";

/**
 * The show page's "Finished" date for a season (`season`) or the show
 * (`season` omitted), from the finishes the page streams in after itself
 * (src/lib/seasonFinish.ts over the diary read it already makes for Notes).
 * Nothing until they arrive, nothing when the date isn't known, and the
 * text only after mount: History's stamp ("Oct 22", "Oct 22, 2021",
 * "Mar 2019", "2019") is in the viewer's timezone, which the server can't
 * know. Rendered as `lead` then, unbroken, `prefix` and the date: a row's
 * "\u00a0· " keeps its dot on the line before when the date wraps.
 * `fallback` stands in while there is no date (a card's "Watched").
 */
export default function FinishedDate({
  finishes,
  season,
  lead = "",
  prefix = "",
  fallback = null,
}: {
  finishes: Promise<Finishes> | undefined;
  season?: number;
  lead?: string;
  prefix?: string;
  fallback?: string | null;
}) {
  if (!finishes) return fallback;
  return (
    <Suspense fallback={fallback}>
      <Resolved finishes={finishes} season={season} lead={lead} prefix={prefix} fallback={fallback} />
    </Suspense>
  );
}

function Resolved({
  finishes,
  season,
  lead,
  prefix,
  fallback,
}: {
  finishes: Promise<Finishes>;
  season?: number;
  lead: string;
  prefix: string;
  fallback: string | null;
}) {
  const all = use(finishes);
  const when: WatchWhen | null = season === undefined ? all.show : (all.seasons[season] ?? null);
  const [text, setText] = useState("");
  const iso = when?.watchedAt ?? "";
  const precision = when?.watchedAtPrecision;
  useEffect(() => {
    setText(iso ? historyDate({ watchedAt: iso, watchedAtPrecision: precision }, new Date()) : "");
  }, [iso, precision]);
  if (!text) return fallback;
  return (
    <>
      {lead}
      <span className="whitespace-nowrap">
        {prefix}
        {text}
      </span>
    </>
  );
}
