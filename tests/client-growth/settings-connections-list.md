raw: 0
gzip: 1200

Settings → Connections as one list. What grew: the rows every settings page after this one is made of
(client/settings-rows.tsx: a row that opens in place, one option under it, the fold that counts what was changed), the
page itself (client/connections.tsx) and its texts. The old sections, their help texts, setup's own copy of the plugin
cards and texts nothing used any more are already taken off. Measured on 2026-12-25 against the PR below it:
+2,387 raw / +1,780 gzip. On main with the image zoom in, the same code is +2,762 raw / +2,235 gzip: the zoom shifts which
names the minifier keeps short. These numbers plus the allowance cover that, with some room for the next such shift. The last part came with its review: a failed read
said on the row with a retry, and an empty list that waits for every first read before it says so.
