raw: 260
gzip: 420

An ask in Needs you links the PRs and issues it names, on every surface. The bytes are the reader that finds the numbers in the text and matches each to a PR or an issue it knows (`shared/change-refs.ts`), the chips for a link the words don't name or a number that could be two PRs, and the provider that hands the workspace's PRs to each surface (`client/ask-refs.tsx`). They must be in the client: it draws the ask's words, so it is what turns a number in them into a link, from the PRs it already holds and with no new request. Measured on main with #1205 in it (98c47c08): +4,260 raw / +1,636 gzip. The numbers above leave a little room, because gzip shifts as other PRs land.
