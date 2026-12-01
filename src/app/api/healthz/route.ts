import { NextResponse } from 'next/server';
import { storageMode } from '@/lib/durableStore';
import { appviewHealth } from '@/lib/appview/service';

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
}

export async function GET(): Promise<NextResponse<HealthCheckResponse>> {
  return NextResponse.json(
    { ok: true, sessions: storageMode(), appview: appviewHealth() },
    { status: 200 },
  );
}
