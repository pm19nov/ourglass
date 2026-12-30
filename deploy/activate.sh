#!/usr/bin/env bash
# Switch this Pi to a release, and switch back by itself if the new version doesn't work.
#
#   deploy/activate.sh ~/ourglass/releases/<id>     (the folder is an unpacked release archive, see scripts/pack-release.mjs)
#
# Layout: ~/ourglass holds your settings (.env) and data/ (photos, caches); each version's code is in releases/<id>,
# and `current` points at the one running. Run by `npm run deploy` (from a Mac) and by scripts/install-pi.sh.
#
#   1. installs the production dependencies (or reuses the running version's, when they haven't changed)
#   2. points `current` at the new release, refreshes the services and restarts the server
#   3. waits until the new server answers (within 1 min), stays up, and the screen has reloaded onto it (within 3 min)
#   4. if that doesn't happen: points `current` back, restarts the old version, and exits with an error
# Keeps the three newest releases. A Pi installed before releases existed (code directly in ~/ourglass) is moved to
# this layout once the new version has proven itself; .env and data/ stay where they are.
#
# OURGLASS_HEALTH_CHECK=0 skips step 3 (for tests on machines without a running desktop).
set -euo pipefail

say() { printf '\033[1m▸ %s\033[0m\n' "$*"; }
ok() { printf '\033[32m✓\033[0m %s\n' "$*"; }
fail() { printf '\033[31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

[ $# -eq 1 ] && [ -d "$1" ] || fail "usage: deploy/activate.sh <release folder>"
REL="$(cd "$1" && pwd -P)"
ID="$(basename "$REL")"
[ "$(basename "$(dirname "$REL")")" = releases ] || fail "A release must be unpacked into <ourglass folder>/releases/<id>: $REL"
[ -f "$REL/RELEASE" ] && [ "$(tr -d '[:space:]' <"$REL/RELEASE")" = "$ID" ] || fail "$REL is not an unpacked release (RELEASE missing or different)"
ROOT="$(cd "$REL/../.." && pwd -P)"
cd "$ROOT"
[ -f .env ] || fail "No settings in $ROOT/.env (install first: see docs/raspberry-pi.md)"

# One switch at a time (a nightly update and a deploy could otherwise overlap).
exec 9>"$ROOT/.activate.lock"
flock -n 9 || fail "Another update is running right now; try again in a few minutes."

NODE="$(command -v node)"
APP_JS="dist/node/server/src"
UNITS="$HOME/.config/systemd/user"

# What runs now: a release (`current`), the old layout (code directly in this folder), or nothing (first install).
PREV=""
[ -L current ] && PREV="$(readlink current)" && PREV="${PREV#releases/}"
[ "$PREV" != "$ID" ] || fail "$ID is already running."
[ -z "$PREV" ] || [ -d "releases/$PREV" ] || PREV=""
OLD_LAYOUT=0
if [ -z "$PREV" ] && [ -d .git ] && [ -f "$APP_JS/index.js" ] && grep -qs "^WorkingDirectory=$ROOT\$" "$UNITS/ourglass.service" &&
  ! grep -qs '/current/' "$UNITS/ourglass.service"; then
  OLD_LAYOUT=1
fi
PREV_APP=""
[ -n "$PREV" ] && PREV_APP="$ROOT/releases/$PREV"
[ "$OLD_LAYOUT" = 1 ] && PREV_APP="$ROOT"

# --- 1. Dependencies --------------------------------------------------------------------------------------------------
# Built for the same Node? (Recorded per release; the old layout built its own in place with this Node.)
same_node() {
  local f="$PREV_APP/node_modules/.ourglass-node"
  if [ -f "$f" ]; then [ "$(cat "$f")" = "$("$NODE" -v)" ]; else [ "$OLD_LAYOUT" = 1 ]; fi
}
if [ -n "$PREV_APP" ] && [ -d "$PREV_APP/node_modules" ] && cmp -s "$PREV_APP/package-lock.json" "$REL/package-lock.json" && same_node; then
  # Unchanged: hard links take a second and no space, and work offline. Nothing ever edits node_modules in place.
  rm -rf "$REL/node_modules"
  cp -al "$PREV_APP/node_modules" "$REL/node_modules"
  ok "Dependencies unchanged (reused)"
else
  say "Installing dependencies (a few minutes on a Pi)"
  (cd "$REL" && npm ci --omit=dev --no-audit --no-fund --loglevel=error)
  ok "Dependencies installed"
fi
"$NODE" -v >"$REL/node_modules/.ourglass-node"
# Catch a broken install before switching: the image library is native code, built for this Pi.
(cd "$REL" && "$NODE" --input-type=module -e "await import('sharp'); await import('fastify')") ||
  fail "The new version's dependencies don't load on this Pi; nothing was changed."

# Jarvis's network runtime, packed with the release (scripts/pack-release.mjs). Missing or broken, he would be deaf.
if [ "$(uname -sm)" = "Linux aarch64" ]; then
  (cd "$REL/dist/node" && "$NODE" --input-type=module -e "await import('onnxruntime-node'); await import('phonemizer')") ||
    fail "The new version's speech runtime doesn't load on this Pi; nothing was changed."
  # Without arguments it only says so (exit code 2): enough to know that it runs here.
  code=0
  "$REL/native/name-spotter/bin/linux-arm64/name-spotter" || code=$?
  [ "$code" = 2 ] || fail "The new version's name spotter doesn't run on this Pi ($code); nothing was changed."
fi

# --- 2. Switch ------------------------------------------------------------------------------------------------------
NEED_DISPLAY=""
"$NODE" "$REL/$APP_JS/cli/rollout.js" display-alive && NEED_DISPLAY="--display"

point_current_at() { # <release id> | "" (none): switched in one step, so `current` is never missing
  if [ -n "$1" ]; then
    ln -sfn "releases/$1" current.next && mv -Tf current.next current
  else
    rm -f current
  fi
}
restart() { systemctl --user restart ourglass.service ourglass-watchdog.service; }

# Back to what ran before (after a failed switch), then stop with an error.
roll_back() { # <why>
  if [ -n "$PREV" ]; then
    say "Rolling back to $PREV"
    point_current_at "$PREV"
    "$ROOT/releases/$PREV/deploy/install.sh" >/dev/null || true
  elif [ "$OLD_LAYOUT" = 1 ]; then
    say "Rolling back to the previous version"
    point_current_at ""
    "$ROOT/deploy/install.sh" >/dev/null || true
  else
    fail "$1, and there is nothing to go back to. Logs: journalctl --user -u ourglass -n 50"
  fi
  restart || true
  # Confirm the old version is back (it worked before, so only the server is checked).
  if [ -n "$PREV" ] && [ "${OURGLASS_HEALTH_CHECK:-1}" != 0 ]; then
    "$NODE" "$ROOT/releases/$PREV/$APP_JS/cli/rollout.js" wait --release "$PREV" --since "$(date +%s%3N)" >/dev/null ||
      echo "  The previous version is not answering either: check journalctl --user -u ourglass -n 50" >&2
  fi
  echo "$ID" >"$ROOT/releases/.failed"
  fail "$1, so the previous version is running again. Logs: journalctl --user -u ourglass -n 50"
}

say "Switching to $ID"
point_current_at "$ID"
"$REL/deploy/install.sh" >/dev/null || roll_back "Setting up the services for $ID failed"
SINCE="$(date +%s%3N)"
restart || roll_back "$ID did not start"

# --- 3. Check ------------------------------------------------------------------------------------------------------
if [ "${OURGLASS_HEALTH_CHECK:-1}" != 0 ]; then
  say "Checking the new version${NEED_DISPLAY:+ (server, then the screen)}"
  "$NODE" "$REL/$APP_JS/cli/rollout.js" wait --release "$ID" --since "$SINCE" $NEED_DISPLAY || roll_back "$ID did not work"
  ok "$ID is running${NEED_DISPLAY:+ and on screen}"
else
  ok "$ID is installed (not checked)"
fi
rm -f "$ROOT/releases/.failed"

# --- 4. Tidy up ---------------------------------------------------------------------------------------------------
# The old layout's code (tracked files, .git, build, modules) goes; .env, data/ and anything else of yours stay.
# Only when its checkout had no local edits, so nothing that isn't on GitHub is lost.
if [ "$OLD_LAYOUT" = 1 ]; then
  if [ -z "$(git status --porcelain --untracked-files=no 2>/dev/null)" ]; then
    git ls-files -z | xargs -0 rm -f --
    rm -rf .git node_modules dist
    find . -mindepth 1 -depth -type d -empty -not -path './data*' -not -path './releases*' -not -path './src*' -delete
    ok "Moved to the releases layout (settings and photos kept in $ROOT)"
  else
    echo "  Left the old code in $ROOT because it has local edits (git status); delete it by hand when done."
  fi
fi

# `cd ~/ourglass && npm run setup` (and the other commands) keep working from the settings folder.
cat >package.json <<'EOF'
{
  "name": "ourglass-home",
  "private": true,
  "description": "Your Ourglass settings (.env) and data. The code is in current/ (written by deploy/activate.sh).",
  "scripts": {
    "setup": "node current/dist/node/server/src/cli/setup.js",
    "calendars": "node current/dist/node/server/src/cli/calendars.js",
    "watchdog": "node current/dist/node/server/src/cli/watchdog.js"
  }
}
EOF

# Keep the newest three releases, always including the running and the previous one.
kept=1
[ -n "$PREV" ] && kept=2
for old in $(ls -1t releases); do
  case "$old" in "$ID" | "$PREV") continue ;; esac
  if [ "$kept" -lt 3 ]; then kept=$((kept + 1)); else rm -rf "releases/$old"; fi
done
ok "Done: $ID"
