import type { MetadataRoute } from "next";
import { TAGLINE } from "@/lib/siteCopy";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "tvlog",
    short_name: "tvlog",
    description: TAGLINE,
    // All relative: the app answers on several origins (TVLOG_HOSTS) and each
    // installs as its own app, with its own id/scope on that origin.
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#0a0a0a",
    theme_color: "#0a0a0a",
    icons: [
      {
        src: "/icons/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
