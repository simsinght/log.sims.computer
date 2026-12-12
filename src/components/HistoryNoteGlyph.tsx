import { NoteIcon } from "@/components/ui/icons/NoteIcon";

/**
 * /history's "has a note" mark: the Activity rows' note glyph (12px, grey),
 * after a row's second line, labelled for screen readers. Not a link of its
 * own: the row opens the page where the note is.
 */
export default function HistoryNoteGlyph() {
  return (
    <span role="img" aria-label="Has a note" className="shrink-0 text-gray-500" data-history-note>
      <NoteIcon className="h-3 w-3" />
    </span>
  );
}
