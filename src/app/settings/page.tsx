import { getSession } from "@/lib/session";
import { spacesExpectedFor } from "@/lib/atproto/spaces-hosts";
import { refreshSessionMode } from "@/lib/atproto/diaryMode";
import { resolveIdentity } from "@/lib/atproto/identity";
import { spacesSupportFor } from "@/lib/atproto/spaces";
import { NOTES_MESSAGES } from "@/lib/privateNotesSettings";
import { requireAgent } from "@/lib/requireAuth";
import { ownDisplayName } from "@/lib/displayNameServer";
import SettingsClient, { type NotesSetting } from "@/components/SettingsClient";
import { Page, PageTitle } from "@/components/ui/Page";
import { testLoginCredentials } from "@/lib/debugRoutes";

export const dynamic = "force-dynamic";

/** TMDB's attribution sentence, word for word (also in the README). */
const TMDB_ATTRIBUTION = "This product uses the TMDB API but is not endorsed or certified by TMDB.";
const TMDB_URL = "https://www.themoviedb.org/";

// The Notes row: shown for a public-repo diary whose PDS supports spaces, or
// might ("unknown": the row still offers Private, and the consent plus the
// authenticated probe decide), and always while notes are private (so
// they can be made public again). Absent when the PDS clearly can't, or the
// whole diary is in a space already.
async function notesSetting(session: Awaited<ReturnType<typeof getSession>>): Promise<NotesSetting | null> {
  if (!session.did) return null;
  try {
    const mode = await refreshSessionMode(session);
    if (mode.diaryLocation === "space") return null;
    const visibility = mode.noteVisibility;
    const pdsUrl = session.pdsUrl ?? (await resolveIdentity(session.did)).pdsUrl;
    const support = await spacesSupportFor(pdsUrl);
    if (support === "unsupported" && visibility === "public") return null;
    return { visibility, support, verified: mode.verified };
  } catch {
    return null;
  }
}

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ notes?: string | string[] }>;
}) {
  // Signed-in only. requireAgent() never throws (a failed restore is treated
  // as signed out → /login), so the old cold-hit crash can't come back; the
  // handle shown below still comes straight from the cookie.
  const agent = await requireAgent();
  const session = await getSession();
  if (!session.did) return null;

  const did = session.did;
  const handle = session.handle ?? did;
  const [notes, displayName] = await Promise.all([notesSetting(session), ownDisplayName(agent)]);
  // True when the whole diary lives in a space; false means the diary is
  // written to the public repo, readable by anyone.
  const spacesExpected = spacesExpectedFor(session);
  // Preview-only affordance: same env gate as /api/auth/test-login. The verify
  // collector can't fill file inputs, so when test credentials are configured
  // the Import section offers a "Load sample export" button instead.
  const sampleImportEnabled = testLoginCredentials() !== null;
  // One line after turning private notes on/off (?notes=<result>).
  const raw = (await searchParams).notes;
  const notesMessage =
    typeof raw === "string" && Object.hasOwn(NOTES_MESSAGES, raw)
      ? NOTES_MESSAGES[raw]
      : null;

  return (
    <Page>
      <div className="container mx-auto max-w-2xl px-4 pb-12 pt-8">
        <PageTitle>Settings</PageTitle>
        <SettingsClient
          handle={handle}
          did={did}
          sampleImportEnabled={sampleImportEnabled}
          spacesCapable={
            // The spaces section (diary members, shared watchlist) is only
            // for a whole diary in a space. A public-repo diary with private
            // notes never gets it: a diary member could read the notes.
            spacesExpected ? (session.spacesCapable ?? null) : false
          }
          publicDiary={!spacesExpected}
          notes={notes}
          notesMessage={notesMessage}
          displayName={displayName}
          blueskyName={session.displayName?.trim() || null}
        />
        {/* TMDB's attribution (API terms §3: their logo, less prominent than
            tvlog's own marks, and the not-endorsed sentence), at the very
            end. The logo is TMDB's official "Primary short (blue)" SVG,
            unaltered, from https://www.themoviedb.org/about/logos-attribution
            (public/tmdb-logo.svg), drawn 14px tall. */}
        <footer className="mt-10" data-tmdb-credit>
          <a
            href={TMDB_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="TMDB (opens themoviedb.org)"
            className="-my-3 inline-flex min-h-11 items-center"
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- a small local static file */}
            <img src="/tmdb-logo.svg" alt="" width={108} height={14} className="h-3.5 w-auto" />
          </a>
          <p className="mt-1 text-xs text-gray-500">{TMDB_ATTRIBUTION}</p>
        </footer>
      </div>
    </Page>
  );
}
