# OpenReel filter recipes → LUT generator

Build LUTs from YAML recipes for the filter-presets subsystem.

Run these commands from the repository root.

## Setup

    python3 -m venv .venv
    source .venv/bin/activate
    python -m pip install -r scripts/filters/requirements.txt

## Preview locally

    python -m scripts.filters.generate
    python -m http.server 8000 --bind 127.0.0.1 --directory scripts/filters/out

The generated manifest points to the local server by default. Open
`http://127.0.0.1:8000/manifest.json` to inspect the generated links.

## Tests

    python -m pytest scripts/filters/tests/ -v

## Deploy

Replace the example address with the public base URL of your filter
bucket. Regenerate before publishing so the manifest uses your host.

    python -m scripts.filters.generate --base-url https://filters.example.org
    ./scripts/filters/deploy.sh

The upload script checks the manifest before sending any files to R2.

See `docs/superpowers/specs/2026-05-22-filter-presets-design.md` for design.
