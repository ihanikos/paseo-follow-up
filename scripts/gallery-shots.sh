#!/bin/sh
# Re-shoots the screenshot gallery (docs/screenshots/gallery/): one current render of every main surface, desktop light
# and 390x844 dark, under stable names, so the folder stays current instead of growing. One harness run on the global
# Paseo CLI (HARNESS_PASEO=newest: agent-pins.json's newestPaseo), through the machine-wide harness slot, then INDEX.md is rewritten with
# the commit and version shot. Synthetic data only. Not shipped in the npm package (package.json "files").
# Needs PLAYWRIGHT_CORE and CHROMIUM (docs/testing.md); HARNESS_SLOT overrides the slot wrapper's path.
# Re-shoot only some surfaces with --shot '<regex>' (e.g. --shot '^gallery-(home|pill)-'); INDEX.md still lists all.
set -eu
here="$(dirname "$0")"
. "$here/shots-optimiser.sh"
slot="${HARNESS_SLOT:-$HOME/paseo-harness/tools/harness-slot}"
dir=docs/screenshots/gallery
tmp="$(mktemp -d)"
mkdir -p "$dir"
# The pull request beside the view (pr-beside) is the pr-in-place scene's, a run of its own: it turns a Display setting
# on, and it is checked on the pinned Paseo. `--shot pr-in-place` runs it alone; another --shot leaves it out.
case "$*" in *pr-in-place*) sets=beside ;; *--shot*) sets=gallery ;; *) sets="gallery beside" ;; esac
case "$sets" in *gallery*)
  HARNESS_PASEO=newest "$slot" node scripts/screenshots.mjs --only gallery,whats-new --whats-new-all --out "$tmp" "$@"
  for f in "$tmp"/follow-up-gallery-*.png; do [ -e "$f" ] && cp "$f" "$dir/$(basename "$f" | sed 's/^follow-up-gallery-//')"; done
  [ -e "$tmp/follow-up-whats-new-light.png" ] && cp "$tmp/follow-up-whats-new-light.png" "$dir/whats-new-desktop-light.png"
  [ -e "$tmp/follow-up-whats-new-phone-dark.png" ] && cp "$tmp/follow-up-whats-new-phone-dark.png" "$dir/whats-new-phone-dark.png"
esac
case "$sets" in *beside*)
  "$slot" node scripts/screenshots.mjs --only pr-in-place --out "$tmp"
  cp "$tmp/follow-up-pr-in-place-docked.png" "$dir/pr-beside-desktop-light.png"
  cp "$tmp/follow-up-pr-in-place-phone.png" "$dir/pr-beside-phone-dark.png"
esac
rm -rf "$tmp"
node "$here/gallery-index.mjs" "$dir"
