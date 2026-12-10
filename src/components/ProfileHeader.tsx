import type { ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";
import ShareButton from "@/components/ShareButton";
import { SettingsIcon } from "@/components/ui/icons/SettingsIcon";

function initial(name: string): string {
  return (name.replace(/^@/, "").trim()[0] ?? "?").toUpperCase();
}

// The account header is the page's title block (shared with loading.tsx).
// Phones: it rides up into the app header's row (.title-in-header): the name
// sits low in that 56px row, right above the @handle (which starts at the
// row's bottom edge), a Share icon sits left of the handle's line, and the
// avatar sits at the column's right edge with a third of its 64px above the
// header's bottom edge (top = 3.5rem - 64px/3 from the block's top, which is
// the page top). The block is as tall as the avatar reaches, so the rows below
// clear it whether or not there is a handle line. Name and handle are padded
// by the avatar's footprint (64px + 12px gap) on BOTH sides, so the centring
// is true page centre and a long name truncates before reaching the avatar or
// the wordmark. Desktop: in normal flow below the header, avatar level with
// the title.
const profileHeaderClass =
  "title-in-header relative flex min-h-[calc(3.5rem_+_128px/3)] flex-col items-center px-[76px] text-center sm:min-h-16 sm:justify-center";
const profileAvatarClass =
  "absolute right-0 top-[calc(3.5rem_-_64px/3)] z-50 h-16 w-16 overflow-hidden rounded-full bg-raised sm:top-0";
export const profilePageClass =
  "container mx-auto max-w-3xl px-4 pb-12 pt-0 sm:pt-6";

export default function ProfileHeader({
  handle,
  displayName,
  avatar,
  sharePath = "/profile",
  readOnly = false,
  counts,
  action,
}: {
  handle: string;
  displayName?: string;
  avatar?: string;
  // Someone else's profile (/profile/<handle>): what Share links to.
  sharePath?: string;
  // Someone else's profile: no Settings beside Share.
  readOnly?: boolean;
  // Right under the @handle line: "Following N · Followers N" (FollowCounts).
  counts?: ReactNode;
  // Someone else's profile: the small Follow control, beside Share.
  action?: ReactNode;
}) {
  const name = displayName?.trim() || handle;
  return (
    <div className={profileHeaderClass}>
      <div className={profileAvatarClass}>
        {avatar ? (
          <Image src={avatar} alt="" fill sizes="64px" className="object-cover" />
        ) : (
          <span
            aria-hidden
            className="flex h-full items-center justify-center text-2xl font-medium text-gray-500"
          >
            {initial(name)}
          </span>
        )}
      </div>
      {/* Share: left of the handle's line, under the wordmark. A 44px
          target whose glyph lines up with the column's left edge. On a
          phone, Settings is in the floating corner (FloatingNav); at desktop
          widths, where there is no floating corner, it sits beside Share. */}
      <ShareButton
        title={`${name} on tvlog`}
        path={sharePath}
        label="Share profile"
        className="pointer-events-auto absolute -left-[11px] top-11 z-50 flex h-11 w-11 items-center justify-center sm:top-1/2 sm:-translate-y-1/2"
      />
      {!readOnly && (
      <Link
        href="/settings"
        prefetch={false}
        aria-label="Settings"
        className="absolute left-[33px] top-1/2 z-50 hidden h-11 w-11 -translate-y-1/2 items-center justify-center text-gray-500 transition-colors hover:text-gray-200 active:text-gray-200 sm:flex"
      >
        <SettingsIcon className="h-[22px] w-[22px]" />
      </Link>
      )}
      <h1
        className="max-w-full truncate pt-6 text-2xl font-bold leading-8 tracking-tight sm:pt-0"
        title={name}
      >
        {name}
      </h1>
      {name !== handle && (
        // With a Follow chip on this line's left (phones), the handle keeps
        // clear of it on both sides, so it stays centred.
        <p className={`max-w-full truncate text-sm text-gray-400 ${action ? "self-stretch px-[50px] sm:px-0" : ""}`}>
          @{handle}
        </p>
      )}
      {/* Beside a Follow chip (phones) the counts keep clear of "Follows you"
          under it, or of the chip itself when there is no handle line. */}
      {counts && action ? (
        <div className={`self-stretch sm:px-0 ${name !== handle ? "px-[30px]" : "px-[50px]"}`}>{counts}</div>
      ) : (
        counts
      )}
      {/* The Follow chip: on Share's line, right of it, centred on the icon
          (phones: Share's 44px row at top-11; desktop: beside Share where
          Settings sits on your own profile). */}
      {action && (
        <div className="pointer-events-auto absolute left-[30px] top-11 z-50 flex h-11 items-center sm:left-[38px] sm:top-1/2 sm:-translate-y-1/2">
          {action}
        </div>
      )}
    </div>
  );
}

/** loading.tsx's placeholder: the same block, so nothing moves on arrival. */
export function ProfileHeaderSkeleton() {
  return (
    <div className={`${profileHeaderClass} animate-pulse`} aria-hidden="true">
      <div className={profileAvatarClass} />
      <div className="flex h-14 items-end pb-1 sm:h-8 sm:items-center sm:pb-0">
        <div className="h-6 w-40 max-w-full rounded bg-raised" />
      </div>
      <div className="mt-1 h-3.5 w-28 max-w-full rounded bg-raised" />
    </div>
  );
}
