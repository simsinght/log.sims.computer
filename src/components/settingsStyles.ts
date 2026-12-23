// House style for the Settings sections (History, show pages): small grey
// caps headings, sections separated by space and a hairline, plain text
// controls. Shared by SettingsClient and SettingsImport.
import { sectionHeading } from "@/components/ui/headings";

export const headingClass = sectionHeading;
export const sectionClass = "py-6 first:pt-0";
// Plain text button, at least 44px tall.
export const textButtonClass =
  "inline-flex min-h-11 items-center text-sm text-gray-400 transition-colors hover:text-white disabled:opacity-50";
// The same, in the app's red for a destructive action (Sign out).
export const destructiveTextButtonClass =
  "inline-flex min-h-11 items-center text-sm text-red-300 transition-colors hover:text-red-200 disabled:opacity-50";
// The one primary action of a section: a quiet white rectangle.
export const primaryClass =
  "inline-flex min-h-11 items-center rounded-md bg-white px-5 text-sm font-semibold text-black transition-colors hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-50";
export const errorClass = "text-sm text-red-300";
