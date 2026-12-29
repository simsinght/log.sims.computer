/**
 * The genres on the show page's year line ("2023 · Crime · Drama"): TMDB's
 * genres in its order, less Animation (TMDB TV genre 16: plain to see in
 * the art, and it pushed long lines to a third row), at most YEAR_LINE_GENRES.
 * A show whose only genre is Animation shows none. Only the displayed line:
 * history's genre filter and the stored genres are untouched.
 */
export const ANIMATION_GENRE_ID = 16;
export const YEAR_LINE_GENRES = 3;

export function yearLineGenres(genres: { id: number; name: string }[]): string[] {
  return genres
    .filter((g) => g.id !== ANIMATION_GENRE_ID && g.name)
    .slice(0, YEAR_LINE_GENRES)
    .map((g) => g.name);
}
