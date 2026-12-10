import Link from "next/link";
import { sectionHeading } from "@/components/ui/headings";

// Settings → "Who can see what": one quiet line per kind of data the account
// keeps on tvlog, with where it lives for THIS account (the settings page
// works the values out: src/app/settings/page.tsx).

export interface PrivacyRow {
  label: string;
  value: string;
  // The control that changes it, when there is one on this page or another.
  href?: string;
}

export default function WhoCanSee({ rows }: { rows: PrivacyRow[] }) {
  return (
    <section className="py-6 first:pt-0">
      <h2 className={sectionHeading}>Who can see what</h2>
      <dl className="mt-2 text-sm">
        {rows.map((r) => (
          <div key={r.label} className="flex items-baseline justify-between gap-4 py-1">
            <dt className="min-w-0 truncate text-gray-400">{r.label}</dt>
            <dd className="shrink-0 text-gray-300">
              {r.href ? (
                <Link href={r.href} prefetch={false} className="hover:text-white">
                  {r.value}
                </Link>
              ) : (
                r.value
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
