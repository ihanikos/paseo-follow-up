# Releasing

**Permission.** No agent releases outside these rules (the maintainer, 2026-12-08: "Please don't release minor version before
me approving the release notes in an rc" / "patch versions are fine, I trust you"). Features and fixes ship to a beta
by default; betas need no ask.

- **A minor or major stable** (`X.Y.0`) ships only after an rc (`X.Y.0-rc.N`) carried its final curated notes, was
  installed, and the maintainer approved those notes. Cut the rc, install it, tell them, and wait. Their OK naming the version is not
  enough on its own. Quote their approval of the notes in the release commit body.
- **A patch** (fixes only) needs no per-version ask: beta first, then tell the maintainer it shipped.
- **A stable hotfix** is a patch too and needs no ask either (the maintainer, 2026-12-05: "If it's not that hard I give you perms to release a patch by yourself"). It may skip its own beta
  when the fixed code already ran live in a beta (see [Stable hotfix](#stable-hotfix)). Tell the maintainer after it ships.

## In a feature PR

- **Release-note fragment.** If users can see or feel the change, add `changes/<branch>.md` with one to three `- ` bullets. Write them for the person using Follow-up, in plain words,
  with no PR numbers, file names or em dashes. The rules are in `changes/README.md`, and `npm run check:notes` (part
  of `verify`) enforces them. Pure refactors, tests and CI changes need no fragment.
- **No version bump.** Don't bump `package.json` or tag in a feature PR.
- **Rebase onto main** before opening, and keep the diff focused.

## Merging a PR

CI runs in two steps so Follow-up leaves runners for the owner's other repositories (invariant 963,
`follow-up-leaves-runner-headroom`):

1. **While a PR is a draft**, each push runs a quick check, `verify (draft, quick)`, and nothing else.
2. **When the PR is marked ready**, the full `verify` and `release-note` run, and on every later push too.
3. **Right before merging**, after the PR's last push, add the `ready-to-merge` label. That starts `scale-live`, the
   third required check. Once a PR has the label, every later push runs `scale-live` again, so add it only once.
4. **Merge when all three are green**: `verify`, `scale-live` and `release-note`.

Until the label is on, the PR shows `scale-live (waits for ready-to-merge)`, which is skipped and isn't the required
check, so GitHub keeps the merge button blocked.

**Add the label only after main is merged in and the last push is done.** A label event runs the workflows saved in the
PR's merge ref (`refs/pull/N/merge`), and GitHub doesn't refresh that ref when `main` moves. Opening the PR page, or
reading the PR through the API, makes GitHub recompute it. The harness's `merge-at.sh` does this for you: it waits
until the merge ref is current `main` plus the PR's head, adds the label, and stops with a plain message (exit 7) if
`scale-live` hasn't started within 5 minutes.

**Merging by hand:** mark the PR ready, wait for `verify` and `release-note`, open the PR page, add `ready-to-merge`,
check within a few minutes that `scale-live` shows as queued or running (if it doesn't, remove the label, reload the
page and add it again), and merge once it's green.

## Cutting a release (the orchestrator's job)

The orchestrator is the maintainer, or the coordinating agent they run releases from. Feature agents report their PR to it and
stop.

1. Start from a clean `main` that has every PR to ship.
   Main's `scale-drift` must not stand on an unconfirmed step: `node scripts/scale-probe.mjs --release-check` passes a
   green one that saw no step, and treats a step (scale-drift warns and its `scale-drift-probe` job ran) or a red one as
   suspect until a same-runner paired probe (`.github/workflows/scale-probe.yml`, main against `SCALE_PROBE_BASE`) reads
   it, with the verdict `scale-drift-judge.yml` gives (`driftJudgement`, drift-is-judged-by-its-probe). Cross-runner level alone clears; a confirmed step refuses. When the probe can't
   tell yet, or isn't read within `PROBE_WAIT_MIN` (45 min; a release runs under a 5300 s timeout; its probe goes first in the probe slots, invariant 1176), more pairs
   start (about `PROBE_ROUND_MIN` min a round, at most `PROBE_ROUNDS`, plus one top-up when pairs were lost): a beta (`--version`) goes on and says so, an rc or a stable exits 3 and is rerun, and after
   `PROBE_MAX_PAIRS` undecided pairs it goes on with the numbers in its log and on the drift alert (a-probe-says-when-it-cant-tell) (`SKIP_DRIFT_OK="<why>"` only when the step is understood;
   confirm-drift-with-a-paired-probe).
   Still short of `PROBE_MAX_PAIRS` pairs after the top-up: nothing more starts by itself, and a rerun reads the same pairs.
   Start more by hand, `node scripts/scale-probe.mjs --start --head <sha>` (the refusal prints it with the sha), and release
   again once that run is done, or use `SKIP_DRIFT_OK`. Fewer than `PROBE_PAIRS` pairs read and none coming is no verdict, so
   it stops a beta too.
2. **Notes come in two tiers.**
   - **A beta** gets no CHANGELOG section. Its fragments stay in `changes/` for the next stable or rc, and its GitHub
     release shows them as they are.
   - **Pick the version right before releasing, and keep the notes short** (AGENTS.md, "Versioning" and "Release
     notes"). Run `npm run release:version` to get the version; a minor or major goes to the maintainer as an rc with its
     notes (see Permission). After an rc it prints the rc's own version (`2.6.0` once `v2.6.0-rc.N` is tagged and
     `v2.6.0` isn't), never one counted past the section the rc wrote. The same goes for any curated section with no tag
     yet, unless it's a patch and a feature note is pending: that makes a minor. Features ship in a minor, never a patch, and a minor or patch gets one intro line and
     at most 6 bullets; a minor may add up to 3 screenshots (image lines, not counted toward its characters). A minor
     that carries a lot may instead go by area: one `###` heading per area (at most 9), 1 to 5 bullets each, under 4500
     characters, up to 6 screenshots under the areas they show (AGENTS.md, "Release notes").
   - **A stable version or an rc is curated.** `npm run release:notes <version>` (`scripts/release-notes.mjs`)
     writes a DRAFT section: the fragments as starting material under a `<!-- DRAFT … -->` line, then a generated
     "All N changes since <last stable>" in a collapsed `<details>` block (every fragment, deduplicated and grouped by
     area; N counted by the script, never typed, invariant 459), and deletes the fragments. Rewrite the draft into a short section grouped by what a user gets, lead with
     what matters, cut internal fixes, and delete the DRAFT line. `check:notes` (in `verify`, so in the publish
     workflow too) fails while the line is there. A curated section can use `###` headings, paragraphs, images and
     a `---` rule; What's new shows them as written, the first paragraph as the intro and what follows the rule (the
     credits) as a quiet footnote. An image is a line of its own, `![alt](url#WxH)`: the alt text is what a screen
     reader says, `#WxH` is its shape (so the sheet reserves it before it loads), and the URL is
     raw.githubusercontent.com at a full commit hash, never `main`, so re-shooting a screenshot never changes notes
     already shipped. Commit the image first, pin to that commit, and merge with a merge commit (not squash or rebase),
     so the commit stays in `main`'s history; `tests/changelog.test.ts` fails otherwise. Pass `-- --allow-empty` for a release with nothing user-facing.
   - **An rc** (`2.6.0-rc.N`, `3.0.0-rc.N`) carries its version's own section (`## 2.6.0`), a minor's or a patch's as
     much as a major's (Q205=A, 2026-11-30: any rc shows its version's notes). A later rc or the final `2.6.0` keeps
     the curated text as written and adds its new fragments to the full list (the final release finds its rc by the
     `v2.6.0-rc.*` tag). In the app, `notesVersion` (`shared/changelog.ts`, mirrored in `scripts/release-notes.mjs`)
     maps an rc to that section, so 2.5.1 → 2.6.0-rc.0 shows What's new once, and rc.N → 2.6.0 doesn't show it
     again. Betas stay quiet. The parser skips each `<details>` list up to its `</details>`, so a full list never reaches What's new and every
     stable section above or below one still does.
   - **Reread the plugin page** for a stable or an rc: `OVERVIEW.md` and the one description in `package.json`
     and `paseo-plugin.json` are what Paseo's plugin listing shows. Do they name this section's headline features?
     `tests/plugin-page.test.ts` (invariant 122) catches length, version labels and a second description, not a
     missing feature.
   - **Reread the README** for a stable or an rc: does `README.md` cover what this release lets people do, with
     images that still show the current UI? Fold a new capability into the section it belongs to, in the README's
     own words. It stays a general front page, never release notes: no version numbers, no "new", no changelog
     lists, and it cuts what is stale. The README ships in the npm package, so fix it in a PR before the tag.
   - **Check the newest agent CLIs** for a stable or an rc, and before a pin in `scripts/agent-pins.json` moves:
     `npm run check:newest-agents` installs the newest Claude Code, Codex, Pi and OpenCode into a temp folder and fails
     with the tool's name when one of them offers an AI job a tool (about 30 s, no credentials).
   - `check:notes` also fails when a stable version or an rc has no section for the version it carries. Never edit a released
     section, except to fix wording.
3. **For a beta, render every kept scene once** on the VM, before its notes images are picked. Run each scene on its own, so no
   scene's seed cuts another's (invariant 976), through the VM's `harness-slot` wrapper (`scripts/shots/` holds only kept scenes):

   ```sh
   names=$(node -e 'import("./scripts/shots/index.mjs").then(async m => console.log((await m.loadScenes()).flatMap(s => s.names).join(" ")))')
   for n in $names; do harness-slot node scripts/screenshots.mjs --out "shots-beta/$n" --only "$n" || echo "FAILED $n"; done
   ```

   A failing scene blocks that beta's notes images until it is fixed (the fixture or the scene, never a longer
   timeout). It does not block merges. This is the only scheduled render: no nightly CI job or VM timer.

   Before each rc, and before a beta that changes `client/` or what the worker sends to the app, also run the big-workspace
   check (`a-big-workspace-costs-what-a-small-one-does`, about five minutes; CI has no browser):
   `harness-slot node scripts/check-big-workspace.mjs`, with `PLAYWRIGHT_CORE`, `CHROMIUM` and
   `HARNESS_PASEO=system` set. A FAIL names the phase and the count that grew; it is fixed before that release, and a limit in
   `scripts/big-workspace-rules.mjs` moves only for work a person can see.
4. In the same commit, bump the version in `package.json` and `package-lock.json` together, commit
   `chore: release paseo-follow-up vX.Y.Z`, and push an immutable `vX.Y.Z` tag. Never move a published tag.
5. `.github/workflows/publish-npm.yml` runs on the tag. It checks:
   - the tag is on `main`, or a stable `vX.Y.Z` is on its own `release/vX.Y.Z` branch (a
     [stable hotfix](#stable-hotfix); prereleases stay main-only), and it matches `package.json`;
   - trusted publishing (OIDC) authorization;
   - then runs `npm run verify` and `npm run test:install` with the Paseo, Claude and Codex CLIs pinned in `scripts/agent-pins.json`,
     and `npm pack --dry-run`.

   Then it publishes:
   - A version with a prerelease part (`1.4.0-beta.24`) goes to the `beta` dist-tag and must never be `latest`.
   - A stable version goes to `latest`.
   - A GitHub release follows (a prerelease for any version with a prerelease part). **Every release page has
     notes, in one format** from `scripts/release-body.mjs`: an install line on top, `## What's new`, then
     `## Install` and the verification sentence. The notes are the version's curated CHANGELOG.md section for a
     stable or an rc (the collapsed full changelog included), and for a beta the `changes/` fragments any
     commit added since the previous tag, as written, even ones folded into a curated section before the tag (read
     as last seen before the fold; the net diff would list none, and 2.6.0-beta.13's page would have read as a
     maintenance release after 2.6.0's notes folded all 10). A beta only renders its fragments; they stay in `changes/` for the next
     curated section. A beta with no fragments says "Maintenance release; no user-visible changes." The install
     command appears once, at the top; `## Install` holds the update command, the dist-tag note, the Paseo floor and,
     only when that run did those checks, the verification sentence. Preview a body
     with `node scripts/release-body.mjs <tag>`, or the next beta's
     from this commit with `--next`. CI runs `--next` on every pull request and push (`a-beta-page-renders-before-its-tag`),
     so a note it can't render fails there and not after npm has the version (v2.12.0-beta.0). This is the GitHub page only: in the app, What's new opens after
     a stable update that brings new release notes, unless the switch is off; betas never do. So every stable
     section, a patch's included, is written for that sheet. `tests/release-body.test.ts` covers the format and that the workflow uses the renderer.
6. `scripts/publish-npm.mjs` waits up to 45 minutes for matching registry integrity **and** the expected dist-tag.
   Every probe uses cache revalidation headers and a fresh query key so cached 404s cannot end verification early.
   The publish job allows 90 minutes, leaving the full verification window after its checks. An npm acceptance
   receipt stays accepted even if registry visibility is delayed. A timeout reports `NPM_ACCEPTED_NOT_VISIBLE`,
   explicitly keeps the existing tag immutable and does not create release notes. Real npm rejection, different
   contents at the same version, or a prerelease on `latest` still fail. `tests/npm-publication.test.ts` covers delayed
   metadata and tags, transient errors, acceptance receipts, immutable contents and release-note gating.
   Wait for registry integrity verification before saying the version is on npm. To retry a failed publish, run the
   workflow with `workflow_dispatch` and the existing tag. The verifier is loaded from the running workflow’s
   commit so tags that predate that script can still be retried; the package contents stay at the release tag. If a fix is needed, ship it as the next version rather
   than moving the tag. A retry whose preflight still returns 404 resumes verification when npm reports the version
   was already published (`EPUBLISHCONFLICT` or its duplicate-version message); an ordinary authorization E403
   still fails, and verification still rejects different contents.

7. **After a stable, update the plugin's listing** on [getpaseo/plugins](https://github.com/getpaseo/plugins), the
   same day and never for a beta or an rc. Open a PR titled `Bump tomgrin10/follow-up to X.Y.Z` without waiting for
   the registry's bump bot: in `plugins/tomgrin10/follow-up.json`, repin the artifact (version, `resolved` and
   `integrity` from npm), set `repository.commit` to the commit `vX.Y.Z` points to and `reviewedAt` to now. Replace
   the previous release's review evidence: rewrite every `passed` entry that names the old version (the `integrity`
   summary at least) for the new tarball, and point `review.reviewUrl` at the new PR once it is open (a second commit
   on the same branch). Compare the old and new npm tarballs and update the `review` block to match what the release
   does: a `changes` entry, plus every capability, note or dependency entry it widens
   ([REVIEW.md](https://github.com/getpaseo/plugins/blob/main/REVIEW.md)). Never understate it. Run that repo's `validate` script
   there with `-- --changed --online`, open the PR, and never merge it or nudge the maintainers. If the icon, name,
   description or screenshots changed, check https://paseo.sh/plugins/tomgrin10/follow-up shows them.

## Stable hotfix

A fix stable users need now, without the beta line's features (invariant 156,
`stable-hotfix-from-the-last-stable-tag`). It's a patch cut from the latest stable tag, never from `main`. It may
skip its own beta when the fixed code already ran live in a beta; as a patch it needs no ask. Say 2.5.0 is `latest`
and `main` carries 2.6.0's betas. Before any command:

1. **The fix lands on `main` first**, as a normal PR with its `changes/fix-*.md` fragment. A hotfix only carries
   commits `main` already has, so `main` never loses the fix. Find its commit with
   `gh pr view <N> --json mergeCommit -q .mergeCommit.oid` (for an issue, the PR that fixes it).
2. **Base and version:** the base is the newest stable tag (`git tag -l 'v*' --sort=-v:refname | grep -v -- - | head -1`),
   the version is its next patch. Never reuse a shipped version.
3. **No ask: it's a patch** (see Permission). Tell the maintainer after it ships.

Then, start to finish:

```bash
git fetch origin --tags
git worktree add ~/worktrees/fu-release-2.5.1 -b release/v2.5.1 v2.5.0   # base: the latest stable tag
cd ~/worktrees/fu-release-2.5.1 && npm ci
git cherry-pick -x <sha> …                       # the approved main commits, in main's order
# While the base tag's workflows are older than main's (v2.5.x: release-branch rules, npm-publish environment):
git checkout origin/main -- .github/workflows/publish-npm.yml .github/workflows/ci.yml
git commit -m "ci: run checks on and accept a tag from the release branch"
npm run release:version                          # must print 2.5.1 (a feat-* fragment refuses a patch)
npm run release:notes 2.5.1                      # then curate the draft and delete the DRAFT line
npm version 2.5.1 --no-git-tag-version
git commit -am "chore: release paseo-follow-up v2.5.1"
git push -u origin release/v2.5.1                # CI runs verify on the branch
gh run list --branch release/v2.5.1 --workflow ci.yml   # wait until it's green
git tag v2.5.1 && git push origin v2.5.1         # only after green CI
```

- **Pick what goes in** with `git log --cherry-pick --right-only --no-merges --format='%h %s' v2.5.0...origin/main`:
  fixes only, each with its `changes/fix-*.md` fragment. A pick that conflicts or needs a feature first isn't a
  hotfix; ship it in the next minor.
- **A push runs the workflow files of the pushed commit**, so the branch must carry both release-branch rules: CI on
  `release/**` pushes (`ci.yml`), and the tag check (`publish-npm.yml`); a tag on a branch whose workflow only accepts
  `main` fails its first step. Agents run `verify` in CI, not locally (the harness slot refuses it), so wait for the
  branch's CI before the tag. The workflow accepts the tag only when it is on
  `origin/release/vX.Y.Z` for the same version, so push the branch before the tag and keep it until the publish
  is verified. A `workflow_dispatch` retry needs the branch too.
- **`latest` moves, `beta` stays.** A stable publishes to `latest` only (`scripts/publish-npm.mjs`), so beta users stay
  on the newer beta line. The GitHub release is marked Latest with the curated 2.5.1 section.
- **Then reconcile `main`**: a small PR from `origin/main` that copies the tagged `## 2.5.1` section into
  `CHANGELOG.md` verbatim (above 2.5.0, below any newer stable) and deletes the fragments it shipped, so the next
  stable counts from 2.5.1 and doesn't list the fix again. Don't touch `package.json`; main's version is newer. Delete
  the `release/v2.5.1` branch after that PR merges; the tag is the record.

  ```bash
  git worktree add ~/worktrees/fu-reconcile-2.5.1 -b chore/reconcile-v2.5.1 origin/main
  git show v2.5.1:CHANGELOG.md   # copy its ## 2.5.1 section into CHANGELOG.md above ## 2.5.0
  git rm changes/<each fragment v2.5.1 shipped>.md
  npm run check:notes && git commit -am "chore: add 2.5.1's release notes to main"
  ```

## Repository protections

Settings, not files, so they're written down here. Change them deliberately; the before/after of each is in the
harness's `evidence/security/`.

- **Publishing:** only `publish-npm.yml`'s `publish` job can publish, through npm trusted publishing (no npm token).
  It runs in the `npm-publish` environment, which only `main`, `release/v*` and `v*` tags may deploy to, and npm's
  trusted publisher requires that environment. A workflow run from any other branch can't publish.
- **Rulesets:** `main` can't be deleted or force-pushed, by anyone. Merging into `main` needs a PR with `verify`,
  `scale-live` and `release-note` green (`scale-live` runs once the PR has the `ready-to-merge` label, see
  [Merging a PR](#merging-a-pr)); repository admins bypass that rule, because the release commit is pushed straight to `main`.
  `v*` tags can't be moved or deleted once pushed, and only admins create them. `release/**` branches can't be
  force-pushed; only admins delete them (after the reconcile PR).
- **Actions:** GitHub-owned actions only, pinned by full commit SHA (required). The default workflow token is
  read-only, and outside contributors' PRs wait for approval before their workflows run.
- **Dependencies:** `.npmrc` (`min-release-age`, `strict-allow-scripts` with package.json `allowScripts`,
  `allow-git=none`) and `.github/dependabot.yml` (7-day cooldown). A new dependency with an install script fails
  `npm ci` until it's reviewed and listed in `allowScripts`.
  `npm install --global` never reads the project `.npmrc`, so every workflow installs its global CLIs through
  `scripts/global-install.sh` (invariant 1069, `global-installs-are-age-gated`): the same age gate on the command line
  (Paseo's packages exempt), npm 11.10 or later, and one retry on a registry 404 or 5xx. A job that checks out another
  revision (publish, scale-probe, scale-planted) takes the script from the workflow's own sha into `.ci-tools`.

## Backfilling old release pages

`node scripts/backfill-release-notes.mjs` puts every existing GitHub release page in the same format and writes the
new bodies to a folder; it edits nothing. Read them, then run it again with `--apply` (`--only a,b` limits it,
`--except v2.0.0-rc.0` leaves a page alone) to `gh release edit` each one.

- Every page's current body is saved first (`<tag>.before.md` and `backup.json`), so any page can be restored.
- A stable or rc page with notes of its own was curated and is left exactly as it is (invariant
  `backfill-keeps-curated-notes`; rc.0's page tells 1.x users the old id to update).
- A beta page someone wrote keeps its text verbatim under `## What's new`. Only the old install and check boilerplate
  sentences go (the Paseo floor, the install id, install and update commands, the generic checks claim); the dry run
  lists each one. The page's own `## ` headings move one level down.
- A page with no notes gets the release's rendered notes: the betas up to 1.4.0-beta.29 use the per-beta sections
  CHANGELOG.md had at `v1.4.0-beta.68`, later betas their fragments. The 1.1 to 1.3 betas and any release with
  nothing at all say so in one line.
- A backfilled page installs the exact version, uses that release's plugin id, and keeps the verification sentence
  only when the tag's own publish workflow ran those checks, worded "before it was published to npm".
- Running it again changes nothing: a page already in the format is left alone.

## Installing on a host

Users run `paseo plugin install paseo-follow-up`, which installs the `latest` dist-tag. On the developer's own daemon, the
orchestrator installs or switches versions. Feature agents never touch the live install.
