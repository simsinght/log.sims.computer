/**
 * Destination choice for tvlog's two space-routable record families — diary
 * (at.stim.tv.log) and the shared watchlist. This is the ONE place the
 * public-repo vs space decision is made; records.ts helpers take the resolved
 * routing and never re-derive it.
 *
 * bsky.social (and any account not on the spaces-host allowlist) resolves to
 * all-public with ZERO extra network calls, so its behaviour is byte-identical
 * to before spaces. Since the spaces public beta, Bluesky's own PDSes implement
 * com.atproto.space.* too, so a probe-confirmed capability is NOT enough to
 * route an account into spaces: only the allowlist is.
 *
 * An account on an allowlisted spaces host (./spaces-hosts) never falls back to
 * public: if its spaces capability isn't confirmed, resolveRouting throws
 * SpacesUnavailableError instead, so no diary write can land in the public repo.
 */
import type { Agent } from "@atproto/api";
import type { AppSession } from "@/lib/session";
import { PUBLIC_REPO, type WriteDestination } from "@/lib/atproto/write";
import { spacesExpectedFor } from "@/lib/atproto/spaces-hosts";
import {
  detectSpacesCapability,
  diarySpaceUri,
  errFields,
  watchlistSpaceExists,
  watchlistSpaceUri,
} from "@/lib/atproto/spaces";
import { noteRouting } from "@/lib/appview/service";

export type WatchlistRoute =
  | { mode: "public" }
  | { mode: "space"; spaceUri: string };

export interface RecordRouting {
  ownerDid: string;
  // Diary destination for createWatch/createWatches/listWatches. Own-repo either
  // way, so reads stay plain-Bearer self-ops even in the space.
  diary: WriteDestination;
  watchlist: WatchlistRoute;
}

const PUBLIC_ROUTING = (ownerDid: string): RecordRouting => ({
  ownerDid,
  diary: PUBLIC_REPO,
  watchlist: { mode: "public" },
});

/**
 * Thrown for an account on an allowlisted spaces host when spaces can't be
 * confirmed usable. Its message is user-facing (the log sheet shows it).
 */
export class SpacesUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpacesUnavailableError";
  }
}

type RoutingSession = AppSession & { save?: () => Promise<void> };

// For an allowlisted account, anything short of a confirmed, authorized spaces
// capability must NOT fall back to the public repo. If sign-in's probe was
// inconclusive (or read not-capable), re-probe now; cache a definitive answer
// when the session can be saved (route handlers — server components can't set
// cookies, so there it just re-probes next time).
async function assertSpacesUsable(
  agent: Agent,
  ownerDid: string,
  session: RoutingSession,
): Promise<void> {
  if (session.spacesCapable !== true) {
    const { capable, definitive, unauthorized, error } =
      await detectSpacesCapability(agent, ownerDid);
    if (definitive) {
      session.spacesCapable = capable;
      session.spacesUnauthorized = unauthorized ?? false;
      try {
        await session.save?.();
      } catch {
        // read-only cookie context (server component); harmless
      }
    }
    if (!capable) {
      console.error("[spaces] allowlisted account: spaces unavailable; failing closed", {
        did: ownerDid,
        definitive,
        ...errFields(error),
      });
      throw new SpacesUnavailableError(
        "Couldn't reach your private diary space on your PDS. To keep your diary " +
          "private, tvlog won't fall back to your public repo, so nothing was saved " +
          "or loaded. Try again in a moment; if it keeps failing, sign out and back in.",
      );
    }
  }
  if (session.spacesUnauthorized) {
    // An OAuth token without the spaces grants, or an app-password session
    // (the beta PDS answers every space method 400 InvalidToken "Bad token
    // scope" for those).
    throw new SpacesUnavailableError(
      "tvlog isn't authorized for your private diary space, so nothing was saved " +
        "or loaded. Sign out and back in with your handle (OAuth) to grant access; " +
        "app passwords can't use spaces.",
    );
  }
}

export async function resolveRouting(
  agent: Agent,
  session: RoutingSession,
): Promise<RecordRouting> {
  const ownerDid = agent.did;
  if (!ownerDid) throw new Error("resolveRouting called without an agent DID");

  if (!spacesExpectedFor(session)) {
    // Ordinary (non-allowlisted) account, e.g. bsky.social: always the public
    // repo, whatever its PDS can do. No network call.
    return indexed(PUBLIC_ROUTING(ownerDid));
  }
  // Allowlisted spaces host: the diary is private by design, so fail closed.
  await assertSpacesUsable(agent, ownerDid, session);

  const diary: WriteDestination = {
    kind: "space",
    spaceUri: diarySpaceUri(ownerDid),
  };

  // The shared watchlist is opt-in (owner creates it), so its existence gates
  // routing. A probe failure falls back to public rather than breaking the
  // request.
  let watchlist: WatchlistRoute = { mode: "public" };
  try {
    if (await watchlistSpaceExists(agent, ownerDid)) {
      watchlist = { mode: "space", spaceUri: watchlistSpaceUri(ownerDid) };
    }
  } catch (err) {
    console.error("[spaces] watchlist existence probe failed; routing public", {
      did: ownerDid,
      ...errFields(err),
    });
    watchlist = { mode: "public" };
  }

  return indexed({ ownerDid, diary, watchlist });

  // Appview (shadow mode): register the account / kick a backfill. Returns
  // at once and never throws.
  function indexed(routing: RecordRouting): RecordRouting {
    noteRouting(agent, session, routing);
    return routing;
  }
}
