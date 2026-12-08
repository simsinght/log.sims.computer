/**
 * People lists (Find friends, Following): DIDs → what a row shows (name,
 * handle, avatar) and how the viewer stands with each. Names and avatars
 * are the cached public Bluesky profiles the Friends row keeps
 * (friends/server.ts profilesFor: fetched for these accounts only, 25 per
 * request, one request at a time), else the handle the appview has for an
 * account that signed in here, else the DID.
 */
import { getStore } from "@/lib/appview/service";
import { profilesFor } from "@/lib/friends/server";

export interface Person {
  did: string;
  handle: string | null;
  name: string;
  avatar: string | null;
  iFollow: boolean;
  followsYou: boolean;
}

/** Rows for `dids` (in that order, de-duplicated), at most `max`. */
export async function peopleFor(
  dids: string[],
  rel: { following: ReadonlySet<string>; followers: ReadonlySet<string> },
  max = 100,
): Promise<Person[]> {
  const list = [...new Set(dids)].slice(0, max);
  const profiles = await profilesFor(list);
  const store = getStore();
  return list.map((did) => {
    const p = profiles.get(did);
    let handle = p?.handle ?? null;
    if (!handle) {
      try {
        handle = store?.getAccount(did)?.handle ?? null;
      } catch {
        handle = null;
      }
    }
    return {
      did,
      handle,
      name: p?.displayName || handle || did,
      avatar: p?.avatar ?? null,
      iFollow: rel.following.has(did),
      followsYou: rel.followers.has(did),
    };
  });
}
