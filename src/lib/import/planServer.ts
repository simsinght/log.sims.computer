/**
 * The server's plan for an import: the export against what the account holds
 * now, with the diary where the account keeps it and the account's Friends /
 * Private lists (a Trakt list of the same name gets its new shows there).
 * Used at upload (POST /api/import) and again when a durable job resumes
 * (./resume.ts), so the resumed run skips whatever is already written.
 */
import type { Agent } from "@atproto/api";
import { homeDest, spaceHomeRecords } from "@/lib/ownLists";
import type { WriteDestination } from "@/lib/atproto/write";
import type { ParsedExport } from "./parse.ts";
import { computePlan, type ImportPlan } from "./importer.ts";

export async function planImport(
  agent: Agent,
  did: string,
  parsed: ParsedExport,
  diary: WriteDestination,
): Promise<ImportPlan> {
  const otherHomes = await Promise.all(
    (["friends", "private"] as const).map(async (home) => {
      const r = await spaceHomeRecords(agent, did, home);
      const strip = (x: { uri: string; value: Record<string, unknown> }) => ({ uri: x.uri, cid: "", value: x.value });
      return { dest: homeDest(did, home), lists: r.lists.map(strip), items: r.items.map(strip) };
    }),
  );
  return computePlan(agent, did, parsed, { diary, otherHomes });
}
