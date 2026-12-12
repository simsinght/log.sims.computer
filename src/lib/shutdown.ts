/**
 * Process shutdown hooks. Docker stops the container with SIGTERM (node is
 * PID 1, infra/Dockerfile); Next's standalone server answers it by closing
 * the HTTP server, waiting for in-flight requests and exiting. Background work
 * that outlives a request (a running import) registers a hook here to stop
 * taking new work and record where it got to before that exit.
 *
 * Hooks are synchronous and quick: they run on the first SIGTERM/SIGINT, in
 * registration order, before Next's exit can land. Errors are swallowed.
 * State lives on globalThis so dev HMR doesn't register a second set.
 *
 * Erasable TS, no imports (Node strip-types).
 */
interface ShutdownState {
  stopping: boolean;
  hooks: (() => void)[];
  installed: boolean;
}

function state(): ShutdownState {
  const g = globalThis as unknown as { __tvlogShutdown?: ShutdownState };
  g.__tvlogShutdown ??= { stopping: false, hooks: [], installed: false };
  return g.__tvlogShutdown;
}

/** Whether the process has been told to stop. */
export function isShuttingDown(): boolean {
  return state().stopping;
}

/** Runs `fn` once, synchronously, on the first SIGTERM/SIGINT. */
export function onShutdown(fn: () => void): void {
  const s = state();
  s.hooks.push(fn);
  if (s.installed) return;
  s.installed = true;
  const run = () => {
    if (s.stopping) return;
    s.stopping = true;
    for (const h of s.hooks) {
      try {
        h();
      } catch {
        // a hook never stops the others or the exit
      }
    }
  };
  process.on("SIGTERM", run);
  process.on("SIGINT", run);
}
