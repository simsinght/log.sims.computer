# Ideas for later

Not scheduled; nothing here is built. Feature-specific lists live with their
feature (badges: [badges.md](badges.md#ideas-for-later)).

- **"No longer watching"** (the owner's idea, Dec 2026): a per-show setting to
  mark a show as abandoned, so it leaves the home Watching list and stats
  treat it as dropped, with an optional short note for why you gave up. It
  would be a new optional record or field (additive, no change to existing
  records). Until then the home only lists shows watched in the last 180 days
  (`src/lib/watchingRank.ts`), which hides most abandoned shows on its own.
