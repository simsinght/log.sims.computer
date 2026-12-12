import { redirect } from "next/navigation";
import type { SearchParams } from "./SignInScreen";

// /login is an alias: signing in happens at "/" (so an icon saved to the
// home screen from the sign-in screen launches the app's home). The
// middleware already redirects here first (signed in: on to `next`; signed
// out: to "/" with the same query); this is the fallback for anything that
// reaches the page anyway.
export default async function LoginAlias({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    if (typeof v === "string") q.set(k, v);
  }
  const qs = q.toString();
  redirect(qs ? `/?${qs}` : "/");
}
