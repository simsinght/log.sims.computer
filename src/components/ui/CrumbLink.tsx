import Link from "next/link";
import { ChevronRightIcon } from "@/components/ui/icons/ChevronRightIcon";

// No "use client": the season and episode pages (server components) use it.

/**
 * A breadcrumb link above a page's title (the show above a season, the show
 * and season above an episode): quiet grey text that truncates, then a small
 * chevron that always shows, so it reads as somewhere to go.
 */
export function CrumbLink({
  href,
  children,
  className = "",
}: {
  href: string;
  children: string;
  className?: string;
}) {
  return (
    <Link
      href={href}
      prefetch={false}
      className={`flex min-w-0 items-center gap-0.5 text-gray-400 transition-colors hover:text-white ${className}`}
    >
      <span className="truncate">{children}</span>
      <ChevronRightIcon className="h-3.5 w-3.5 shrink-0 text-gray-600" />
    </Link>
  );
}
