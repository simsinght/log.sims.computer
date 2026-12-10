import Image from "next/image";
import Link from "next/link";
import FollowButton from "@/components/FollowButton";
import { initials } from "@/lib/format";
import { profileHref } from "@/lib/routes";
import type { Person } from "@/lib/social/people";

/**
 * A plain list of people (Find friends, Following): avatar, name and handle
 * (a link to their profile), a quiet "Follows you", and a small Follow
 * button. No cards, no dividers.
 */
export default function PeopleList({
  people,
  viewer,
  onFollow,
}: {
  people: Person[];
  viewer: string;
  // After any follow from a chip (the welcome opts in on the first).
  onFollow?: () => void;
}) {
  return (
    <ul className="flex flex-col">
      {people.map((p) => (
        <li key={p.did} className="flex min-h-14 items-center gap-3 py-1.5">
          <Link href={profileHref(p.handle ?? p.did)} prefetch={false} className="flex min-w-0 flex-1 items-center gap-3">
            <span className="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-raised text-sm font-semibold text-gray-400">
              {p.avatar ? (
                <Image src={p.avatar} alt="" fill sizes="40px" loading="lazy" className="object-cover" />
              ) : (
                <span aria-hidden>{initials(p.name).slice(0, 1)}</span>
              )}
            </span>
            <span className="min-w-0 leading-tight">
              <span className="block truncate text-[15px] text-gray-100">{p.name}</span>
              <span className="block truncate text-sm text-gray-500">
                {p.handle && p.handle !== p.name ? `@${p.handle}` : null}
                {/* Mutual: the chip says FRIENDS, so no "Follows you". */}
                {p.handle && p.handle !== p.name && p.followsYou && !p.iFollow ? " · " : null}
                {p.followsYou && !p.iFollow ? "Follows you" : null}
              </span>
            </span>
          </Link>
          {p.did === viewer ? (
            // You, in someone else's list: no button.
            <span className="shrink-0 text-sm text-gray-500">You</span>
          ) : (
          <div className="shrink-0">
            <FollowButton
              subject={p.did}
              viewer={viewer}
              initialFollowing={p.iFollow}
              followsYou={p.followsYou}
              name={p.name}
              align="end"
              compact
              onFollow={onFollow}
            />
          </div>
          )}
        </li>
      ))}
    </ul>
  );
}
