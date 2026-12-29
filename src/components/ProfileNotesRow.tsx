import Link from "next/link";
import { ChevronRightIcon } from "@/components/ui/icons/ChevronRightIcon";

/**
 * A profile's Notes row, at the very bottom below every section, yours and
 * everyone else's alike: one plain full-width row "Notes  12 ›" (the
 * Settings "Find friends" row's look; its bottom margin clears the floating
 * corner buttons) to the notes list. `count`: the notes this viewer may see
 * (src/lib/authorNotes.ts). Nothing at all at zero.
 */
export default function ProfileNotesRow({ count, href }: { count: number; href: string }) {
  if (count <= 0) return null;
  return (
    <Link
      href={href}
      prefetch={false}
      className="mb-20 mt-8 flex min-h-11 items-center justify-between border-y border-gray-800/70 py-1 text-sm font-medium text-gray-200 transition-colors hover:text-white"
      data-profile-notes
    >
      Notes
      <span className="flex items-center gap-1.5 text-gray-500">
        <span className="tabular-nums">{count}</span>
        <ChevronRightIcon className="h-4 w-4" />
      </span>
    </Link>
  );
}
