#!/bin/sh
# a-pr-step-needs-permission, for the shell (docs/prs.md#the-shell). An agent's hook runs this before every shell command,
# so it only looks for the words of shared/pr-shell.ts; what has none of them goes on at once, without starting Node.
# In the hook's JSON a new line is written \n, so a word may stand right behind one. It never exits with 2, which would stop the command.
# The way out when it misfires: a file named pr-guard.off beside this one. It counts from the next command on, in open sessions too, and needs no worker.
[ -n "$PASEO_AGENT_ID" ] || exit 0
here=${0%/*}
[ -e "$here/pr-guard.off" ] && exit 0
call=$(cat) || exit 0
printf '%s' "$call" | LC_ALL=C grep -Eq '(^|[^A-Za-z0-9_]|\\[nrt])(gh|gt|glab|hub)([^A-Za-z0-9_]|$)|[aA][pP][iI]\.[gG][iI][tT][hH][uU][bB]\.[cC][oO][mM]' || exit 0
printf '%s' "$call" | node "$here/pr-guard-hook.mjs"
exit 0
