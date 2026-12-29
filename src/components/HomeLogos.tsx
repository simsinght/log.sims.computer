"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { ShowLogo } from "@/lib/showLogo";

/** When the home asks for the logos it rendered without (ms after mount), and the one ask after it. */
const FIRST_ASK_MS = 2500;
const SECOND_ASK_MS = 6000;

const Settled = createContext<ReadonlyMap<number, ShowLogo | null>>(new Map());

/**
 * Around the home's tiles: when the page rendered while some tiles' logos
 * were still being picked (`pending`, src/lib/showLogo.ts), asks once for
 * them ~2.5 s after mount (GET /api/home-logos: what the server knows by
 * then, Map lookups) and at most once more ~6 s later for those still
 * unknown; then stops. The tiles (TileTitle) take a settled logo and fade
 * it in over their text title. Nothing at all when every logo was known.
 */
export function HomeLogos({ pending, children }: { pending: number[]; children: ReactNode }) {
  const [settled, setSettled] = useState<ReadonlyMap<number, ShowLogo | null>>(new Map());
  const key = pending.join(",");
  useEffect(() => {
    const ids = key ? key.split(",").map(Number) : [];
    if (ids.length === 0) return;
    const ctrl = new AbortController();
    const timers: ReturnType<typeof setTimeout>[] = [];
    const ask = async (want: number[]): Promise<number[]> => {
      try {
        const res = await fetch(`/api/home-logos?ids=${want.join(",")}`, { signal: ctrl.signal, cache: "no-store" });
        if (!res.ok) return [];
        const body = (await res.json()) as { logos?: Record<string, ShowLogo | null> };
        const got = body.logos ?? {};
        setSettled((m) => {
          const next = new Map(m);
          for (const [id, logo] of Object.entries(got)) next.set(Number(id), logo);
          return next;
        });
        return want.filter((id) => !(String(id) in got));
      } catch {
        // Left the page, offline or refused: the next view has them.
        return [];
      }
    };
    timers.push(
      setTimeout(() => {
        void ask(ids).then((left) => {
          if (left.length > 0 && !ctrl.signal.aborted) timers.push(setTimeout(() => void ask(left), SECOND_ASK_MS));
        });
      }, FIRST_ASK_MS),
    );
    return () => {
      ctrl.abort();
      timers.forEach(clearTimeout);
    };
  }, [key]);
  return <Settled.Provider value={settled}>{children}</Settled.Provider>;
}

/** A tile's logo that arrived after the page rendered (HomeLogos), else undefined. */
export function useSettledLogo(tmdbId: number | undefined): ShowLogo | undefined {
  const m = useContext(Settled);
  return tmdbId === undefined ? undefined : (m.get(tmdbId) ?? undefined);
}
