/**
 * People lists (Find friends, Following): DIDs → what a row shows (name,
 * handle, avatar) and how the viewer stands with each. Names and avatars
 * are the cached public profiles the Friends row and the members directory
 * keep (friends/server.ts profilesFor: fetched for these accounts only, 25
 * per request, one request at a time). The name is the tvlog display name,
 * else the Bluesky one, else the handle (the appview's for an account that
 * signed in here), else the DID.
 */
import { getStore } from "@/lib/appview/service";
import { profilesFor } from "@/lib/friends/server";
import { friendName } from "@/lib/friends/feed";
import { handleAsName } from "@/lib/displayName";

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
      name: friendName(p) || handleAsName(handle) || did,
      avatar: p?.avatar ?? null,
      iFollow: rel.following.has(did),
      followsYou: rel.followers.has(did),
    };
  });
}
