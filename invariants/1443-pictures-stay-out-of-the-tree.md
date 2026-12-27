1443. **A PR's pictures never enter the tree** (`pictures-stay-out-of-the-tree`). Renders, recordings and measurements
   made for a PR go up with `npm run evidence` (`scripts/evidence.mjs`): one commit per set on `refs/evidence/…`,
   which no clone, fetch or worktree brings along, with links that name the commit. The tree holds only pictures the
   README, the plugin page, the release notes or the app show (`docs/screenshots/`, at most 30 MB; `assets/`).
   2026-12-27: `docs/evidence/` and `docs/design/` had grown to 216 MB of the tree's 271 MB, copied into every
   checkout. How to: docs/evidence.md. Guarded by `tests/pictures-stay-out-of-the-tree.test.ts`.
