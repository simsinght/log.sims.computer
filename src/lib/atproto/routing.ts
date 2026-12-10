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
import { repoNotesRoute, type FriendsRoute } from "@/lib/atproto/privateNotes";
import { friendsRouteFor } from "@/lib/friendsNotes/access";
import {
  detectSpacesCapability,
  diarySpaceUri,
  watchlistSpaceExists,
  watchlistSpaceUri,
} from "@/lib/atproto/spaces";
import { errFields } from "@/lib/errors";
import { noteRouting } from "@/lib/appview/service";

export type WatchlistRoute =
  | { mode: "public" }
  | { mode: "space"; spaceUri: string };

/**
 * Where note text goes and where private notes are read from.
 *  - write "inline": inside the log record, wherever the diary lives (a
 *    public-notes repo diary, or a whole diary in a space).
 *  - write "private": an at.stim.tv.note in `spaceUri` (the diary space),
 *    rkey = the log's rkey; the public log carries no note. Never the public
 *    record, whatever fails.
 *  - write "unavailable": the account's mode couldn't be read and nothing
 *    was known before; note writes are refused with `message`.
 * `spaceUri` is set whenever private notes can be read for a repo diary
 * (always for "private"; for "inline"/"unavailable" when this session's
 * token reaches the diary space, so notes kept private before the setting was
 * turned off still show). Null for a whole diary in a space.
 * `choice` is set when this session can write a note to either home, so the
 * owner may pick Public / Private per note (canChooseNoteVisibility).
 */
export type NotesRoute = (
  | { write: "inline"; spaceUri: string | null; choice?: boolean }
  | { write: "private"; spaceUri: string; choice?: boolean }
  // Friends-only by default (Settings: Friends): new notes go to the
  // friends space, or are refused when this session can't reach it.
  | { write: "friends"; spaceUri: string | null; choice?: boolean }
  | { write: "unavailable"; spaceUri: string | null; message: string; choice?: undefined }
) & {
  // The account's friends space and this session's access to it
  // (src/lib/friendsNotes/access.ts). Absent for a whole diary in a space.
  friends?: FriendsRoute;
};

export interface RecordRouting {
  ownerDid: string;
  // Diary destination for createWatch/createWatches/listWatches. Own-repo either
  // way, so reads stay plain-Bearer self-ops even in the space.
  diary: WriteDestination;
  notes: NotesRoute;
  watchlist: WatchlistRoute;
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
    const notes = repoNotesRoute(
      mode,
      session,
      diarySpaceUri(ownerDid),
      await friendsRouteFor(agent, session),
    );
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
    noteRouting(agent, session, routing);
    return routing;
  }
}
