import Link from "next/link";
import { ProfileIcon } from "@/components/ui/icons/ProfileIcon";

/**
 * The round profile icon, a link to the user page (/profile), at the right
 * end of the header at desktop widths. (On a phone the profile link is in the
 * floating corner on the home screen instead: FloatingNav.)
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
      className={`relative flex h-10 w-10 items-center justify-center rounded-full border border-gray-700 bg-surface text-gray-300 transition-colors before:absolute before:-inset-1 before:content-[''] hover:border-gray-500 hover:text-white ${className}`}
    >
      <ProfileIcon className="h-5 w-5" />
    </Link>
  );
}
