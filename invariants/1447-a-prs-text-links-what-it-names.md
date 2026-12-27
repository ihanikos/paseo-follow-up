1447. **A PR's text links what it names** (`a-prs-text-links-what-it-names`). In a pull request's own words (its title,
   description and conversation, wherever `PrDetailBody` or `PrHeadline` draws them) a bare "#12" links to that
   repository's PR or issue whether or not Follow-up tracks it, "!12" to its GitLab merge request, and an issue key
   to its issue when Follow-up knows where that team's issues live; an unknown key, code and a colour stay words. The worker
   works out every address from what it holds (`prTextLinks`, `links` on the description's read): no request is made
   for a link until a hover or a press, and the client builds none itself.
   In a title only issue keys (and a PR's full "owner/repo#12") link: a bare "#10" there is nearly always a part's number
   (`titleLinks`, 2026-12-27).
   They are the PR links every other text has (`a-pr-link-previews-its-pr`, `a-pr-link-opens-its-page`). A number that turns
   out to be an issue previews that issue, and a press on it then opens the forge; pressed before that is known, the page
   shows the issue with Open on GitHub, and nothing opens by itself after the press. 2026-12-27, the developer:
   "compare the two, in graphite the PR reference creates a url we can click, do that in our PR view too". Guarded by
   `tests/pr-text-links.test.ts`.
