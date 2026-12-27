#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

BUCKET="${OPENREEL_FILTERS_BUCKET:-openreel-filters}"
OUT="${OUT_DIR:-out}"

if [[ ! -f "$OUT/manifest.json" ]]; then
  echo "Run generate.py first (no $OUT/manifest.json)." >&2
  exit 1
fi

# Check every link before the first upload, including old manifests in out/.
python3 - "$OUT/manifest.json" <<'PY'
import json
import sys
from urllib.parse import urlsplit

with open(sys.argv[1]) as stream:
    entries = json.load(stream)["filters"]
if not entries:
    sys.exit("No filters to upload.")
for item in entries:
    url = urlsplit(item["cubeUrl"])
    host = (url.hostname or "").rstrip(".")
    if (
        url.scheme not in ("http", "https")
        or host in ("", "localhost", "127.0.0.1", "::1", "openreel.video")
        or host.endswith(".openreel.video")
    ):
        sys.exit("Regenerate the manifest with --base-url pointing to your filter host.")
PY

echo "Uploading .cube files..."
for cube in "$OUT"/cube/*.cube; do
  key="cube/$(basename "$cube")"
  wrangler r2 object put "$BUCKET/$key" \
    --file "$cube" \
    --content-type "text/plain" \
    --cache-control "public, max-age=31536000, immutable" \
    --remote
done

echo "Uploading manifest..."
wrangler r2 object put "$BUCKET/manifest.json" \
  --file "$OUT/manifest.json" \
  --content-type "application/json" \
  --cache-control "public, max-age=300, s-maxage=3600" \
  --remote

echo "Uploaded $BUCKET/manifest.json"
