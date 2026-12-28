// The host draws an icon by its name and, for a name it doesn't have, draws nothing and says nothing: "Github" left an empty
// place in three buttons. Every name written in client/ and shared/ is one every supported host has (fixtures/host-icons.txt).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import ts from "typescript-5";
const root = new URL("../", import.meta.url), read = (f: string) => readFileSync(new URL(f, root), "utf8");
const HOST = new Set(read("tests/fixtures/host-icons.txt").split("\n").filter(l => l && !l.startsWith("#")));

type Found = { at: string; name: string };
/** The names the icons of these files can take: what an `icon` prop or property and `<Icon name>` say, a choice's two sides, a table's entries and a function's answers, wherever they are written. */
function iconNames(texts: Record<string, string>): Found[] {
  const own = new Map<ts.SourceFile, Map<string, ts.Node[]>>(), everywhere = new Map<string, ts.Node[]>();
  const each = (n: ts.Node, f: (n: ts.Node) => void) => { f(n); n.forEachChild(c => each(c, f)); };
  const add = (m: Map<string, ts.Node[]>, k: string, n: ts.Node) => m.set(k, [...m.get(k) ?? [], n]);
  for (const [file, text] of Object.entries(texts)) {
    const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS), mine = new Map<string, ts.Node[]>(); own.set(src, mine);
    each(src, n => {
      const is = ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer ? n.initializer : ts.isFunctionDeclaration(n) && n.name ? n : null;
      if (is) { const name = (n as ts.VariableDeclaration).name.getText(); add(mine, name, is); const top = ts.isFunctionDeclaration(n) ? n : n.parent.parent; if (ts.canHaveModifiers(top) && ts.getModifiers(top)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) add(everywhere, name, is); }
    });
  }
  const found = new Map<ts.Node, Found>(), seen = new Set<string>();
  const say = (n: ts.StringLiteralLike) => { const src = n.getSourceFile(); if (/^[A-Z]/.test(n.text)) found.set(n, { name: n.text, at: `${src.fileName}:${src.getLineAndCharacterOfPosition(n.getStart()).line + 1} "${n.text}"` }); };
  /** `path`: what is read from it next (`T[k].icon`, `T[k][0]`); a part that isn't written out, `[k]`, is any of it. */
  const values = (n: ts.Node | undefined, path: string[] = []): void => {
    const id = n && `${n.getSourceFile().fileName}:${n.pos}:${n.end}:${n.kind}:${path}`; if (!n || path.length > 4 || seen.has(id!)) return; seen.add(id!);
    const [key, ...rest] = path, in_ = (x: ts.Node | undefined) => values(x, path);
    if (ts.isStringLiteralLike(n)) { if (!path.length) say(n); }
    else if (ts.isConditionalExpression(n)) { in_(n.whenTrue); in_(n.whenFalse); }
    else if (ts.isBinaryExpression(n)) { if (/^(\?\?|\|\||&&)$/.test(n.operatorToken.getText())) { in_(n.left); in_(n.right); } }
    else if (ts.isArrayLiteralExpression(n)) { const at = /^\d+$/.test(key ?? "") && !n.elements.every(e => ts.isArrayLiteralExpression(e)) ? n.elements[+key!] : null; if (at) values(at, rest); else n.elements.forEach(in_); }
    else if (ts.isObjectLiteralExpression(n)) { const props = n.properties.filter(ts.isPropertyAssignment), at = props.find(p => p.name.getText() === key); if (at) values(at.initializer, rest); else props.forEach(p => in_(p.initializer)); }
    else if (ts.isIdentifier(n)) (own.get(n.getSourceFile())!.get(n.text) ?? everywhere.get(n.text))?.forEach(in_);
    else if (ts.isCallExpression(n)) in_(ts.isPropertyAccessExpression(n.expression) ? n.expression.expression : n.expression);
    else if (ts.isArrowFunction(n) && !ts.isBlock(n.body)) in_(n.body);
    else if (ts.isFunctionLike(n)) each((n as ts.FunctionDeclaration).body!, r => { if (ts.isReturnStatement(r)) in_(r.expression); });
    else if (ts.isPropertyAccessExpression(n)) values(n.expression, [n.name.text, ...path]);
    else if (ts.isElementAccessExpression(n)) values(n.expression, ts.isNumericLiteral(n.argumentExpression) ? [n.argumentExpression.text, ...path] : path);
    else if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n) || ts.isNonNullExpression(n) || ts.isJsxExpression(n)) in_(n.expression);
  };
  for (const src of own.keys()) each(src, n => {
    if (ts.isJsxAttribute(n)) { const prop = n.name.getText(); if (prop === "icon" || prop === "name" && (n.parent.parent as ts.JsxOpeningLikeElement).tagName.getText() === "Icon") values(n.initializer); }
    else if (ts.isPropertyAssignment(n) && n.name.getText() === "icon") values(n.initializer);
  });
  return [...found.values()];
}
const files = ["client", "shared"].flatMap(d => readdirSync(new URL(d, root), { recursive: true, encoding: "utf8" }).filter(f => /\.tsx?$/.test(f) && !f.startsWith("text/")).map(f => `${d}/${f}`));

test("every icon name in client/ and shared/ is one every supported host draws", () => {
  const all = iconNames(Object.fromEntries(files.map(f => [f, read(f)])));
  assert.ok(all.length > 200, `the names are found: ${all.length}`);
  assert.deepEqual(all.filter(x => !HOST.has(x.name)).map(x => x.at).sort(), [], "the host draws nothing for these; a brand's mark is in client/brand-icons.ts");
});
test("a name the host lacks is found in a prop, a property, a choice, a table and a function's answer, also from another file", () => {
  const no = (code: string, other = "") => iconNames({ "x.tsx": code, "y.ts": other }).map(x => x.name).filter(n => !HOST.has(n));
  assert.deepEqual(no(`<Button icon="Github" title="Open" />`), ["Github"]);
  assert.deepEqual(no(`<Icon name={kind === "Done" ? "Gitlab" : "Check"} />`), ["Gitlab"]);
  assert.deepEqual(no(`const T = { a: ["Github", "red"], b: ["Check", "red"] } as const; <Icon name={T[k][0]} />`), ["Github"]);
  assert.deepEqual(no(`export const f = () => ({ name: "GitHub", icon: "Github" });`), ["Github"]);
  assert.deepEqual(no(`<Icon name={glyph(x)} />`, `export function glyph(x: X) { if (x.kind === "Done") return "Check"; return "Gitlab"; }`), ["Gitlab"]);
  assert.deepEqual(no(`const T = { a: { label: "Not an icon", icon: "Github" } }; <Icon name={T[k].icon} />`), ["Github"], "its label isn't one");
  assert.deepEqual(no(`<Field name="Nobody" />`), []);
});
