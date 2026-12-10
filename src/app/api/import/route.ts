import { NextRequest, NextResponse } from "next/server";
import { writeFile, unlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { homeDest, spaceHomeRecords } from "@/lib/ownLists";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { resolveRouting } from "@/lib/atproto/routing";
import { getSession } from "@/lib/session";
import { makeSource } from "@/lib/import/source";
import { parseExport } from "@/lib/import/parse";
import { computePlan } from "@/lib/import/importer";
import {
  beginJob,
  isActive,
  prepareJob,
  removeJob,
  summaryFields,
} from "@/lib/import/job";
import { tierFor } from "@/lib/tiers/server";
import { testLoginCredentials } from "@/lib/debugRoutes";
import { GUEST_IMPORT_MAX_BYTES } from "@/lib/tiers/limits";

export const runtime = "nodejs";
// Upload + preview: the export is parsed and planned against the account
// (nothing written) and parked for confirmation (job phase "ready"); the
// client shows the summary, including everything that isn't TV, and starts
// it with POST /api/import/start { scope: "all" | "lists" }.
//
// The read-side plan (listing existing records for idempotency) can run a while
// on a large account; the import itself continues in the background after we
// respond, so this only bounds the parse + plan.
export const maxDuration = 300;

// Preview-only: the "Load sample export" affordance is available under the exact
// same gate as /api/auth/test-login. Re-checked server-side so the sample path
// can never be driven in production even if the client asks for it.
function sampleImportEnabled(): boolean {
  return testLoginCredentials() !== null;
}

const FIXTURE_PATH = "test/fixtures/trakt-tiny.zip";

export async function POST(request: NextRequest) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  const did = agent.did;
  // Friends import at full pace; guests queue for the one guest slot and run
  // slowly (src/lib/import/job.ts). Decided now, from the DID.
  const tier = tierFor(did, (await getSession()).handle);

  // A guest's upload is capped before it is read: it is buffered in memory
  // and unzipped synchronously, so an outsized one would stall every request.
  if (tier === "guest") {
    const length = Number(request.headers.get("content-length") ?? "0");
    if (Number.isFinite(length) && length > GUEST_IMPORT_MAX_BYTES) {
      return NextResponse.json(
        { error: "That export is larger than tvlog can take right now." },
        { status: 413 },
      );
    }
  }

  // Single-flight: one import per session. No await between this check and
  // beginJob, so a concurrent upload can't slip through.
  if (isActive(did)) {
    return NextResponse.json(
      { error: "An import is already running for this account." },
      { status: 409 },
    );
  }
  const job = beginJob(did);

  // A JSON body signals the preview-only sample import (the committed fixture is
  // read server-side); anything else is a real multipart upload from a human.
  const isSample = request.headers
    .get("content-type")
    ?.includes("application/json");

  // The import is TV only, unconditionally (src/lib/import/parse.ts): the
  // export's movies are counted in the summary's moviesSkipped, never written.
  let tmpPath: string | null = null;
  try {
    let sourcePath: string;
    if (isSample) {
      if (!sampleImportEnabled()) {
        removeJob(did);
        return NextResponse.json({ error: "Not available." }, { status: 403 });
      }
      sourcePath = resolve(process.cwd(), FIXTURE_PATH);
      if (!existsSync(sourcePath)) {
        removeJob(did);
        return NextResponse.json(
          { error: "Sample export not found." },
          { status: 500 },
        );
      }
    } else {
      // An upload can arrive with a multipart header and no body (a Safari
      // bug the client works around); formData() then throws. Say what
      // happened and log only the two headers that prove it.
      let file: FormDataEntryValue | null = null;
      try {
        const form = await request.formData();
        file = form.get("file");
      } catch {
        file = null;
      }
      if (!(file instanceof Blob) || file.size === 0) {
        console.warn("[import] upload arrived empty or unreadable", {
          contentType: request.headers.get("content-type")?.split(";")[0],
          contentLength: request.headers.get("content-length"),
        });
        removeJob(did);
        return NextResponse.json(
          { error: "The upload arrived empty. Choose the file again and retry." },
          { status: 400 },
        );
      }
      if (tier === "guest" && file.size > GUEST_IMPORT_MAX_BYTES) {
        removeJob(did);
        return NextResponse.json(
          { error: "That export is larger than tvlog can take right now." },
          { status: 413 },
        );
      }
      // Persist the upload to a temp file so the shared reader can stream entries
      // out with `unzip -p`; deleted as soon as parsing finishes so the private
      // export never lingers on disk.
      const bytes = Buffer.from(await file.arrayBuffer());
      tmpPath = join(tmpdir(), `trakt-import-${randomUUID()}.zip`);
      await writeFile(tmpPath, bytes);
      sourcePath = tmpPath;
    }

    // Identical from here whether the zip came from an upload or the fixture.
    const source = makeSource(sourcePath);
    const entries = source.listEntries();
    const parsed = parseExport(source, entries);

    // Diary records follow the account's routing (its diary space on a spaces
    // PDS, failing closed there); the shelf stays public.
    const routing = await resolveRouting(agent, await getSession());
    // The account's Friends / Private lists (src/lib/listHomes.ts): a Trakt
    // list of the same name gets its new shows there, in its own home.
    const otherHomes = await Promise.all(
      (["friends", "private"] as const).map(async (home) => {
        const r = await spaceHomeRecords(agent, did, home);
        const strip = (x: { uri: string; value: Record<string, unknown> }) => ({ uri: x.uri, cid: "", value: x.value });
        return { dest: homeDest(did, home), lists: r.lists.map(strip), items: r.items.map(strip) };
      }),
    );
    const plan = await computePlan(agent, did, parsed, {
      diary: routing.diary,
      otherHomes,
    });

    // Parked until the user confirms (POST /api/import/start); a guest's may
    // then wait its turn (phase "queued").
    prepareJob(job, agent, did, plan, tier);

    return NextResponse.json({
      ready: true,
      summary: {
        ...summaryFields(plan.counts, job.estimate),
        listItemsToCreate: plan.counts.listItemsToCreate,
        listItemsToUpdate: plan.counts.listItemsToUpdate,
        watchlistParsed: plan.counts.watchlistParsed,
      },
    });
  } catch (err) {
    removeJob(did);
    const message =
      err instanceof Error ? err.message : "Could not read the export file.";
    return NextResponse.json({ error: message }, { status: 400 });
  } finally {
    if (tmpPath) await unlink(tmpPath).catch(() => {});
  }
}
