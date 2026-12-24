import type { Metadata } from "next";
import Link from "next/link";
import { cache } from "react";
import TvlogMark from "@/components/TvlogMark";
import { loginPath } from "@/lib/authGate";
import { requestOrigin } from "@/lib/requestOrigin";
import { loadPreview, type PreviewData } from "@/lib/preview/data";
import { ogImageUrl, previewTargetForPath } from "@/lib/preview/targets";
import { DEFAULT_CARD, DESCRIPTION } from "@/lib/siteCopy";
import { publicNote, publicProfile } from "@/lib/signedOut";
import { PublicNoteView, PublicProfileView } from "@/components/PublicViews";
import { count } from "@/lib/metrics/counters";

// The preview shell: what a signed-out request for a shareable page gets
// (the middleware rewrites /show/1 → /preview/show/1; a direct request for
// /preview/… is a 404 there). Its <head> carries the page's own title,
// description and card image for link previews; the body says what the link
// is and offers sign-in, which returns to the page. Not indexed. Public data
// only (src/lib/preview/data.ts). Signed-in requests never get here.
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ path: string[] }> };

async function pagePath(params: Props["params"]): Promise<string> {
  const { path } = await params;
  const seg = (p: string) => {
    let s = p;
    try {
      s = decodeURIComponent(p);
    } catch {
      // already decoded, or malformed: as given
    }
    return encodeURIComponent(s).replace(/%3A/gi, ":").replace(/%40/g, "@");
  };
  return `/${path.map(seg).join("/")}`;
}

// One lookup per request, shared by generateMetadata and the page.
const preview = cache(async (pathname: string): Promise<PreviewData | null> => {
  const target = previewTargetForPath(pathname);
  return target ? loadPreview(target) : null;
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const pathname = await pagePath(params);
  const origin = await requestOrigin();
  const data = await preview(pathname);
  const base: Metadata = {
    metadataBase: new URL(origin),
    robots: { index: false, follow: false },
  };
  // Nothing to show (no such show / account, or the lookup was refused or
  // failed): the generic card, but for this URL.
  if (!data) {
    return {
      ...base,
      openGraph: { type: "website", siteName: "tvlog", title: "tvlog", description: DESCRIPTION, url: pathname, images: [DEFAULT_CARD] },
    };
  }
  const { title, description, alt } = data.text;
  const image = ogImageUrl(data.image);
  return {
    ...base,
    title,
    description: description || undefined,
    openGraph: {
      type: data.image.kind === "profile" ? "profile" : data.image.kind === "note" ? "article" : "website",
      siteName: "tvlog",
      title,
      description: description || undefined,
      // A profile: its canonical /profile/<handle>, however it was asked for.
      url: data.url ?? pathname,
      images: [{ url: image, width: 1200, height: 630, alt, type: "image/jpeg" }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description: description || undefined,
      images: [{ url: image, alt }],
    },
  };
}

export default async function PreviewShell({ params }: Props) {
  const pathname = await pagePath(params);
  // A public note and a profile tvlog indexes: their full read-only views
  // (src/lib/signedOut.ts: the index and caches only). Anything else, the
  // thin shell below, the same for every kind of "nothing to show".
  const target = previewTargetForPath(pathname);
  if (target?.kind === "note") {
    const note = await publicNote(target.author, target.rkey);
    if (note) {
      count("signedOut.notes");
      return (
        <main className="flex-1 bg-background text-foreground">
          <PublicNoteView note={note} path={pathname} />
        </main>
      );
    }
  } else if (target?.kind === "profile") {
    const profile = await publicProfile(target.actor);
    if (profile) {
      count("signedOut.profiles");
      return (
        <main className="flex-1 bg-background text-foreground">
          <PublicProfileView profile={profile} path={pathname} />
        </main>
      );
    }
  }
  if (target?.kind === "note" || target?.kind === "profile") count("signedOut.generic");
  const data = await preview(pathname);
  // A note: "<Name> on <Show> · S2E2", the clamped text under it (never the whole note).
  const heading = data ? (data.image.kind === "note" ? data.text.title : data.text.heading) : "tvlog";
  // One line under the title: a show's or person's description, a season's
  // or episode's "Season 2" / "S2E9 · Title", a profile's @handle.
  const line = data
    ? data.image.kind === "show" || data.image.kind === "note"
      ? data.text.description
      : (data.text.subheading ?? data.text.description)
    : null;
  return (
    <main className="flex flex-1 flex-col items-center justify-center bg-background px-6 pb-16 pt-10 text-center text-foreground">
      <div className="flex items-center gap-2 text-gray-400">
        <TvlogMark className="h-7 w-7" />
        <span className="text-lg font-semibold tracking-tight">tvlog</span>
      </div>
      <h1 className="mt-8 max-w-xl text-balance text-4xl font-bold tracking-tight">{heading}</h1>
      {line ? <p className="mt-3 max-w-md text-pretty text-base text-gray-400">{line}</p> : null}
      <Link
        href={loginPath(pathname)}
        className="mt-10 rounded-full bg-white px-8 py-3 text-base font-semibold text-black transition-colors hover:bg-gray-200"
      >
        Sign in to tvlog
      </Link>
    </main>
  );
}
