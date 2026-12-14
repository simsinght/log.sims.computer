/**
 * The hook a signed-in request calls (src/lib/atproto/agent.ts) so an import
 * waiting for its account (./resume.ts) resumes at the account's next visit.
 * A no-op until resume.ts sets it; the check it runs is a Set lookup.
 *
 * No imports (it sits on every signed-in request's path).
 */
import type { Agent } from "@atproto/api";

type VisitHook = (did: string, agent: Agent) => void;

const KEY = "__tvlogImportVisit";

export function setImportVisitHook(fn: VisitHook): void {
  (globalThis as unknown as Record<string, unknown>)[KEY] = fn;
}

export function noteImportVisit(did: string, agent: Agent): void {
  const fn = (globalThis as unknown as Record<string, VisitHook | undefined>)[KEY];
  if (!fn) return;
  try {
    fn(did, agent);
  } catch {
    // never fail a request over it
  }
}
