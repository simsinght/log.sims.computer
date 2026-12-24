/**
 * A per-address limit on signed-out page renders (the preview shells: show,
 * season, episode, person, profile and note pages asked for without a
 * session), so a crawler or a script can't render pages in a loop. Repeat
 * hits are meant to be answered by Cloudflare's cache before they get here
 * (the middleware marks these responses cacheable); this catches what isn't.
 * In memory, per process; refilled on restart.
 */
import { createTokenBuckets } from "@/lib/tiers/bucket";
import { singleton } from "@/lib/singleton";

export const SIGNED_OUT_RENDERS = { capacity: 30, perMinute: 60 };
/** Signed-out image optimizer requests (a page shows a dozen or so). */
export const SIGNED_OUT_IMAGES = { capacity: 120, perMinute: 240 };

function buckets() {
  return singleton("__tvlogSignedOutRenders", () => createTokenBuckets(SIGNED_OUT_RENDERS));
}

function imageBuckets() {
  return singleton("__tvlogSignedOutImages", () => createTokenBuckets(SIGNED_OUT_IMAGES));
}

/** Spends one image request for this address; false when it is over the limit. */
export function takeSignedOutImage(headers: Headers): boolean {
  return imageBuckets().take(clientAddress(headers));
}

/** The client's address as Cloudflare (or the proxy) reports it. */
export function clientAddress(headers: Headers): string {
  const cf = headers.get("cf-connecting-ip")?.trim();
  if (cf) return cf.slice(0, 64);
  const xff = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return (xff || "unknown").slice(0, 64);
}

/** Spends one render for this address; false when it is over the limit. */
export function takeSignedOutRender(headers: Headers): boolean {
  return buckets().take(clientAddress(headers));
}
