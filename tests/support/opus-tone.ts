/**
 * 20 ms Opus packets of a generated tone sweep (ffmpeg's aevalsrc through libopus, 12 kbit/s), one channel and two, for
 * tests that compare decoded audio: the default packets of ogg.ts and webm.ts decode to silence, which hides a decoder
 * that reads wrong. No recording of anyone.
 */
const packets = (list: string) => list.split(" ").map(p => new Uint8Array(Buffer.from(p, "base64")));
export const TONE_MONO = packets([
  "S0EDg2/EYcDQru/PbHC79tttxt51jnYC4iiMAAAA S0EBuhqAcBfRlX2UlYeLev/C+Bls65/mjo9Y7EAA SwG2PV7IU8MN+tSBFdb1MzrULavNfOedbIwQzq+4",
  "SwG2fbh1jI/j1oWR6iwgsQF9irUO33IsEp422ZVY S0ECsVBct//FOEeAokuY2hKsYRg+zdDvLpM1qAAA SwG2fYBwF9FkZNfrDo167H9XPothTw6KrVYUVT28",
  "S0ECpRwMCbQnW0cVMJBoCzsgZ1C70ERG5D797wAA SKqHLbZd0/b9Y7PyDWVXrQ2FxGPsnLvP+A19BM74 SLsBwHAQS6jW76qdy9QibzeiV5lD2x2Ct3lUlf9r",
  "SwGtuYtkPV1m3WGSpnuSmkZJOsWEozEPYrmGk47i S0EBrDpx571dZtqFsQL/XXzx6nppQISgcBgnuegA S0EBrI3xETlxuaya7DnoNsInOVpnYqCct1Vz9LgA",
].join(" "));
export const TONE_STEREO = packets([
  "S0EDg/mKrHuLnjagNmJxPat48uSngnK6doaYAAAA S0EAtLPsJh0/RrpKv3/pq5EEfWF9gDmA2S2Yts0w S0EBuTNda0m+EVIXM4RuroCNuBbciKx+Co/rlYgA",
  "S0ECuTNceTgs3wGbITjozdFYc9tsKBNmO4Yt+wAA S0EGu1QDZHsm0eLdeTUkFEOFsHWGVaclAAAAAAAA SLaCWTzGv/EhfxCkNp0Ufv0BILNmy+CN13rL8mMQ",
  "SLSzcr8TKxiiieM0k3B29vnX+6mXA0ODMM3foKzs SKvONqsmGmyQEssfhkLb4SpNeCfTtHX59fCMYbOe SLO0jLe+YrrEOsV61A2lt1/d3L14YklNHyZtZsOA",
  "S0ECt8bIIXLM7WU+N3LqRTGKhPsUejiUA3TOgQAA S0ECvBtCQhhPoSJYjjKzLfVMdVDl9zUKlIfehgAA SLFsyFfy5zPqdVcx6TDZ6KbhgnD0yc4l53/0rgi7",
].join(" "));
