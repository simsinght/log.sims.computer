/**
 * Next.js server-start hook. Runs once per server process, before any request.
 * Starts the appview (src/lib/appview/service.ts) — store, Jetstream
 * subscription, reconcile timer — and opens the TMDB response cache's disk
 * tier (src/lib/tmdbCache), on the Node runtime only. Both are no-ops
 * without TVLOG_DATA_DIR and never throw: the app serves either way. Also
 * loads the friend list (src/lib/tiers; in memory only without the data dir),
 * starts the resource-metrics sampler (src/lib/metrics) and resumes stored
 * imports (src/lib/import/resume.ts).
 */
export async function register(): Promise<void> {
  // The import must sit inside this exact check: Next compiles this file for
  // the edge runtime too and only drops the Node-only import (node:fs,
  // node:sqlite) when it is guarded like this.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Each start step's synchronous time, kept for the first metrics sample
    // (`startup.<step>Ms`, counts only): the next deploy says which one is
    // long. Module imports are inside the steps they belong to.
    const { peak, msStart } = await import("@/lib/metrics/counters");
    const registerStarted = msStart();
    let t = msStart();
    const step = (name: import("@/lib/metrics/counters").StartupPhase) => {
      peak(`startup.${name}Ms`, performance.now() - t);
      t = msStart();
    };
    // Fail closed: a production server without a real SESSION_SECRET would
    // seal cookies with the public dev constant (anyone could forge a
    // session for any DID). Refuse to start rather than serve like that.
    const { sessionSecretProblem } = await import("@/lib/sessionOptions");
    const problem = sessionSecretProblem();
    if (problem) {
      console.error(`[startup] FATAL: ${problem}`);
      process.exit(1);
    }
    step("session");
    try {
      // The server's root async context, captured before any request exists:
      // the appview runs its PDS re-reads inside it, so they never inherit a
      // page render's context (whose fetch de-duplication would replay that
      // render's earlier responses to a later re-read of the same URLs).
      const { AsyncLocalStorage } = await import("node:async_hooks");
      const { setRootContext } = await import("@/lib/rootContext");
      setRootContext(AsyncLocalStorage.snapshot());
      // Friends-only notes hear of follow changes from the appview, which
      // doesn't import them: registered before the stream starts.
      const { startFriendsNotes } = await import("@/lib/friendsNotes/server");
      startFriendsNotes();
      step("friendsNotes");
      const { startAppview } = await import("@/lib/appview/service");
      startAppview();
      step("appview");
    } catch (err) {
      console.error("[appview] failed to start", {
        name: err instanceof Error ? err.name : typeof err,
      });
    }
    try {
      // The home's Activity row: a collection-only Jetstream socket for
      // tvlog's logs, follows, favorites, watchlist adds, likes and replies
      // (off with TVLOG_FRIENDS=off or without the appview).
      const { startFriends } = await import("@/lib/friends/server");
      startFriends();
      step("friends");
    } catch (err) {
      console.error("[friends] failed to start", {
        name: err instanceof Error ? err.name : typeof err,
      });
    }
    try {
      // The TMDB response cache's disk tier (fail-soft: memory-only if not).
      const { startTmdbCache } = await import("@/lib/tmdb");
      startTmdbCache();
      step("tmdbCache");
    } catch (err) {
      console.error("[tmdb-cache] failed to start", {
        name: err instanceof Error ? err.name : typeof err,
      });
    }
    try {
      // Resource metrics: counters are always on; this starts the 5-minute
      // sampler and the HTTP route-group counters (fail-soft, unref'd timer).
      const { startMetrics } = await import("@/lib/metrics/server");
      startMetrics();
      step("metrics");
    } catch (err) {
      console.error("[metrics] failed to start", {
        name: err instanceof Error ? err.name : typeof err,
      });
    }
    try {
      // Friends and guests: load the cached follow list and friends.json,
      // then refresh the list in the background (fail-safe: guests).
      const { startTiers } = await import("@/lib/tiers/server");
      startTiers();
      step("tiers");
    } catch (err) {
      console.error("[tiers] failed to start", {
        name: err instanceof Error ? err.name : typeof err,
      });
    }
    try {
      // Imports that were running when the last process stopped continue
      // (src/lib/import/resume.ts); also stops running ones on SIGTERM.
      const { startImportResume } = await import("@/lib/import/resume");
      startImportResume();
      step("imports");
    } catch (err) {
      console.error("[import] resume failed to start", {
        name: err instanceof Error ? err.name : typeof err,
      });
    }
    peak("startup.registerMs", performance.now() - registerStarted);
    // Next preloads every route's modules once register() resolves
    // (experimental.preloadEntriesOnStart); the event loop's first check
    // phase comes after most of it. There: the time since register()
    // (startup.firstTurnMs), the longest event-loop block of the start so
    // far (startup.loopMaxMs), and the histogram starts again, so the first
    // sample's elMaxMs is about serving. A one-shot callback, not a timer.
    const registered = performance.now();
    const { isProduction } = await import("@/lib/config");
    setImmediate(() => {
      peak("startup.firstTurnMs", performance.now() - registered);
      // The middleware is the one module Next doesn't preload: it is
      // required on the first request (production: a ~1.5-2 s block inside
      // the first page request after a start). Required here instead, by
      // the same path Next uses (next-server.js loadNodeMiddleware), so
      // Node's module cache hands Next this copy. Nothing runs from it.
      const m = msStart();
      try {
        const nodeModule = process.getBuiltinModule("node:module") as typeof import("node:module");
        const pathMod = process.getBuiltinModule("node:path") as typeof import("node:path");
        const fsMod = process.getBuiltinModule("node:fs") as typeof import("node:fs");
        const file = pathMod.join(process.cwd(), ".next", "server", "middleware.js");
        if (isProduction() && fsMod.existsSync(file)) {
          nodeModule.createRequire(pathMod.join(process.cwd(), "package.json"))(file);
          peak("startup.middlewareMs", performance.now() - m);
        }
      } catch {
        // Next loads it on the first request, as before
      }
      void import("@/lib/metrics/server")
        .then(({ metricsSampler }) => {
          const max = metricsSampler()?.resetLoop();
          if (typeof max === "number") peak("startup.loopMaxMs", max);
        })
        .catch(() => {});
    });
  }
}
