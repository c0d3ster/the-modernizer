#!/usr/bin/env bash
# compare-generators.sh
#
# Runs all three generation methods against a saved schema and outputs the
# local and Claude results to .generated/<name>-local and .generated/<name>-claude.
# <name> is the schema's siteName as a slug (the same slug pnpm modernize uses),
# unless given as the second argument.
#
# Usage:
#   ./scripts/compare-generators.sh [path/to/schema.json] [name]
#   pnpm generate-compare runs/17hands/schema/schema.json 17hands
#
# Default schema: packages/extractor/fixtures/edgehill-wayback-2026.json
#
# Prerequisites:
#   - pnpm install has been run
#   - ANTHROPIC_API_KEY is set in .env (for --claude)
#   - Lovable account in your browser (for --lovable)

set -e

# pnpm forwards a leading "--" from `pnpm generate-compare -- <schema>`
[ "${1:-}" = "--" ] && shift

SCHEMA="${1:-packages/extractor/fixtures/edgehill-wayback-2026.json}"

if [ ! -f "$SCHEMA" ]; then
  echo "Schema not found: $SCHEMA"
  echo ""
  echo "Generate it first with:"
  echo "  pnpm modernize \"https://web.archive.org/web/20260411201239/https://edgehillrecovery.org/\" \\"
  echo "    --schema-only --max-pages 20 --output packages/extractor/fixtures"
  echo "  mv packages/extractor/fixtures/schema.json $SCHEMA"
  exit 1
fi

NAME="${2:-$(node -e '
  const name = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).siteName || "site"
  console.log(name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "site")
' "$SCHEMA")}"
LOCAL_OUT=".generated/$NAME-local"
CLAUDE_OUT=".generated/$NAME-claude"

echo "=== Generator comparison ==="
echo "Schema: $SCHEMA"
echo "Output: $LOCAL_OUT, $CLAUDE_OUT"
echo ""

# -- Local template generator --------------------------------------------------
echo "[1/3] Local template generator..."
pnpm modernize --from-schema "$SCHEMA" --local --output "$LOCAL_OUT"
echo ""

# -- Claude API generator ------------------------------------------------------
echo "[2/3] Claude API generator..."
pnpm modernize --from-schema "$SCHEMA" --claude --output "$CLAUDE_OUT"
echo ""

# -- Lovable (opens browser) ---------------------------------------------------
echo "[3/3] Lovable (opening browser)..."
pnpm modernize --from-schema "$SCHEMA" --lovable
echo ""

echo "=== Done ==="
echo ""
echo "Local output:  $LOCAL_OUT"
echo "Claude output: $CLAUDE_OUT"
echo "Lovable:       check your browser"
echo ""
echo "To preview local or Claude output:"
echo "  cd $LOCAL_OUT && npm install && npm run dev"
echo "  cd $CLAUDE_OUT && npm install && npm run dev"
