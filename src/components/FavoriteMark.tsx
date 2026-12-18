import { HeartIcon } from "@/components/ui/icons/HeartIcon";

/**
 * The small filled heart a list row shows for one of your favorites, as the
 * season page's episode rows do (EpisodeList): 12px, the heart's own colour.
 * No "use client": server and client rows both draw it, so the colour is
 * FavoriteButton's HEART_ON written out (a client module's export can't be
 * read here); scripts/ratings-check.ts keeps them equal.
 */
const HEART_ON = "text-rose-400";
export function FavoriteMark() {
  return (
    <span className="flex shrink-0 items-center" data-row-favorite>
      <HeartIcon filled className={`block h-3 w-3 ${HEART_ON}`} />
      <span className="sr-only">Favorite</span>
    </span>
  );
}
