/**
 * Destination choice for tvlog's space-routable record families — the diary
 * (at.stim.tv.log), its notes, and the shared watchlist. This is the ONE place
 * the public-repo vs space decision is made; records.ts helpers take the
 * resolved routing and never re-derive it.
 *
 * The decision follows the account's diary mode (./diaryMode: its public
 * at.stim.tv.settings record, or the host list when it has none), refreshed
 * here at most every few minutes with one unauthenticated read. A capable PDS
 * is NOT enough to route anything into a space: since the spaces public beta
 * Bluesky's own PDSes implement com.atproto.space.* too.
 *
 * Fail closed, both ways a diary can be private:
 *  - whole diary in a space: if spaces capability isn't confirmed,
 *    resolveRouting throws SpacesUnavailableError, so no diary write can land
 *    in the public repo;
 *  - private notes: `notes.write` is "private" and note writes go to the
 *    space or nowhere; when the mode couldn't be read and nothing was known
 *    before, it is "unavailable" and note writes are refused (logs without a
 *    note still go to the public repo, where they would go anyway).
 */
import type { Agent } from "@atproto/api";
import type { AppSession } from "@/lib/session";
import { PUBLIC_REPO, type WriteDestination } from "@/lib/atproto/write";
import { refreshSessionMode } from "@/lib/atproto/diaryMode";
import { repoNotesRoute, type NotesRoute, type SpacesSupportAnswer } from "@/lib/atproto/privateNotes";
import { friendsRouteFor } from "@/lib/friendsNotes/access";
import { resolveIdentity } from "@/lib/atproto/identity";
import {
  detectSpacesCapability,
  diarySpaceUri,
  spacesSupportFor,
  watchlistSpaceExists,
  watchlistSpaceUri,
} from "@/lib/atproto/spaces";
import { errFields } from "@/lib/errors";
import { singleton } from "@/lib/singleton";

export type WatchlistRoute =
  | { mode: "public" }
  | { mode: "space"; spaceUri: string };

// Where note text goes: defined with the note homes in ./privateNotes.ts.
export type { NotesRoute } from "@/lib/atproto/privateNotes";

export interface RecordRouting {
  ownerDid: string;
  // Diary destination for createWatch/createWatches/listWatches. Own-repo either
  // way, so reads stay plain-Bearer self-ops even in the space.
  diary: WriteDestination;
  notes: NotesRoute;
  watchlist: WatchlistRoute;
}

/**
 * Told about every resolved routing: the appview (src/lib/appview/service.ts
 * noteRouting) registers itself here when it loads, at server start, so this
 * module doesn't import it. Unset (checks, the CLI): nothing is told. The
 * observer returns at once and never throws.
 */
export type RoutingObserver = (
  agent: Agent,
  session: { handle?: string; pdsUrl?: string; oauthClient?: string },
  routing: RecordRouting,
) => void;
const routingObserver = singleton<{ fn?: RoutingObserver }>("__tvlogRoutingObserver", () => ({}));

export function observeRouting(fn: RoutingObserver): void {
  routingObserver.fn = fn;
}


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

// Whether the account's PDS does spaces at all (the unauthenticated check,
// cached per PDS for a day): decides whether Private is offered to a sign-in
// that can't reach the diary space yet (privateNotesAccess). Never throws.
async function pdsSpacesSupport(did: string, session: RoutingSession): Promise<SpacesSupportAnswer> {
  try {
    return await spacesSupportFor(session.pdsUrl ?? (await resolveIdentity(did)).pdsUrl);
  } catch {
    return "unknown";
  }
}

export async function resolveRouting(
  agent: Agent,
  session: RoutingSession,
): Promise<RecordRouting> {
  const ownerDid = agent.did;
  if (!ownerDid) throw new Error("resolveRouting called without an agent DID");

  const mode = await refreshSessionMode(session);

  if (mode.diaryLocation === "repo") {
    // The diary is in the public repo (every account by default, bsky.social
    // included). Only the notes may be elsewhere (repoNotesRoute).
    const [friends, pdsSupport] = await Promise.all([
      friendsRouteFor(agent, session),
      pdsSpacesSupport(ownerDid, session),
    ]);
    const notes = repoNotesRoute(mode, session, diarySpaceUri(ownerDid), friends, pdsSupport);
    if (!notes) {
      // A spaces-client token on an account whose mode can't be read and
      // was never read before: it chose a space for its diary or its notes
      // at some point, and we can't tell which. Don't guess public.
      throw new SpacesUnavailableError(
        "Couldn't check where your diary is kept, so nothing was saved or " +
          "loaded. Try again in a moment.",
      );
    }
    return indexed({
      ownerDid,
      diary: PUBLIC_REPO,
      notes,
      watchlist: { mode: "public" },
    });
  }
  // The whole diary is in a space: private by design, so fail closed.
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

  return indexed({
    ownerDid,
    diary,
    notes: { write: "inline", spaceUri: null },
    watchlist,
  });

  // Appview (shadow mode): register the account / kick a backfill. Returns
  // at once and never throws.
  function indexed(routing: RecordRouting): RecordRouting {
    routingObserver.fn?.(agent, session, routing);
    return routing;
  }
}
