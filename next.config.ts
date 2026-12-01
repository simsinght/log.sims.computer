import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  experimental: {
    // Client router cache: reuse a visited page's RSC payload for 5 minutes
    // instead of refetching it (and flashing loading.tsx) on every forward
    // navigation. Next 15's default for dynamic pages is 0 — and every page
    // here is dynamic (session cookie). Every client mutation must call
    // router.refresh() on success, which clears this cache (docs/architecture.md
    // "Client reuse").
    staleTimes: { dynamic: 300, static: 300 },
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
