import type { Config } from "tailwindcss";

export default {
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      // The dark UI's greys, as hex (not CSS variables) so opacity modifiers
      // (`bg-surface/90`) work. `background`/`foreground` match --background
      // and --foreground in globals.css (the body's own colours).
      colors: {
        background: "#0a0a0a", // page
        foreground: "#ededed", // primary text
        surface: "#141414", // cards, fields, popovers
        raised: "#1c1c1c", // artwork placeholders, skeleton bars, avatars
        sheet: "#161616", // bottom sheets / dialogs
        // The Follow chip once you follow someone: 11.3:1 on `background`.
        following: "#4ade80",
      },
    },
  },
  plugins: [],
} satisfies Config;
