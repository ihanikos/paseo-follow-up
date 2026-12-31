// Invariants 461 (`a-pr-link-previews-its-pr`) and 462 (`a-pr-link-opens-its-page`): every PR link in Follow-up goes
// through the one wrapper in client/pr-link.tsx, never per-site code, and the wrapper hovers through the DOM (invariant
// 287), reads through the page's read only once open (invariant 328) and routes a press through `linkPressGoes`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

test("RichText's links hand every PR link to PrLinkText", () => {
  const s = src("client/rich-text.tsx");
  assert.match(s, /function LinkRun[\s\S]{0,500}prLinkOf\(url\) \? prLinkText\(\)[\s\S]{0,80}if \(PrLinkText\) return <PrLinkText/);
});

test("each site that draws a PR link uses the wrapper", () => {
  const sites: [string, RegExp][] = [
    ["client/kit.tsx", /function PrLinkButton[\s\S]{0,700}usePrLinkSeam\(link\.url/], // Needs you's icon link, PR statistics' rows
    ["client/needs-you.tsx", /<PrHover url=\{item\.pr\.url\}/], // Open #N on a person part
    ["client/row-chips.tsx", /chip\.kind === "openpr" \? <PrHover/], // a row's PR chip (Home, the sidebar, the workspace index)
    ["client/row-chips.tsx", /chip\.kind === "openpr"\) \{ pressLink\(/],
    ["client/brief.tsx", /<PrHover key=\{`l\$\{i\}`\} url=\{l\.url\}/], // a brief's links
    ["client/brief.tsx", /m\.kind === "open_pr" && m\.url\) pressLink\(/], // Open PR
    ["client/view-r.tsx", /usePrLink\(res\?\.url, rowRef/], // a workspace's resource lines
    ["client/linked.tsx", /usePrLinkSeam\(url, rowRef/], // a linked item that is a PR
    ["client/pr-stats.tsx", /<PrLinkButton [^\n]*link=\{\{ url/], // PR statistics' rows
    ["client/card-blocks.tsx", /usePrLinkSeam\(url, node/], // a card's refs
    // Callbacks of their own, which opened the page or the browser before (`a-pr-opens-beside-its-context`).
    ["client/card-blocks.tsx", /pressBeside\(f\.url!/], // a card's file list
    ["client/card-prs.tsx", /openRow = [^\n]*pressBeside\(url/], // a PR card's rows
    ["client/daily-message.tsx", /openTold = [^\n]*pressBeside\(url/], // the daily message
    ["client/source-strip.tsx", /e\.url && pressBeside\(/], // an item's evidence
    ["client/morning-brief-settings.tsx", /pressBeside\(it\.url!/], // Settings → Sources' examples
    ["client/spec.tsx", /accessibilityLabel="Open the spec" onPress=\{\(e\?: unknown\) => pressBeside\(url/], // the spec, and its artifacts
    ["client/spec.tsx", /pressBeside\(a\.url/],
    ["client/run-terminal.tsx", /const link = [^\n]*pressBeside\(url/], // a PR a command printed in its card's terminal
    ["client/view-r.tsx", /openRes = [^\n]*pressBeside\(i\.url/], // the new view's rows
    ["index.client.tsx", /if \(url\) pressBeside\(url/], // the Command Center's "open the spec"
  ];
  for (const [file, re] of sites) assert.match(src(file), re, `${file} draws a PR link outside the wrapper`);
});

test("every link that previews says where its press goes through usePrHint, as the setting is", () => {
  for (const f of readdirSync(new URL("../client/", import.meta.url)).filter(f => f.endsWith(".tsx"))) {
    const s = src(`client/${f}`);
    assert.doesNotMatch(s, /["`]Opens it (in Pull requests|beside)/, f);
    if (/= usePrLinkSeam\(/.test(s)) assert.match(s, /usePrHint\(\)/, f);
  }
});

test("every surface outside a KeyboardRoom brings the panel: chat rows, the pill and the sidebar", () => {
  assert.match(src("index.client.tsx"), /const client = withPrPanel\(/);
  for (const f of ["client/pill.tsx", "client/sidebar-view.tsx"]) assert.match(src(f), /<PrPanelHost theme=/, f);
  for (const line of src("index.client.tsx").split("\n").filter(l => l.includes("=> <KeyboardRoom"))) assert.match(line, /<KeyboardRoom [^>]*theme=\{props\.theme\}/, line.slice(0, 80));
});

test("a PR link in the Pull requests page's own pane opens in that pane, and Close returns to the PR it was read from", () => {
  const s = src("client/prs.tsx");
  assert.match(s, /return setPrPane\(key => \{ if \(samePrKey\(key, open\)\) return; markSeen\(key\); follow\(key\); \}\)/);
  // The pane is known whatever the setting says as it draws: openPrBeside reads the setting at the press.
  assert.doesNotMatch(s, /prsBesideNow/);
  // Each root that pane has is one takenByPane knows (client/pr-panel.tsx).
  const known = /openerNow\(\)\?\.closest\('([^']+)'/.exec(src("client/pr-panel.tsx"))![1]!;
  for (const [, id] of s.matchAll(/<View testID="(follow-up-pr-(?:pane|linked))"/g)) assert.ok(known.includes(`"${id}"`), id);
  assert.match(src("client/pr-link.tsx"), /if \(takenByPane\(target\.key\)\) return true;\n/);
});

test("Esc on Statistics goes back to the list only with no PR open over it", () => {
  assert.match(src("client/prs.tsx"), /if \(e\.key === "Escape" && !prShown\(\)\) deps\.onView\?\.\("list"\)/);
});

test("every owner of a PR sheet hands it each press, so the open PR pressed again is heard", () => {
  let owners = 0;
  for (const f of readdirSync(new URL("../client/", import.meta.url)).filter(f => f.endsWith(".tsx"))) for (const [line] of src(`client/${f}`).matchAll(/<PrSheet .*/g)) { owners++; assert.match(line, / press=\{sheet\}/, f); }
  assert.ok(owners >= 5, `${owners}`);
});

test("the wrapper hovers through DOM events, reads through the page's read, and routes a press by linkPressGoes", () => {
  const s = src("client/pr-link.tsx");
  assert.doesNotMatch(s, /onHoverIn|onHoverOut/, "a Pressable's hover is contained (invariant 287)");
  assert.match(s, /addEventListener\("mouseenter"/);
  assert.match(s, /useDescription\(subject\)/, "the page's one read and cache");
  assert.match(s, /const preview = !on \|\| !theme \? null/, "nothing previews (or reads) with the feature off");
  assert.match(s, /linkPressGoes\(pressOf\(e\), featureOnNow\("prs"\)\)/);
  // The preview body mounts only while open, so its read happens only then.
  assert.match(s, /open && box \? <PreviewPopover/);
});

test("every press that can open beside the view carries its event, so Cmd-click stays the browser's; hover previews don't wait for that choice", () => {
  for (const f of readdirSync(new URL("../client/", import.meta.url)).filter(f => f.endsWith(".tsx") && !/^pr-link/.test(f))) {
    for (const line of src(`client/${f}`).split("\n")) for (const [, rest] of line.matchAll(/\bpress(?:Beside|Link)\((.*)/g)) assert.match(rest!, /, (e|at)(\)|,)/, `client/${f}: ${line.trim().slice(0, 160)}`);
  }
  // The callbacks between a chip or a move and its press hand it on (each control passes its own press through).
  assert.match(src("client/row-chips.tsx"), /onPress=\{e => \{[^\n]*onChip\(s, chip, e\); \}\}/);
  assert.doesNotMatch(src("client/brief.tsx"), /onPress=\{\(\) => press\(m\)\}/);
  assert.match(src("client/question-context.tsx"), /<PrHover url=\{link\.url\}/);
});

test("the page opens a PR the list doesn't hold, with the forge button from the first frame", () => {
  const s = src("client/prs.tsx");
  assert.match(s, /function LinkedPane/);
  assert.match(s, /!inbox\.rows\.has\(open\)/);
  assert.match(s, /fallbackShown\(\{ loaded: !!d, failed/);
  assert.match(src("index.client.tsx"), /bindOpenPrPage\(target => client\.openScreen\(\{ screenId: PRS_SCREEN, params: linkParams\(target/);
});

test("client/pr-link.tsx binds itself into the seam on import, and index.client.tsx imports it before anything renders", () => {
  assert.match(src("client/pr-link.tsx"), /\nbindPrLinkSeam\(usePrLink, PrLinkText, usePrRoom, pressBeside\);\n/);
  assert.match(src("index.client.tsx"), /from "\.\/client\/pr-link"/);
});

test("a held touch on a web phone opens the sheet and swallows the click after it; the preview takes the link's font", () => {
  const s = src("client/pr-link.tsx");
  assert.match(s, /addEventListener\("touchstart", start/);
  assert.match(s, /held\.current = true; dispatch\(\{ type: "close" \}\); setSheet\(true\)/);
  assert.match(s, /addEventListener\("click", click, true\)/);
  assert.match(s, /const onPress = useCallback\(\(e\?: unknown\) => \{ if \(held\.current\) \{ held\.current = false; return; \}/);
  assert.match(s, /passThrough\(n\); withFont\(font\)\(n\);/);
});
