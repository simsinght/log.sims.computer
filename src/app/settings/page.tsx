import { getSession } from "@/lib/session";
import { spacesExpectedFor } from "@/lib/atproto/spaces-hosts";
import { refreshSessionMode } from "@/lib/atproto/diaryMode";
import { resolveIdentity } from "@/lib/atproto/identity";
import { spacesSupportFor } from "@/lib/atproto/spaces";
import { NOTES_MESSAGES } from "@/lib/privateNotesSettings";
import { requireAgent } from "@/lib/requireAuth";
import { ownDisplayName } from "@/lib/displayNameServer";
import SettingsClient, { type NotesSetting } from "@/components/SettingsClient";
import { testLoginCredentials } from "@/lib/debugRoutes";
import WhoCanSee from "@/components/WhoCanSee";
import { ownListsSummary } from "@/lib/appview/readers";
import { privacyRows, type ListHome } from "@/lib/listHomes";
import { resolveRouting } from "@/lib/atproto/routing";
import type { Agent } from "@atproto/api";

// "Who can see what": where each kind of data lives for this account. Logs
// and notes follow the diary mode (read routing: the settings record, else
// the host list); lists are counted per home.
async function privacy(
  agent: Agent & { did: string },
  session: Awaited<ReturnType<typeof getSession>>,
  notesShown: boolean,
) {
  const mode = await refreshSessionMode(session).catch(() => null);
  const diaryLocation = mode?.diaryLocation ?? (spacesExpectedFor(session) ? "space" : "repo");
  let watchlistShared = false;
  if (diaryLocation === "space") {
    try {
      watchlistShared = (await resolveRouting(agent, session)).watchlist.mode === "space";
    } catch {
      watchlistShared = false;
    }
  }
  let listCounts: Partial<Record<ListHome, number>> | null = null;
  try {
    const { lists, complete } = await ownListsSummary(agent);
    if (complete || lists.some((l) => l.home && l.home !== "public")) {
      listCounts = {};
      for (const l of lists) listCounts[l.home ?? "public"] = (listCounts[l.home ?? "public"] ?? 0) + 1;
    }
  } catch {
    listCounts = null;
  }
  return privacyRows({
    diaryLocation,
    noteVisibility: mode?.noteVisibility ?? "public",
    notesControl: notesShown ? "#notes-setting-label" : null,
    watchlistShared,
    listCounts,
  });
}

export const dynamic = "force-dynamic";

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
  // handle and DID shown below still come straight from the cookie.
  const agent = await requireAgent();
  const session = await getSession();
  if (!session.did) return null;

  const did = session.did;
  const handle = session.handle ?? did;
  const [notes, displayName] = await Promise.all([notesSetting(session), ownDisplayName(agent)]);
  const rows = await privacy(agent, session, notes !== null && !spacesExpectedFor(session));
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
    <div className="flex-1 bg-[#0a0a0a] text-[#ededed]">
      <div className="container mx-auto max-w-2xl px-4 pb-12 pt-8">
        <h1 className="text-3xl font-bold tracking-tight">Settings</h1>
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
          privacy={<WhoCanSee rows={rows} />}
        />
      </div>
    </div>
  );
}
