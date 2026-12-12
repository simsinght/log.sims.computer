import { NextResponse } from "next/server";

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/**
 * The "try again" page /api/auth/expired answers when the account's server
 * couldn't be reached: the session stays, nothing is cleared. Plain HTML in
 * the app's colours; `next` is already a safe same-origin path.
 */
export function retryPage(next: string, did: string | null): NextResponse {
  const again = esc(next);
  // Signing in again for this same account (the sign-in screen itself would
  // pass a signed-in visitor straight on to `next`).
  const signIn = esc(
    did ? `/api/auth/login?${new URLSearchParams({ handle: did, next })}` : "/",
  );
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0a0a0a"><title>tvlog</title>
<style>
html,body{margin:0;background:#0a0a0a;color:#ededed;font:16px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
main{min-height:100vh;display:flex;flex-direction:column;justify-content:center;max-width:24rem;margin:0 auto;padding:0 1.5rem;box-sizing:border-box}
p{margin:0 0 1.5rem;color:#9ca3af;font-size:15px;text-align:center}
a.btn{display:block;text-align:center;background:#f3f4f6;color:#000;text-decoration:none;border-radius:.75rem;padding:.875rem 1rem;font-weight:500}
a.quiet{display:block;text-align:center;color:#6b7280;font-size:14px;margin-top:1.25rem;text-decoration:none;padding:.5rem}
</style></head>
<body><main>
<p>Couldn&rsquo;t reach your account&rsquo;s server just now. You&rsquo;re still signed in.</p>
<a class="btn" href="${again}">Try again</a>
<a class="quiet" href="${signIn}">Sign in again</a>
</main></body></html>`;
  return new NextResponse(html, {
    status: 503,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "retry-after": "5" },
  });
}
