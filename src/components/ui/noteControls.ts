// The heart and reply controls on a note (note rows on show, season and
// episode pages, Activity, your notes, and the note page): a 20px glyph in a
// hit area of at least 44×44 CSS px. The negative block margin keeps the row
// as tall as the glyph; a group of them at a row's right edge sits in
// `noteControlsEnd`, which pulls the last glyph's padding back to the edge.

/** The glyph's size (HeartIcon / ReplyIcon `size`). */
export const NOTE_GLYPH = 20;

/** One control (a button or link): 44px tall and at least 44px wide, the count beside the glyph. */
export const noteControl =
  "-my-3 flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 px-3 text-sm tabular-nums transition-colors active:opacity-70";

/** The controls' group at a row's right edge. */
export const noteControlsEnd = "-mr-3 flex shrink-0";
