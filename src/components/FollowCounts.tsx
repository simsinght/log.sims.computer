import Link from "next/link";

/**
 * The quiet line under a profile's @handle: "Following N · Followers N"
 * (plus "Friends N" on your own profile), each part a link to that person's
 * list page, each only when above zero; nothing at all when every part is
 * zero. `followsYou` (someone else's profile) adds a quiet "Follows you"
 * on its own line under the counts.
 */
export default function FollowCounts({
  parts,
  followsYou = false,
}: {
  parts: { label: string; n: number; href: string }[];
  followsYou?: boolean;
}) {
  const shown = parts.filter((p) => p.n > 0);
  if (shown.length === 0 && !followsYou) return null;
  return (
    <>
      {shown.length > 0 && (
        <p className="max-w-full text-balance text-[13px] leading-5 text-gray-500" data-follow-counts>
          {shown.map((p, i) => (
            <span key={p.label} className="whitespace-nowrap">
              {i > 0 && <span aria-hidden> · </span>}
              {/* pointer-events-auto: on phones the profile header rides up into
              the app header's row with pointer-events: none (.title-in-header,
              so the wordmark under it stays tappable); its own controls opt
              back in. The padding makes a ≥ 32px target without moving text. */}
          <Link href={p.href} prefetch={false} className="pointer-events-auto -my-2 inline-block py-2 hover:text-gray-300">
                {p.label} <span className="font-semibold text-gray-300">{p.n.toLocaleString("en-US")}</span>
              </Link>
            </span>
          ))}
        </p>
      )}
      {/* Its own line, so the counts never compete with it for width. */}
      {followsYou && <p className="text-[13px] leading-5 text-gray-500">Follows you</p>}
    </>
  );
}
