import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript-5";

// An icon-only control says what it is on hover (client/hover-title.ts). A pressable whose face is only an icon (no
// words always drawn: a word behind `&&` doesn't count, as the source strip's marks drop their names when they don't
// fit) takes its hover title from hoverTitle, which sets the DOM title on desktop and shows the same text on a
// phone's long-press. 2026-12-15, the developer on the PR status icons: "also make it so when hovering on this it says
// what they are"; 2026-12-17, on the Assistant's source icons: "MAke sure that whne I hover on these it says what they are".

const PRESS = new Set(["Pressable", "PressScale", "TouchableOpacity", "TouchableHighlight"]);
const ICON = /Icon$|^Icon|Mark$|Glyph|Spinner|Chevron/;
const WORDS = /Text$|Title$|^Marked$/;

/** Icon-only controls that need no hover title of their own, and why. A new one fails until it is listed or titled. */
const ALLOWED: Record<string, string> = {
  "client/card-blocks.tsx:Thumb": "A picture on a card, not an icon: what it shows is its content, and its label and caption are written under it.",
  "client/hint.tsx:HintIcon": "The ? opens its hint bubble on hover (invariant 287's allowed hover); a title would draw a second box over it.",
  "client/kit.tsx:PrLinkButton": "Hover opens the PR's preview (invariant 461), which names it; the title is set only where there is no preview.",
};

const tagOf = (n: ts.JsxElement | ts.JsxSelfClosingElement) => (ts.isJsxElement(n) ? n.openingElement.tagName : n.tagName).getText();
const attrsOf = (n: ts.JsxElement | ts.JsxSelfClosingElement) => (ts.isJsxElement(n) ? n.openingElement.attributes : n.attributes).properties;

/** Whether this child always draws words. Unknown content ({children}, a call) counts as words. */
function words(n: ts.Node): boolean {
  if (ts.isJsxText(n)) return !!n.text.trim();
  if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) return WORDS.test(tagOf(n)) || (ts.isJsxElement(n) && n.children.some(words));
  if (ts.isJsxFragment(n)) return n.children.some(words);
  if (ts.isJsxExpression(n)) return !!n.expression && expr(n.expression);
  return false;
}
function expr(e: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(e)) return expr(e.expression);
  if (ts.isJsxElement(e) || ts.isJsxSelfClosingElement(e) || ts.isJsxFragment(e)) return words(e);
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return false;
  if (ts.isConditionalExpression(e)) return expr(e.whenTrue) && expr(e.whenFalse);
  if (ts.isArrowFunction(e)) return ts.isBlock(e.body) || expr(e.body);
  if (e.kind === ts.SyntaxKind.NullKeyword || ts.isIdentifier(e) && e.text === "undefined") return false;
  return true;
}
function hasIcon(n: ts.Node): boolean {
  let found = false;
  const visit = (x: ts.Node) => { if (found || ts.isJsxAttributes(x)) return; if ((ts.isJsxElement(x) || ts.isJsxSelfClosingElement(x)) && ICON.test(tagOf(x))) { found = true; return; } ts.forEachChild(x, visit); };
  if (ts.isJsxElement(n)) n.children.forEach(visit);
  return found;
}

function files(d: string): string[] {
  return readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(join(d, e.name)) : /\.tsx$/.test(e.name) ? [join(d, e.name)] : []);
}

/** Every icon-only control in the client, with whether it takes a hover title (`{...hoverTitle(text)}`). */
function scan(): { at: string; titled: boolean; labelled: boolean }[] {
  const out: { at: string; titled: boolean; labelled: boolean }[] = [];
  for (const f of files("client")) {
    const src = readFileSync(f, "utf8");
    const sf = ts.createSourceFile(f, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (n: ts.Node) => {
      if ((ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) && PRESS.has(tagOf(n)) && hasIcon(n) && !(ts.isJsxElement(n) && n.children.some(words))) {
        const attrs = attrsOf(n).map(a => a.getText());
        if (!attrs.some(a => /^accessible=\{false\}$/.test(a))) {
          const name = sf.getLineAndCharacterOfPosition(n.getStart());
          const fn = enclosing(n);
          out.push({
            at: `${f.split("\\").join("/")}:${fn}`,
            titled: attrs.some(a => a.startsWith("{...hoverTitle(")),
            labelled: attrs.some(a => /^(accessibilityLabel|aria-label)=/.test(a)),
          });
          void name;
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return out;
}
/** The function a control sits in, so the allow list survives line moves. */
function enclosing(n: ts.Node): string {
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    if ((ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p)) && p.name) return p.name.getText();
    if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && ts.isVariableDeclaration(p.parent)) return p.parent.name.getText();
  }
  return "(top)";
}

test("an icon-only control says what it is on hover: every one takes hoverTitle", () => {
  const missing = scan().filter(c => !c.titled && !ALLOWED[c.at]).map(c => c.at);
  assert.deepEqual([...new Set(missing)], [], "icon-only controls with no hover title: give each one {...hoverTitle(label)} (client/hover-title.ts)");
});

test("an icon-only control has an accessibility label", () => {
  assert.deepEqual(scan().filter(c => !c.labelled).map(c => c.at), []);
});

test("the allow list names only controls that are still there", () => {
  const at = new Set(scan().map(c => c.at));
  assert.deepEqual(Object.keys(ALLOWED).filter(k => !at.has(k)), []);
});

test("IconButton and SmallButton's icon-only form carry the hover title", () => {
  const kit = readFileSync("client/kit.tsx", "utf8");
  assert.doesNotMatch(kit, /tooltip = false/, "IconButton's title is never opt-in");
  assert.match(kit, /function IconButton[\s\S]*?\{\.\.\.hoverTitle\(label\)\}/);
  assert.match(readFileSync("client/pr-detail.tsx", "utf8"), /function SmallButton[\s\S]*?\{\.\.\.hoverTitle\(iconOnly \? title : null\)\}/);
});

// 2026-12-21, the developer on 2.10.0-beta.3: hovering the Assistant's source icons "shows nothing". A native `title`
// never draws in Paseo's desktop window, so the hover words go through hoverTitle, which draws Follow-up's own label;
// no client code sets a DOM title itself (the PR status glyphs, the stack rail and the stats page's cells did).
test("no client code sets a native title: hover words go through hoverTitle", () => {
  const raw = /setAttribute\??\.?\(\s*["'`]title["'`]/;
  const offenders = files("client").filter(f => raw.test(readFileSync(f, "utf8").replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "")));
  const ts = readdirSync("client").filter(f => /\.ts$/.test(f)).map(f => join("client", f)).filter(f => raw.test(readFileSync(f, "utf8")));
  assert.deepEqual([...offenders, ...ts], []);
});
