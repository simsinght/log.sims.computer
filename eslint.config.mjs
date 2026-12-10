// ESLint CLI flat config (replaces `next lint` and .eslintrc.json, same rule
// sets: next/core-web-vitals + next/typescript). `npm run lint` lints the
// directories `next lint` did (src/; Next's default dirs that exist here).
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FlatCompat } from "@eslint/eslintrc";

const compat = new FlatCompat({ baseDirectory: dirname(fileURLToPath(import.meta.url)) });

const eslintConfig = [
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  { ignores: ["node_modules/**", ".next/**", "out/**", "build/**", "next-env.d.ts"] },
  // As under `next lint` (eslintrc): unused eslint-disable comments are not reported.
  { linterOptions: { reportUnusedDisableDirectives: "off" } },
];

export default eslintConfig;
