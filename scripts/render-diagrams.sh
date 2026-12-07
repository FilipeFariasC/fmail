#!/bin/sh
# Render the source-controlled Mermaid diagrams to SVG and PNG.
# Requires mmdc from @mermaid-js/mermaid-cli.
set -eu

if ! command -v mmdc >/dev/null 2>&1; then
  echo "mmdc is required. Install @mermaid-js/mermaid-cli." >&2
  exit 1
fi

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT HUP INT TERM

for name in request-flow entity-relationship send-sequence; do
  source="$root/docs/diagrams/$name.md"
  mermaid="$tmp/$name.mmd"

  awk 'BEGIN { inside = 0 } /^```mermaid$/ { inside = 1; next } /^```$/ { if (inside) exit } inside { print }' "$source" > "$mermaid"

  for format in svg png; do
    output="$root/docs/diagrams/$name.$format"

    if [ -n "${PUPPETEER_CONFIG:-}" ]; then
      mmdc -i "$mermaid" -o "$output" -p "$PUPPETEER_CONFIG" -b white -t default --size 1600
    else
      mmdc -i "$mermaid" -o "$output" -b white -t default --size 1600
    fi

    echo "rendered $output"
  done
done
