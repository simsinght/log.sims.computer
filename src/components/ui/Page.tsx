import type { ReactNode } from "react";

// Shared page-level recipes. No "use client": pages and loading skeletons
// (server components) render these.

/** The page body under the header: fills the screen on the dark ground. */
export function Page({ pulse = false, children }: { pulse?: boolean; children: ReactNode }) {
  return (
    <div className={pulse ? "flex-1 animate-pulse bg-background text-foreground" : "flex-1 bg-background text-foreground"}>
      {children}
    </div>
  );
}

const pageTitleClass = "text-3xl font-bold tracking-tight";

/** A page's big title (Settings, Lists, Watchlist…). */
export function PageTitle({ children }: { children: ReactNode }) {
  return <h1 className={pageTitleClass}>{children}</h1>;
}
