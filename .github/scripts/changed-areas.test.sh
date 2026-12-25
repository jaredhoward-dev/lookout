#!/usr/bin/env bash
# Tests for changed-areas.sh. Run by the structure guards job on every pull
# request: bash and git only, no toolchain.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
script="$here/changed-areas.sh"
failures=0

# expect <name> <backend web mobile> <output of the script>
expect() {
  local name=$1 want=$2 out=$3 got
  got=$(printf '%s\n' "$out" | grep -E '^(backend|web|mobile)=' | cut -d= -f2 | tr '\n' ' ' | sed 's/ $//')
  if [ "$got" = "$want" ]; then
    echo "ok   $name"
  else
    echo "FAIL $name: wanted [$want], got [$got]"
    printf '%s\n' "$out" | sed 's/^/       /'
    failures=$((failures + 1))
  fi
}

files() { printf '%s\n' "$@" | bash "$script" classify; }

ALL="true true true"
NONE="false false false"

expect "signals only"            "$NONE"             "$(files scripts/signals/collect.mjs scripts/signals/collect.test.mjs)"
expect "web only"                "false true false"  "$(files apps/web/src/routes/+page.svelte)"
expect "mobile only"             "false false true"  "$(files apps/mobile/lib/main.dart)"
expect "root pubspec"            "false false true"  "$(files pubspec.lock)"
expect "mobile root script"      "false false true"  "$(files scripts/test-mobile.sh)"
expect "backend migration"       "true false false"  "$(files apps/backend/supabase/migrations/20270101000000_x.sql)"
expect "edge function"           "true false false"  "$(files apps/backend/supabase/functions/_shared/ai/types.ts)"
expect "web and mobile"          "false true true"   "$(files apps/web/package.json apps/mobile/pubspec.yaml)"
expect "docs beside code"        "false true false"  "$(files docs/STACK.md README.md apps/web/src/app.html)"
expect "readme inside an app"    "false true false"  "$(files apps/web/README.md)"
expect "another workflow"        "$NONE"             "$(files .github/workflows/audit.yml .github/dependabot.yml)"
expect "terraform"               "$NONE"             "$(files infra/main.tf)"

expect "lockfile"                "$ALL"              "$(files pnpm-lock.yaml)"
expect "workspace file"          "$ALL"              "$(files pnpm-workspace.yaml)"
expect "root package.json"       "$ALL"              "$(files scripts/signals/collect.mjs package.json)"
expect "tool versions"           "$ALL"              "$(files .tool-versions)"
expect "ci workflow"             "$ALL"              "$(files .github/workflows/ci.yml)"
expect "composite action"        "$ALL"              "$(files .github/actions/start-supabase/action.yml)"
expect "this script"             "$ALL"              "$(files .github/scripts/changed-areas.sh)"
expect "unlisted root file"      "$ALL"              "$(files apps/web/src/app.html analysis_options.yaml)"
expect "unlisted app"            "$ALL"              "$(files apps/desktop/main.rs)"
expect "name git had to quote"   "$ALL"              "$(files '"docs/caf\303\251.md"')"
expect "no changed files"        "$ALL"              "$(printf '' | bash "$script" classify)"

# The git half, against a throwaway repository.
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
g() { git -C "$tmp" -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false "$@"; }
in_repo() { (cd "$tmp" && EVENT_NAME=$1 bash "$script"); }

g init --quiet --initial-branch=main
mkdir -p "$tmp/apps/web" "$tmp/apps/mobile" "$tmp/docs"
echo a >"$tmp/apps/web/a"
echo a >"$tmp/apps/mobile/a"
echo a >"$tmp/docs/a"
g add .
g commit --quiet -m base
g checkout --quiet -b pr
echo b >"$tmp/apps/web/a"
g commit --quiet -am "pr: web"
g checkout --quiet main
# The base moves on in another area; that must not count as the PR's change.
echo b >"$tmp/apps/mobile/a"
g commit --quiet -am "main: mobile"

expect "pull request, no merge commit" "$ALL"             "$(in_repo pull_request)"
g merge --quiet --no-ff -m merge pr
expect "pull request merge commit"     "false true false" "$(in_repo pull_request)"
expect "push to main"                  "$ALL"             "$(in_repo push)"
expect "event unset"                   "$ALL"             "$(in_repo '')"

g checkout --quiet -b pr2
echo c >"$tmp/docs/a"
g commit --quiet -am "pr2: docs"
g checkout --quiet main
g merge --quiet --no-ff -m merge2 pr2
expect "docs-only merge commit"        "$NONE"            "$(in_repo pull_request)"

# A file moved out of an app changes that app, even though its new home
# is a path no area job reads.
g checkout --quiet -b pr3
g mv apps/web/a docs/b
g commit --quiet -m "pr3: move out of web"
g checkout --quiet main
g merge --quiet --no-ff -m merge3 pr3
expect "rename counts at both ends"    "false true false" "$(in_repo pull_request)"

expect "outside a repository"          "$ALL"             "$(cd / && EVENT_NAME=pull_request GIT_CEILING_DIRECTORIES=/ bash "$script" 2>/dev/null)"

if [ "$failures" -gt 0 ]; then
  echo "$failures failed"
  exit 1
fi
echo "all passed"
