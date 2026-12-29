import type { NextConfig } from "next";
import { execSync } from "node:child_process";

// One build id per `next build`, shared by Next (generateBuildId) and our own
// code (inlined as process.env.TVLOG_BUILD_ID): the middleware stamps it on
// page responses so the service worker can tell builds apart and drop saved
// payloads/assets from old deploys (docs/architecture.md "Offline"). Set on
// process.env the first time this file is evaluated so the build's worker
// processes, which inherit the env, agree on the same value.
const buildId = (process.env.TVLOG_BUILD_ID ||= `b${Date.now().toString(36)}`);

// The commit a build was made from, so "which build is this?" can be
// answered from a phone (Settings' Account section, /api/healthz). Docker
// builds get it as the GIT_SHA build arg (the build context has no .git);
// other builds ask git; "unknown" otherwise.
function buildCommit(): string {
  const fromArg = process.env.GIT_SHA?.trim();
  if (fromArg && fromArg !== "unknown") return fromArg.slice(0, 7);
  try {
    return execSync("git rev-parse --short=7 HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || "unknown";
  } catch {
    return "unknown";
  }
}
const commit = (process.env.TVLOG_COMMIT ||= buildCommit());

// Link-preview crawlers that get the page's <head> metadata in the initial
// HTML (Next otherwise streams async metadata into the body for clients it
// doesn't list as "HTML-limited"). Next's default list, plus the social and
// chat previewers it misses: Bluesky's (Cardyb), Mastodon and friends,
// Telegram, Signal, Iframely/Embedly (used by many apps), Matrix, Mattermost,
// Zulip, Teams, Pinterest, Snapchat, Apple's. Only the metadata's timing
// changes; the pages are the same.
const HTML_LIMITED_BOTS = new RegExp(
  [
    "[\\w-]+-Google|Google-[\\w-]+|Chrome-Lighthouse|Slurp|DuckDuckBot|baiduspider|yandex|sogou|bitlybot|tumblr|vkShare",
    "quora link preview|redditbot|ia_archiver|Bingbot|BingPreview|applebot|facebookexternalhit|facebookcatalog",
    "Twitterbot|LinkedInBot|Slackbot|Discordbot|WhatsApp|SkypeUriPreview|Yeti|googleweblight",
    "Cardyb|Bluesky|Mastodon|Pleroma|Akkoma|Misskey|TelegramBot|Signal|Iframely|Embedly|Synapse|matrix",
    "Mattermost|Zulip|Teams|Pinterest|Snapchat|Google-PageRenderer",
  ].join("|"),
  "i",
);

const nextConfig: NextConfig = {
  output: "standalone",
  htmlLimitedBots: HTML_LIMITED_BOTS,
  generateBuildId: async () => buildId,
  // Read at runtime by the link-preview card renderer (src/lib/preview/card.tsx);
  // not imported, so the standalone build has to be told to carry them.
  outputFileTracingIncludes: {
    "/og/**/*": ["./assets/og/fonts/Arimo-Bold-subset.ttf", "./assets/icon/tvlog-icon.svg"],
    // The backdrop pick's face finder (src/lib/faceCloseUp.ts).
    "/show/**/*": ["./assets/face/facefinder"],
  },
  env: { TVLOG_BUILD_ID: buildId, TVLOG_COMMIT: commit },
  async headers() {
    return [
      {
        // The service worker script must never be served stale by the HTTP
        // cache or Cloudflare, or a fixed worker could fail to reach phones.
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
        ],
      },
      {
        // iOS launch images (scripts/make-splash.mjs). The folder name is
        // versioned, so a changed design is a new URL.
        source: "/splash/:path*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
        ],
      },
    ];
  },
  experimental: {
    // Client router cache: reuse a visited page's RSC payload for 5 minutes
    // instead of refetching it (and flashing loading.tsx) on every forward
    // navigation. Next 15's default for dynamic pages is 0 — and every page
    // here is dynamic (session cookie). Every client mutation must call
    // router.refresh() on success, which clears this cache (docs/architecture.md
    // "Client reuse").
    staleTimes: { dynamic: 300, static: 300 },
    // Request bodies pass through the middleware (the auth gate), which
    // buffers them and silently truncates anything past this size: 10 MB by
    // default, which cut off Trakt export uploads and surfaced as "Failed to
    // parse body as FormData". 100 MB is Cloudflare's own upload ceiling for
    // this zone, so nothing larger reaches the app anyway. Guests are held
    // to their smaller cap in /api/import.
    middlewareClientMaxBodySize: "100mb",
  },
  async redirects() {
    return [
      // The old Social page (a diary feed) was folded into the user page;
      // keep old links and home-screen bookmarks working.
      { source: "/social", destination: "/profile", permanent: false },
    ];
  },
  images: {
    // TMDB and cdn.bsky.app image URLs are content-addressed (path hash /
    // blob CID), so a fetched image never changes: keep optimized copies for
    // at least 30 days (the effective TTL is max(this, upstream max-age)).
    minimumCacheTTL: 2592000,
    // The optimizer's disk cache (LRU-evicted past this). In the container it
    // lives on the data volume (infra/Dockerfile), so it survives deploys and
    // needs a bound; Next's default is half the free disk.
    maximumDiskCacheSize: 512 * 1024 * 1024,
    remotePatterns: [
      {
        protocol: "https",
        hostname: "image.tmdb.org",
        pathname: "/t/p/**",
      },
      {
        protocol: "https",
        hostname: "cdn.bsky.app",
        pathname: "/img/**",
      },
    ],
  },
};

export default nextConfig;
