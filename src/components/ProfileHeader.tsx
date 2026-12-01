import Image from "next/image";
import Link from "next/link";

function initial(name: string): string {
  return (name.replace(/^@/, "").trim()[0] ?? "?").toUpperCase();
}

// The account header is the page's title block (shared with loading.tsx).
// Phones: it rides up into the app header's row (.title-in-header): the name
// sits low in that 56px row, right above the @handle (which starts at the
// row's bottom edge), a settings gear sits left of the handle's line, and the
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
  "absolute right-0 top-[calc(3.5rem_-_64px/3)] z-50 h-16 w-16 overflow-hidden rounded-full bg-[#1c1c1c] sm:top-0";
export const profilePageClass =
  "container mx-auto max-w-3xl px-4 pb-12 pt-0 sm:pt-6";

export default function ProfileHeader({
  handle,
  displayName,
  avatar,
}: {
  handle: string;
  displayName?: string;
  avatar?: string;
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
      {/* Settings: left of the handle's line, under the wordmark. A 44px
          target whose glyph lines up with the column's left edge. */}
      <Link
        href="/settings"
        prefetch={false}
        aria-label="Settings"
        className="pointer-events-auto absolute -left-[11px] top-11 z-50 flex h-11 w-11 items-center justify-center text-gray-500 transition-colors hover:text-gray-200 active:text-gray-200 sm:top-1/2 sm:-translate-y-1/2"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className="h-[22px] w-[22px]"
        >
          <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      </Link>
      <h1
        className="max-w-full truncate pt-6 text-2xl font-bold leading-8 tracking-tight sm:pt-0"
        title={name}
      >
        {name}
      </h1>
      {name !== handle && (
        <p className="max-w-full truncate text-sm text-gray-400">@{handle}</p>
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
        <div className="h-6 w-40 max-w-full rounded bg-[#1c1c1c]" />
      </div>
      <div className="mt-1 h-3.5 w-28 max-w-full rounded bg-[#1c1c1c]" />
    </div>
  );
}
