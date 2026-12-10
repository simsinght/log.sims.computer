#!/usr/bin/env bash
# Preview contract: build + start the app on port 3000, backgrounded, exit 0 when ready.
# Env provided by Aviator: PREVIEW_URL (public https base URL) + configured secrets (TMDB_API_KEY).
set -euo pipefail

export NEXT_PUBLIC_BASE_URL="${PREVIEW_URL:-http://localhost:3000}"
export BASE_URL="$NEXT_PUBLIC_BASE_URL"

# `next start` runs with NODE_ENV=production, which refuses to serve without a
# 32+ char SESSION_SECRET (src/lib/sessionOptions.ts). A preview keeps no
# state across runs (no TVLOG_DATA_DIR), so a throwaway per-run secret is
# enough when the preview config doesn't provide one.
if [ -z "${SESSION_SECRET:-}" ] || [ "${#SESSION_SECRET}" -lt 32 ]; then
  SESSION_SECRET="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')"
  export SESSION_SECRET
fi

# Verify signs in through /api/auth/test-login (and drives "Load sample
# export"). A production build serves those only with this flag on
# (src/lib/debugRoutes.ts); they also need the ATP_TEST_* secrets, which only
# the preview has. Never set it on the production server.
export TVLOG_DEBUG_ROUTES=on

npm ci
npm run build
nohup npm run start >/tmp/app.log 2>&1 &

for _ in $(seq 1 90); do
  if curl -fsS -o /dev/null http://localhost:3000; then
    exit 0
  fi
  sleep 2
done

echo "app failed to become ready on :3000" >&2
tail -n 100 /tmp/app.log >&2
exit 1
