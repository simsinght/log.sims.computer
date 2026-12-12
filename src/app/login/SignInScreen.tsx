import { Suspense } from "react";
import { passwordSignInAllowed } from "@/lib/debugRoutes";
import LoginForm from "./LoginForm";

export type SearchParams = Record<string, string | string[] | undefined>;

/**
 * The sign-in screen, rendered by "/" when signed out (/login is an alias
 * that redirects there): sign in with OAuth (a handle, DID or PDS URL) or
 * create an account with a provider. The password form exists for testing
 * only: rendered with ?password, and only when password sign-in is allowed
 * for this request (@/lib/debugRoutes passwordSignInAllowed: next dev, a
 * preview, or the operator's key as ?password=<key> in production).
 * Otherwise the page has no trace of it.
 */
export default function SignInScreen({ searchParams: sp }: { searchParams: SearchParams }) {
  const raw = sp.password;
  const key = typeof raw === "string" ? raw : null;
  const passwordKey = key !== null && passwordSignInAllowed(key) ? key : null;
  return (
    <Suspense>
      <LoginForm passwordKey={passwordKey} />
    </Suspense>
  );
}
