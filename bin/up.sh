#!/bin/sh
# THIN9 free 1-line auto-HTTPS launcher.
#   curl -fsSL https://thin9.com/up.sh | sh -s -- 3000 --label my-app
# Downloads https://thin9.com/up.mjs (zero-dependency Node.js runner) and runs it.
set -eu

if ! command -v node >/dev/null 2>&1; then
  echo "thin9: Node.js 18 or newer is required (node not found). Install it from https://nodejs.org" >&2
  exit 1
fi
major=$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)
if [ "$major" -lt 18 ] 2>/dev/null; then
  echo "thin9: Node.js 18 or newer is required (found $(node -v))." >&2
  exit 1
fi
if ! command -v curl >/dev/null 2>&1; then
  echo "thin9: curl is required." >&2
  exit 1
fi

url="${THIN9_UP_URL:-https://thin9.com/up.mjs}"
tmp=$(mktemp "${TMPDIR:-/tmp}/thin9-up.XXXXXX") || exit 1
mv "$tmp" "$tmp.mjs" && tmp="$tmp.mjs" || exit 1
trap 'rm -f "$tmp"' EXIT INT TERM
curl -fsSL "$url" -o "$tmp"
# Run node as a child (not exec) so the temp file is cleaned up afterwards.
set +e
node "$tmp" "$@"
status=$?
set -e
exit "$status"
