1218. **An ask shows its links.** (`an-ask-shows-its-links`) A PR or an issue that an item in Needs you names is a link
   when Follow-up already holds which one it is, and the links it holds that the words don't name stand under the ask.
   - **From data already here**: the URLs in the task's evidence and note, its `afterPrs`, the workspace's PRs, and for
     a number none of those has, what the workspace's other tasks link (`askLinksFor`). No GitHub read is made for it.
   - **Never a guess**: a number that fits two repositories links nowhere in the text; each one it could be is a chip
     with its repository's name (`refsNamed`, `shared/change-refs.ts`). The same for a number after a hyphenated word
     ("docs-only #83"): it may be a repository nothing here knows, so it is a chip, never a missing link.
   - **Old evidence doesn't pile up**: when the evidence changes under the same ask, a link of the old one stays only
     while the ask names it or says links are below, and a PR that ended goes unless the ask names it (`linksStillAsked`).
   - **"Links below" is true or refused**: it passes when every PR the ask names is found, and otherwise the refusal
     names the missing ones and the `links` to pass. The links then stand under the ask, also when
     its words link the same numbers. A "below" that compares or places ("below 50 ms") never counts.
   - **Every ask, every surface**: a task's ask, a question and `needs_you`; the panel, the chat card, Home, Catch up, a
     phone, Telegram and Slack. A task stored before this gets them when it is shown, without its agent writing again.
   2026-12-22, the developer, on an ask that said "(links below)" with none there: "What's 'below'???". Guarded by
   `tests/ask-shows-its-links.test.ts` and `tests/ask-carries-what-it-points-at.test.ts`.
