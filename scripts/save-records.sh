#!/usr/bin/env bash
# Runs one command of plugin-records.js and pushes what it changed to `latest`.
#
#   scripts/save-records.sh <commit subject> <commit body> <command> [arguments]
#
# RESULT_FILE gets the result of the command. Each try starts again from a fresh `latest`, so a push that loses a race
# to another commit is simply done again on top of it.
set -uo pipefail

subject=$1
body=$2
shift 2

git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'

for attempt in 1 2 3 4 5; do
  git fetch --quiet origin latest && git reset --quiet --hard origin/latest || exit 1

  node scripts/plugin-records.js "$@"
  status=$?
  # A refusal is a result too. The workflow tells it to the person
  [ "$status" = 3 ] && exit 0
  # After an unexpected error, nobody may think that it was saved
  [ "$status" = 0 ] || exit 1
  node scripts/sort-json-files.js > /dev/null || exit 1

  git add -- '*.json' assets
  if git diff --cached --quiet; then
    echo 'Nothing changed'
    exit 0
  fi
  git commit --quiet --no-verify -m "$subject" -m "$body" || exit 1
  if git push --quiet origin HEAD:latest; then
    exit 0
  fi
  echo "Push failed (attempt $attempt)"
  sleep $((attempt * 5))
done

echo '{"ok": false, "error": "The change could not be pushed after 5 tries; see the workflow log."}' > "$RESULT_FILE"
exit 1
