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

// Pages with no floating corner: /search has its own Close button in that
// spot, and sign-in and install are reached signed out.
const NO_FLOATING_NAV = new Set(["/search", "/login", "/install"]);

function floatingNavPage(pathname: string): FloatingNavPage | null {
  if (pathname === "/") return "home";
  if (pathname === "/profile") return "profile";
  if (pathname === "/history") return "history";
  if (pathname.startsWith("/note/")) return "note";
  if (NO_FLOATING_NAV.has(pathname)) return null;
  return "other";
}

export default function AppChrome({ signedIn }: { signedIn: boolean }) {
  const pathname = usePathname();
  const [isPhone, setIsPhone] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639.98px)");
    const update = () => setIsPhone(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  // Phones only: at desktop widths the header carries the wordmark (home),
  // the search field and the profile icon instead.
  const navPage = signedIn && isPhone ? floatingNavPage(pathname) : null;

  return (
    <>
      {signedIn && <AppHeader />}
      {/* Keyed by path: a new page starts with the corner showing. */}
      {navPage && <FloatingNav key={pathname} page={navPage} />}
      <InstallPrompt clearance={navPage ? stackClearance(navPage) : null} />
      <SearchOverlay />
    </>
  );
}
