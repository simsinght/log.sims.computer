import { HeartIcon } from "@/components/ui/icons/HeartIcon";
import { NoteIcon } from "@/components/ui/icons/NoteIcon";
import { RewatchIcon } from "@/components/ui/icons/RewatchIcon";
import type { Glyphs } from "@/lib/friends/server";

/**
 * The quiet glyphs after an Activity entry's "what" (Letterboxd-style, no
 * labels): a note (one the viewer may read), a rewatch, a heart (the person
 * favorited it). Grey, 12px; screen readers get one short phrase.
 */
export default function ActivityGlyphs({ flags, className = "" }: { flags: Glyphs; className?: string }) {
  if (!flags.note && !flags.rewatch && !flags.heart) return null;
  const words = [flags.note && "note", flags.rewatch && "rewatch", flags.heart && "favorite"].filter(Boolean).join(", ");
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 text-gray-500 ${className}`} data-glyphs>
      <span className="sr-only">({words})</span>
      {flags.note && <NoteIcon className="h-3 w-3" />}
      {flags.rewatch && <RewatchIcon className="h-3 w-3" />}
      {flags.heart && <HeartIcon filled className="h-3 w-3" />}
    </span>
  );
}
