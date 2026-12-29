import { NextResponse } from 'next/server';
import { storageMode } from '@/lib/durableStore';
import { appviewHealth } from '@/lib/appview/service';
import { tmdbCacheHealth } from '@/lib/tmdb';
import { tiersHealth } from '@/lib/tiers/server';
import { importQueueHealth } from '@/lib/import/job';
import { resourcesHealth } from '@/lib/metrics/server';
import { friendsHealth } from '@/lib/friends/server';
import { friendsNotesHealth } from '@/lib/friendsNotes/server';
import { backdropPickHealth } from '@/lib/showBackdrop';
import { APP_ORIGINS } from '@/config/hosts';
import { buildInfo } from '@/lib/config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export interface HealthCheckResponse {
  ok: boolean;
  // "durable" when sign-ins are written to TVLOG_DATA_DIR and survive a
  // restart; "memory" when they don't (unset, or the directory isn't writable).
  sessions: 'durable' | 'memory';
  // The appview index (shadow mode). Non-sensitive by design: no DIDs, no
  // record contents — just whether it runs and how current it is.
  appview: ReturnType<typeof appviewHealth>;
  // The TMDB response cache: whether the disk tier is on, its size, and
  // hit/miss counters since process start. No keys, ids or bodies.
  tmdbCache: ReturnType<typeof tmdbCacheHealth>;
  // Friends and guests: counts only, never a DID or handle. friendList is
  // "ok", "stale" (last refresh failed; the cached list is in use) or "none"
  // (no list at all: everyone but the owner and friends.json is a guest).
  tiers: ReturnType<typeof tiersHealth> & ReturnType<typeof importQueueHealth>;
  // Resource use: seven numbers (memory now; CPU, event-loop p99 and max, DB size and
  // Jetstream rate from the last 5-minute sample). The rest is owner-only at
  // /api/metrics.
  resources: ReturnType<typeof resourcesHealth>;
  // The home's Friends row (src/lib/friends): whether it runs, its network
  // socket's state and ages, and row/account counts. Never a DID or handle.
  friends: ReturnType<typeof friendsHealth>;
  // Friends-only notes (src/lib/friendsNotes): spaces, authors with a member
  // sync pending, metadata rows, in-memory text entries. Counts only.
  friendsNotes: ReturnType<typeof friendsNotesHealth>;
  // The show page's backdrop pick (src/lib/showBackdrop.ts): counts only.
  backdropPick: ReturnType<typeof backdropPickHealth>;
  // How many public origins (TVLOG_HOSTS) this instance answers on. A count.
  hosts: number;
  // Which build is running: the commit it was built from (short SHA, or
  // "unknown") and its build id (the one the service worker sees).
  build: { commit: string; id: string };
}

export async function GET(): Promise<NextResponse<HealthCheckResponse>> {
  return NextResponse.json(
    {
      ok: true,
      sessions: storageMode(),
      appview: appviewHealth(),
      tmdbCache: tmdbCacheHealth(),
      tiers: { ...tiersHealth(), ...importQueueHealth() },
      resources: resourcesHealth(),
      friends: friendsHealth(),
      friendsNotes: friendsNotesHealth(),
      backdropPick: backdropPickHealth(),
      hosts: APP_ORIGINS.length,
      build: buildInfo(),
    },
    { status: 200 },
  );
}
