"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import AppHeader from "@/components/AppHeader";
import InstallPrompt from "@/components/InstallPrompt";
import SearchOverlay from "@/components/SearchOverlay";
import FloatingNav, {
  stackClearance,
  type FloatingNavPage,
} from "@/components/FloatingNav";
import BackButton from "@/components/BackButton";
import { useHistoryBarShown } from "@/lib/client/historyBar";
import { backButtonShown } from "@/lib/client/backButton";
import { installHistoryIndex } from "@/lib/client/historyIndex";

// Pages with no floating corner: /search has its own Close button in that
// spot, and sign-in and install are reached signed out.
const NO_FLOATING_NAV = new Set(["/search", "/login", "/install"]);

// `historyBar`: a History bottom bar is on screen (src/lib/client/historyBar.ts):
// /history, or someone else's full history (/profile/<actor>/history when the
// index holds them); their plain list has none and keeps Home.
export function floatingNavPage(pathname: string, historyBar = false): FloatingNavPage | null {
  if (pathname === "/") return "home";
  if (pathname === "/profile") return "profile";
  if (pathname === "/history" || historyBar) return "history";
  if (pathname.startsWith("/note/")) return "note";
  if (NO_FLOATING_NAV.has(pathname)) return null;
  return "other";
}

export default function AppChrome({ signedIn }: { signedIn: boolean }) {
  const pathname = usePathname();
  const historyBar = useHistoryBarShown();
  const [isPhone, setIsPhone] = useState(false);

  // From the first page on (home included), so Back knows its way.
  useEffect(() => installHistoryIndex(), []);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639.98px)");
    const update = () => setIsPhone(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  // Phones only: at desktop widths the header carries the wordmark (home),
  // the search field and the profile icon instead.
  const navPage = signedIn && isPhone ? floatingNavPage(pathname, historyBar) : null;
  // The Back button: phones, signed in or out (a shared link opened signed
  // out has no other way off the page), every page but the home.
  const back = isPhone && backButtonShown(pathname);

  return (
    <>
      {signedIn && <AppHeader />}
      {/* Keyed by path: a new page starts with the corner showing. The two
          are siblings, so their keys must differ: with the same key React
          leaves the old page's corner (Home, Settings) on the new page. */}
      {navPage && <FloatingNav key={`nav:${pathname}`} page={navPage} />}
      {back && <BackButton key={`back:${pathname}`} />}
      <InstallPrompt clearance={navPage ? stackClearance(navPage) : null} />
      <SearchOverlay signedIn={signedIn} />
    </>
  );
}
