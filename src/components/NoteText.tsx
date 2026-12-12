/**
 * A note's text wherever notes are listed (the profile Notes list, Activity,
 * the notes sections on show / season / episode pages): at most six lines,
 * cut with an ellipsis that trails the sixth line itself (a plain CSS line
 * clamp, `.note-clamp` in globals.css; no "more" control).
 *
 * Paragraphs (text between blank lines) are separate blocks spaced a line
 * apart, so the space between them looks as before but is never a line of
 * its own the clamp could end on (which left the ellipsis alone on an empty
 * line); single line breaks inside a paragraph are kept.
 */
export default function NoteText({
  text,
  id,
  className = "",
}: {
  text: string;
  id?: string;
  className?: string;
}) {
  const paragraphs = text.split(/\n\s*\n/).map((p) => p.replace(/^\n+|\n+$/g, ""));
  return (
    <span
      id={id}
      className={`note-clamp whitespace-pre-wrap break-words text-sm leading-relaxed text-gray-300 ${className}`}
    >
      {paragraphs.map((p, i) => (
        <span key={i} className={`block ${i > 0 ? "mt-[1.625em]" : ""}`}>
          {p}
        </span>
      ))}
    </span>
  );
}
