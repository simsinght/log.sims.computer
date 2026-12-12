/**
 * Process shutdown hooks: run once, on the first SIGTERM or SIGINT.
 *
 * Next's standalone server already handles those signals itself: it stops
 * accepting connections, waits for in-flight requests, then exits
 * (node_modules/next/dist/server/lib/start-server.js; skipped only with
 * NEXT_MANUAL_SIG_HANDLE). The hooks here run alongside it, synchronously,
 * so background work (stream sockets, timers, job leases) stops at once
 * instead of running on while the last requests drain. They must not
 * keep the process alive: Next exits when the requests are done.
 *
 * State lives on globalThis ("__tvlogShutdown"): the instrumentation bundle
 * and the route chunks each load their own copy of this module, and there
 * must be one set of hooks and one pair of listeners per process.
 *
 * No imports, so scripts loaded under Node's strip-types can use it too.
 */

interface ShutdownState {
  stopping: boolean;
  hooks: (() => void)[];
  installed: boolean;
}

function state(): ShutdownState {
  const g = globalThis as unknown as Record<string, ShutdownState | undefined>;
  return (g.__tvlogShutdown ??= { stopping: false, hooks: [], installed: false });
}

/** True once a SIGTERM/SIGINT has been received. */
export function isShuttingDown(): boolean {
  return state().stopping;
}

function runHook(fn: () => void): void {
  try {
    fn();
  } catch {
    // A hook's failure must not stop the others or the exit.
  }
}

function runShutdown(): void {
  const s = state();
  if (s.stopping) return;
  s.stopping = true;
  for (const fn of s.hooks.splice(0)) runHook(fn);
}

/**
 * Run `fn` once on the first SIGTERM/SIGINT (at once if one already came).
 * Synchronous; errors are swallowed. Installs the signal listeners on first
 * use.
 */
export function onShutdown(fn: () => void): void {
  const s = state();
  if (s.stopping) {
    runHook(fn);
    return;
  }
  s.hooks.push(fn);
  if (s.installed) return;
  s.installed = true;
  process.on("SIGTERM", runShutdown);
  process.on("SIGINT", runShutdown);
}
