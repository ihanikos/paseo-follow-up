# Third-party notices

## Progress

Follow-up's questions (the ask, record and withdraw tools, the Stop, Work around and Keep building
question modes and their rules, the "big question" test, and the question dialog with lettered
options, a recommendation and Copy) and the activity log are adapted from
[Progress](https://github.com/stevecastaneda/paseo-plugins/tree/main/progress) (`@stevecastaneda/paseo-progress`
1.14.0) by Steve Castaneda.

Follow-up's reader of a Progress run (`shared/progress-run.mjs`, docs/outside-runs.md) ports parts of Progress 1.17.1 (checked against 1.19.2)
under the same license: the run file's line format and event checks, the latest-run and per-workspace rules
(`latestRun`, `workspaceView`, `folderRunLeftBehind`), the stuck rule and the answer message (`answerMessage`).

```
MIT License

Copyright (c) 2026 Steve Castaneda

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Simple Icons

The Linear, Slack, GitHub, Notion, Google Docs and Claude marks in `client/brand-icons.ts` are from
[Simple Icons](https://simpleicons.org) 13.21.0, released under CC0-1.0 (public domain). The marks themselves are
trademarks of their owners and are used only to say which service a linked item comes from.

## Voice notes: opus-decoder and libopus

Follow-up decodes Telegram voice notes (OGG/Opus) with its one runtime dependency, [opus-decoder](https://github.com/eshaz/wasm-audio-decoders/tree/main/src/opus-decoder)
0.7.12 by Ethan Halsall (MIT). It is installed from npm with Follow-up, and its code runs only when a voice note arrives
(`server/telegram-voice.ts`). Its own dependencies: `@wasm-audio-decoders/common` 9.0.7 (MIT) and `simple-yenc`
1.0.4 (MIT) by the same author, and `@eshaz/web-worker` 1.2.2 (Apache-2.0). opus-decoder includes
[libopus](https://opus-codec.org) compiled to WebAssembly, under libopus's BSD 3-Clause license (Copyright the Xiph.Org
Foundation and contributors). Follow-up's package also carries a built copy of opus-decoder with those dependencies,
`server/vendored/opus-decoder.cjs`: the same code, bundled by `scripts/vendor-ascii.mjs` with its text escaped to
ASCII, under the same licenses below. The Ogg demuxer in `server/ogg-demux.ts` is Follow-up's own.

```
MIT License

Copyright (c) 2021-2023 Ethan Halsall

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### @eshaz/web-worker (Apache-2.0)

`@eshaz/web-worker` 1.2.2, a fork by Ethan Halsall of [web-worker](https://github.com/developit/web-worker) by Jason
Miller, comes in with opus-decoder (Follow-up doesn't use its worker). It ships no NOTICE file. Its license:

```
Copyright 2020 Google LLC

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```
