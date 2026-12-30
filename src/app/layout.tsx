import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import "./globals.css";
import AppChrome from "@/components/AppChrome";
import { getSession } from "@/lib/session";
import ServiceWorkerRegister from "@/components/ServiceWorkerRegister";
import RouterSettle from "@/components/RouterSettle";
import PressFeedback from "@/components/PressFeedback";
import PagePush from "@/components/PagePush";
import { NavHoldRoot } from "@/components/NavHold";
import StatusBarStrip from "@/components/StatusBarStrip";
import RememberAccount from "@/components/RememberAccount";
import ReauthPrompt from "@/components/ReauthPrompt";
import LogDraftReopener from "@/components/LogDraftReopener";
import Toaster from "@/components/Toaster";
import OfflineIndicator from "@/components/OfflineIndicator";
import { accountKey } from "@/lib/offlineHeaders";
import { BROKEN_IMAGE_SCRIPT } from "@/lib/brokenImages";
import { requestOrigin } from "@/lib/requestOrigin";
import { DEFAULT_CARD as CARD, DESCRIPTION } from "@/lib/siteCopy";
import splashDevices from "@/lib/splash-devices.json";

// The generic link-preview card. Signed-in pages and the landing use it;
// a signed-out request for a show, season, episode, person or profile gets
// that page's own preview instead (src/app/preview, src/lib/preview).

// Per request, so a card's absolute URLs are on whichever configured origin
// was asked (TVLOG_HOSTS; the primary for an unknown host, never a raw Host).
export async function generateMetadata(): Promise<Metadata> {
  const origin = await requestOrigin();
  return {
    ...metadata,
    metadataBase: new URL(origin),
  };
}

const metadata: Metadata = {
  title: "tvlog",
  description: DESCRIPTION,
  applicationName: "tvlog",
  openGraph: {
    type: "website",
    siteName: "tvlog",
    title: "tvlog",
    description: DESCRIPTION,
    url: "/",
    images: [CARD],
  },
  twitter: {
    card: "summary_large_image",
    title: "tvlog",
    description: DESCRIPTION,
    images: [{ url: CARD.url, alt: CARD.alt }],
  },
  // Listed here because setting `icons` replaces Next's links for the file
  // icons (app/icon.svg, app/apple-icon.png); app/favicon.ico is still added
  // on its own. SVG first, PNG fallbacks for clients that skip SVG. All built
  // by scripts/build-icons.mjs except icon.svg (hand-kept).
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml", sizes: "any" },
      { url: "/icons/icon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
    ],
    apple: [{ url: "/apple-icon.png", sizes: "180x180", type: "image/png" }],
  },
  appleWebApp: {
    capable: true,
    title: "tvlog",
    // The page runs up behind the status bar (viewport-fit=cover below): hero
    // images reach the top edge; the header and StatusBarStrip keep the rest
    // clear of the clock (docs/client.md "The status bar").
    statusBarStyle: "black-translucent",
    // iOS launch images for the installed app: the background with the
    // wordmark where the header draws it. One exact-size PNG per iPhone
    // screen, chosen by media query; built by scripts/make-splash.mjs.
    startupImage: splashDevices.map(({ url, media }) => ({ url, media })),
  },
  // Legacy meta that older iOS versions still read for standalone launch;
  // Next only emits the modern `mobile-web-app-capable` from appleWebApp.
  other: { "apple-mobile-web-app-capable": "yes" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#0a0a0a",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Cookie-only read (no PDS round-trip) so the header renders in the same
  // paint as the page instead of appearing after a client session fetch.
  const session = await getSession();
  const offlineKey = session.did ? await accountKey(session.did) : null;

  return (
    <html lang="en">
      <body>
        {/* Before any image: a failed one shows its placeholder, never the broken icon. */}
        <script dangerouslySetInnerHTML={{ __html: BROKEN_IMAGE_SCRIPT }} />
        <StatusBarStrip />
        <Suspense fallback={null}>
          <AppChrome signedIn={Boolean(session.did)} />
        </Suspense>
        <PagePush>{children}</PagePush>
        <Suspense fallback={null}>
          <NavHoldRoot />
        </Suspense>
        <ServiceWorkerRegister accountKey={offlineKey} />
        <RouterSettle />
        <PressFeedback />
        {session.did && session.handle && session.method && (
          <RememberAccount
            did={session.did}
            handle={session.handle}
            method={session.method}
            displayName={session.displayName}
            avatar={session.avatar}
          />
        )}
        {session.did && <ReauthPrompt did={session.did} />}
        {session.did && <LogDraftReopener did={session.did} />}
        <Toaster />
        <OfflineIndicator />
      </body>
    </html>
  );
}
