#!/usr/bin/env bash
# Works out which areas of the repo a CI run has to cover, for the `changes`
# job in ci.yml. Prints `backend=`, `web=` and `mobile=` (true or false) plus a
# one-line `reason=`, in the form $GITHUB_OUTPUT takes.
#
# Usage:
#   changed-areas.sh              diff the checked-out pull request merge commit
#   changed-areas.sh classify     read changed paths on stdin, one per line
#
# The answer only ever narrows a run when every changed path is one this file
# recognises. Anything else — not a pull request, no merge commit to diff, a
# failing git, an empty diff, a path nobody listed — runs everything. A wrong
# guess in that direction costs minutes; a wrong guess in the other lets an
# unchecked change through a green gate.
set -uo pipefail

emit() { # backend web mobile reason
  printf 'backend=%s\nweb=%s\nmobile=%s\nreason=%s\n' "$1" "$2" "$3" "$4"
}

run_all() {
  emit true true true "everything: $1"
  exit 0
}

classify() {
  local backend=false web=false mobile=false seen=0 file
  while IFS= read -r file; do
    [ -n "$file" ] || continue
    seen=1
    case "$file" in
      # Inputs to every job: the workflow and what it calls, the toolchain
      # pins, and the files that decide what `pnpm install` resolves and
      # which root script a job ends up running.
      .github/workflows/ci.yml | .github/actions/* | .github/scripts/* | \
        .tool-versions | package.json | pnpm-lock.yaml | pnpm-workspace.yaml)
        run_all "$file feeds every job"
        ;;
      # Before the docs patterns on purpose: a README inside an app still
      # runs that app's job. `*` crosses `/` in a case pattern.
      apps/backend/*) backend=true ;;
      apps/web/*) web=true ;;
      # The Dart workspace is rooted at the repo's pubspec, and the mobile
      # job reaches Flutter through these two root scripts.
      apps/mobile/* | pubspec.yaml | pubspec.lock | \
        scripts/check-mobile.sh | scripts/test-mobile.sh)
        mobile=true
        ;;
      # Read by no area job. `scripts/` and `bin/` are covered by the
      # structure guards, which run on every pull request; the rest is
      # docs, agent config, Terraform and the other workflows.
      docs/* | *.md | .claude/* | scripts/* | bin/* | infra/* | reviews/* | .github/*) ;;
      # Unlisted, including a path git had to quote (it then starts with `"`).
      *) run_all "$file is not a path this script knows" ;;
    esac
  done
  [ "$seen" = 1 ] || run_all "no changed paths were found"
  emit "$backend" "$web" "$mobile" "pull request paths"
}

if [ "${1:-}" = classify ]; then
  classify
  exit 0
fi

# A push to main re-validates main itself, so it is never narrowed.
[ "${EVENT_NAME:-}" = pull_request ] || run_all "event is ${EVENT_NAME:-unset}, not pull_request"

# On pull_request the checkout is GitHub's test merge commit: first parent is
# the base branch, second is the pull request head. Diffing against the first
# parent gives exactly what this pull request changes in the tree the other
# jobs test, however far the branch has drifted from its base.
git rev-parse --verify --quiet 'HEAD^2' >/dev/null 2>&1 || run_all "HEAD is not a merge commit"
# --no-renames lists both the old and the new path of a moved file.
changed=$(git diff --name-only --no-renames 'HEAD^1' HEAD) || run_all "git diff failed"
classify <<<"$changed"
