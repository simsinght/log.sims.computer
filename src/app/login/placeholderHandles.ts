// The sign-in field's placeholder (./HandlePlaceholder): "your.domain or "
// stays put, then one handle per "Create an account" provider, in the same
// order (src/lib/signupProviders.ts), shown in turn. The first handle is the
// server render's.
export const PLACEHOLDER_PREFIX = "your.domain or ";
export const PLACEHOLDER_HANDLES = ["you.bsky.social", "you.blacksky.app", "you.eurosky.social"] as const;

// One cycle: the handle holds, fades out, is swapped while transparent, and
// fades back in (6.4 s in all).
export const PLACEHOLDER_HOLD_MS = 4000;
export const PLACEHOLDER_FADE_MS = 1200;
