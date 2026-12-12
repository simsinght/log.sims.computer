import { Suspense } from "react";
import { passwordSignInAllowed } from "@/lib/debugRoutes";
import LoginForm from "./LoginForm";

// People sign in with OAuth (a handle, DID or PDS URL) or create an account
// with a provider. The password form exists for testing only: rendered on
// /login?password, and only when password sign-in is allowed for this request
// (@/lib/debugRoutes passwordSignInAllowed: next dev, a preview, or the
// operator's key as ?password=<key> in production). Otherwise the page has no
// trace of it.
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const raw = sp.password;
  const key = typeof raw === "string" ? raw : null;
  const passwordKey = key !== null && passwordSignInAllowed(key) ? key : null;
  return (
    <Suspense>
      <LoginForm passwordKey={passwordKey} />
    </Suspense>
  );
}
