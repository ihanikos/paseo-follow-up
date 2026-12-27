# Pictures for a PR

Renders, recordings and measurements that show what a PR does belong to the PR, not to the code. They stay out of the
tree: until 2026-12-27 they were committed under `docs/evidence/` and `docs/design/`, 1,213 files and 216 MB of the
tree's 271 MB, copied into every checkout and worktree.

## Add them

```
npm run evidence -- card-colors shots/before.png shots/after.png
npm run evidence -- card-colors shots/
```

It makes one commit with only those files, puts it on GitHub under `refs/evidence/<date>-<name>-<id>` and prints a
Markdown line per file for the PR's description. That ref isn't a branch, so no clone, fetch or worktree brings it
along. The links name the commit, so they always show the same picture. Your checkout stays as it was.

- Fictional data only, as everywhere in this repo (a real name in a file's name or text is refused), and compressed (`pngquant`): 20 MB a file, 100 MB a set at most.
- It takes the author and the Co-Authored-By lines from your checkout's newest commit.
- `EVIDENCE_GIT=<path>` pushes with that git instead, on a machine whose pushes go through a wrapper.
- Screenshots the README, the plugin page or the release notes show stay in `docs/screenshots/`.

## Look at them

- In the PR: the links open for everyone.
- `npm run evidence -- --list` lists the sets, `npm run evidence -- --get <commit or ref> <folder>` copies one out.
- Older ones, from before 2026-12-27, are in the history:
  [docs/evidence](https://github.com/tomgrin10/paseo-follow-up/tree/b52c3434dfd5d9addcb54ed5b5b7b237a56fc4c7/docs/evidence)
  and [docs/design](https://github.com/tomgrin10/paseo-follow-up/tree/b52c3434dfd5d9addcb54ed5b5b7b237a56fc4c7/docs/design).
  A local copy of one folder:
  `git archive b52c3434dfd5d9addcb54ed5b5b7b237a56fc4c7 docs/evidence/<folder> | tar -x -C <somewhere outside the repo>`.
  Every link to them in PRs, issues and docs names a commit or a branch that is kept, so it still opens.

The command is `scripts/evidence.mjs`; `scripts/picture-text.mjs` reads the words inside a picture for the name check.
`tests/pictures-stay-out-of-the-tree.test.ts` fails on a picture anywhere else in the tree.
