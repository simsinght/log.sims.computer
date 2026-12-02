/**
 * Standalone round-trip checks for src/lib/atproto/space-uri.ts, cross-checked
 * against @atproto/syntax (the beta's reference parser for `at:space/` URIs).
 * No test framework: run with `node scripts/space-uri-check.ts` (Node's native
 * TS strip-types). Exits non-zero on any failed assertion.
 */
import { SpaceRef, isSpaceAtUriString, isSpaceRefString } from "@atproto/syntax";
import {
  SPACE_URI_PREFIX,
  formatSpaceRecordUri,
  formatSpaceUri,
  isLegacySpaceUri,
  normalizeSpaceUri,
  parseSpaceRecordUri,
  parseSpaceUri,
} from "../src/lib/atproto/space-uri.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) {
    console.log(`  ok   ${name}`);
  } else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const AUTH = "did:plc:alpha123";
const WRITER = "did:plc:beta456";
const spaceUri = `${SPACE_URI_PREFIX}${AUTH}/at.stim.tv.diary/diary`;
const recordUri = `${spaceUri}/${WRITER}/at.stim.tv.log/3kabc123`;

check("beta prefix is at:space/", SPACE_URI_PREFIX === "at:space/");

// space URI parse -> format round trip
const sp = parseSpaceUri(spaceUri);
check("space parse authority", sp.authority === AUTH, sp);
check("space parse type", sp.type === "at.stim.tv.diary", sp);
check("space parse skey", sp.skey === "diary", sp);
check("space format round-trips", formatSpaceUri(sp) === spaceUri, formatSpaceUri(sp));

// record URI parse -> format round trip
const rp = parseSpaceRecordUri(recordUri);
check("record parse writerDid", rp.writerDid === WRITER, rp);
check("record parse collection", rp.collection === "at.stim.tv.log", rp);
check("record parse rkey", rp.rkey === "3kabc123", rp);
check("record format round-trips", formatSpaceRecordUri(rp) === recordUri, formatSpaceRecordUri(rp));

// agrees with the SDK's own parser (what the PDS uses: SpaceRef.parse)
check("@atproto/syntax: space URI is a valid space-ref", isSpaceRefString(spaceUri));
check("@atproto/syntax: record URI is a valid space AT URI", isSpaceAtUriString(recordUri));
const ref = SpaceRef.parse(spaceUri);
check(
  "@atproto/syntax: SpaceRef parts match",
  ref.spaceDid === AUTH && ref.spaceType === "at.stim.tv.diary" && ref.skey === "diary",
  ref,
);
const sdkRecord = ref.recordUri(WRITER, "at.stim.tv.log", "3kabc123").toString();
check("@atproto/syntax: recordUri matches formatSpaceRecordUri", sdkRecord === recordUri, sdkRecord);

// legacy alpha URIs (stored before the beta) parse, and normalize to the beta form
const legacy = `at://${AUTH}/space/at.stim.tv.diary/diary`;
const legacyAts = `ats://${AUTH}/space/at.stim.tv.diary/diary`;
const legacyRecord = `${legacy}/${WRITER}/at.stim.tv.log/3kabc123`;
check("legacy at:// parses", parseSpaceUri(legacy).authority === AUTH);
check("legacy ats:// parses", parseSpaceUri(legacyAts).skey === "diary");
check("legacy record URI parses", parseSpaceRecordUri(legacyRecord).rkey === "3kabc123");
check("normalize legacy -> beta", normalizeSpaceUri(legacy) === spaceUri, normalizeSpaceUri(legacy));
check("normalize ats:// -> beta", normalizeSpaceUri(legacyAts) === spaceUri);
check("normalize is idempotent", normalizeSpaceUri(spaceUri) === spaceUri, normalizeSpaceUri(spaceUri));
check("legacy is NOT a beta space-ref", !isSpaceRefString(legacy));
check("isLegacySpaceUri(legacy)", isLegacySpaceUri(legacy) && isLegacySpaceUri(legacyAts));
check("!isLegacySpaceUri(beta)", !isLegacySpaceUri(spaceUri));

// malformed inputs throw
function throws(fn: () => unknown): boolean {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}
check("rejects non-at URI", throws(() => parseSpaceUri("https://example.com/space/x/y")));
check("rejects a public repo URI", throws(() => parseSpaceUri(`at://${AUTH}/at.stim.tv.log/3kabc123`)));
check("rejects legacy without space marker", throws(() => parseSpaceUri(`at://${AUTH}/repo/x/y`)));
check("rejects empty segment", throws(() => parseSpaceUri(`${SPACE_URI_PREFIX}${AUTH}//diary`)));
check("rejects record URI as space URI", throws(() => parseSpaceUri(recordUri)));
check("rejects space URI as record URI", throws(() => parseSpaceRecordUri(spaceUri)));

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
