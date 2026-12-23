raw: 900
gzip: 520

A chat's Needs you card stays until its last item is settled: the settled lines and their places (shared/card-items.ts, SettledLine in client/needs-you.tsx) and the chat's card that keeps the block (ChatAsk in client/brief.tsx). It reuses the Needs you block, the place-holding list and the answer wording the client already had.
