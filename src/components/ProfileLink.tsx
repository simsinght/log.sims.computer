import Link from "next/link";

/**
 * The round profile icon, a link to the user page (/profile). On a phone it
 * floats above the search button on the home screen (AppChrome); at desktop
 * widths it sits at the right end of the header instead.
 *
 * The visible circle is 40px; an invisible ::before ring widens the tap target
 * to 48px without changing the look.
 */
export default function ProfileLink({ className = "" }: { className?: string }) {
  return (
    <Link
      href="/profile"
      prefetch={false}
      aria-label="Profile"
      className={`relative flex h-10 w-10 items-center justify-center rounded-full border border-gray-700 bg-[#141414] text-gray-300 transition-colors before:absolute before:-inset-1 before:content-[''] hover:border-gray-500 hover:text-white ${className}`}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-5 w-5"
        aria-hidden="true"
      >
        <circle cx="12" cy="8" r="4" />
        <path d="M4 20c0-3.5 3.6-6 8-6s8 2.5 8 6" />
      </svg>
    </Link>
  );
}
