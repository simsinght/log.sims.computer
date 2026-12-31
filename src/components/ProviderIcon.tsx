import type { SignupProviderIcon } from "@/lib/signupProviders";

// An account provider's mark (src/lib/signupProviders.ts), decorative: its
// name is always given in words nearby. "row" is the "Create an account"
// sheet's size; "small" the sign-in field's (i) note.
export function ProviderIcon({ icon, size = "row" }: { icon: SignupProviderIcon; size?: "row" | "small" }) {
  const box =
    size === "row"
      ? "h-11 w-11 rounded-[10px]"
      : "h-6 w-6 rounded-[6px]";
  const tile = icon.tile === "light" ? `bg-gray-100 ${size === "row" ? "p-2" : "p-1"}` : "";
  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center overflow-hidden ring-1 ring-inset ring-white/10 ${box} ${tile}`}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- a small local static file */}
      <img src={icon.src} alt="" width={44} height={44} className="h-full w-full object-contain" />
    </span>
  );
}
