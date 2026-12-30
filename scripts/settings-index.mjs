import { createRequire } from "node:module";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { writeFileAtomicSync } from "./atomic-write.mjs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { featureById } from "../shared/features.mjs";

/**
 * Builds Settings search's index from the settings screens themselves (invariant 268,
 * `every-setting-is-findable`): no hand-kept list. It reads the client's JSX with TypeScript 5's parser, starts at
 * each category's branch in `FollowSettings` (client/settings.tsx) and walks every component that branch renders,
 * across files. Each `SettingsSection` and `Disclosure` becomes a section entry, and each switch, select, action,
 * input and row inside one a setting entry, with its label, hint, a select's option labels, the section it sits in
 * and the folds that must open to show it.
 *
 * Labels are read when they are static: a string, a template of constants, a constant (also a property of a constant
 * object or an `as const` table) or a `t("key")`/`tr("key")` lookup into `EN` (shared/i18n.ts). A row whose label is data (a
 * project's name, a team key) is a value, not a setting: it is skipped, and so are load errors and Retry rows.
 * Anything else the walk can't read lands in `unread`, and tests/settings-search.test.ts fails until it is read or
 * listed in UNREAD_OK with the reason.
 *
 * `node scripts/settings-index.mjs` writes shared/settings-index.mjs (scripts/build.mjs runs it with the other
 * generated files; tests/settings-search.test.ts keeps it equal to a fresh build).
 */

const require = createRequire(import.meta.url);
const EMPTY = new Map();
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const OUT = "shared/settings-index.mjs";
/**
 * Every hint's English by setting id, for the agent's copy only (find_action, through the stdio bridge). The client never
 * imports it: its index (OUT) names where each hint lives (`hintRef`) and reads the one copy the screen shows
 * (invariant 1130, `settings-help-text-ships-once`).
 */
export const HINTS_OUT = "shared/settings-hints.mjs";

/** Host and kit components that are settings rows: the attribute that names them, and their kind. */
const ROWS = {
  SettingsSwitch: "switch", SettingsSelect: "select", SettingsAction: "action", SettingsInput: "input", SettingsRow: "row",
  // client/kit.tsx's compact switch, where a settings screen uses it with a static label.
  Switch: "switch",
  // client/settings-rows.tsx: one option of a row. `unlisted`: one thing's own, not a setting.
  SubRow: "row", SwitchRow: "switch",
};
/** Blocks with a heading; Disclosure and OpenRow are folds, opened by their `id`. */
const SECTIONS = new Set(["SettingsSection", "Disclosure", "OpenRow"]);
/** Rows that are states, not settings: a load error and its Retry or Reset, the loading line. */
const STATE_ROW = /^(Couldn't|Could not|Try loading|Replace invalid|Use the default|Loading|Type a team key)\b/;
/**
 * Labels the walk can't read and that are fine unread: a data row (`row.repo`, `project.name`) or a label that
 * depends on state, whose rows a static setting already covers. Keyed by `file:expression`.
 */
export const UNREAD_OK = {
  "client/shipping.tsx:row.repo": "a repository's own PR workflow; the section above it is the setting",
  // Each workflow is a fold named by the developer under the "Ways to ship" heading: its rows are indexed in a section of
  // that name (a pick can't open a fold whose id is data, so it lands on the heading).
  "client/shipping.tsx:w.name": { section: "Ways to ship", hintKey: "settings.hints.workflows" },
  "client/pr-stats-settings.tsx:row.repo": "a repository's PR statistics switch; PR statistics is the setting",
  "client/agents-page.tsx:row.project.name": "a project's switch; Follow every workspace is the setting",
  'client/agents-page.tsx:tr("settings.questions.stillNeededHidden", { date })': "only while the Still needed? row is hidden; Ask about tasks nobody touched for is the setting",
  "client/reviewers.tsx:repo": "a repository's reviewer list; Repositories is the setting",
  'client/new-settings.tsx:tr("settings.routing.issues", { team: rule.team })': "a team's rule; the rules section is the setting",
  'client/new-settings.tsx:tr("settings.routing.issues", { team: l.team })': "a learned team, among the rules",
  "client/new-settings.tsx:row.name": "one action; What it offers is the setting",
  "client/new-settings.tsx:name": "a project's base branch; the bases section is the setting",
  "client/compass-settings.tsx:source.label": "a picked source's own row; Another source is the setting",
  "client/morning-brief-settings.tsx:undefined": "a source's own row, named by its product; its options are rows of their own",
  "client/works-well.tsx:undefined": "a recommended plugin's row; Works well with is the section",
  // Only shown once another plugin's run file was seen; Progress is the one Follow-up reads (docs/outside-runs.md).
  "client/agents-page.tsx:copy.label": { label: "Show Progress runs", hintKey: "settings.hints.progressRuns" },
};

/**
 * Rows a screen draws from a table, one per key (the Helper agents' roles): the table is read from its source, so a
 * new role is findable the moment it is added. `drawnBy` is the component that draws it; the build fails when it
 * no longer reaches that component, so a moved table can't go stale quietly.
 */
export const TABLES = [
  { file: "shared/agent-settings.ts", table: "ROLE_INFO", label: "title", hint: "does", drawnBy: "AgentSettings", section: "Follow-up's own agents", options: ["Provider", "Model", "Effort"] },
];

export function buildSettingsIndex(root = ROOT) {
  const ts = require("typescript-5");
  const files = new Map();
  const load = path => {
    if (files.has(path)) return files.get(path);
    const text = readFileSync(path, "utf8");
    const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const decls = new Map(); const imports = new Map();
    for (const st of sf.statements) {
      if (ts.isImportDeclaration(st) && st.importClause?.namedBindings && ts.isNamedImports(st.importClause.namedBindings)) {
        const spec = st.moduleSpecifier.text;
        if (!spec.startsWith(".")) continue;
        for (const el of st.importClause.namedBindings.elements) imports.set(el.name.text, { spec, name: (el.propertyName ?? el.name).text });
      } else if (ts.isFunctionDeclaration(st) && st.name) decls.set(st.name.text, st);
      else if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.initializer) decls.set(d.name.text, d.initializer);
    }
    const file = { path, sf, decls, imports };
    files.set(path, file);
    return file;
  };
  const resolveSpec = (from, spec) => {
    const base = resolve(dirname(from), spec);
    for (const p of [base, `${base}.tsx`, `${base}.ts`, base.replace(/\.mjs$/, ".mjs")]) if (existsSync(p) && !p.endsWith("/")) { try { readFileSync(p); return p; } catch { /* a directory */ } }
    return null;
  };
  /** The declaration a name refers to in a file: its own, or an import followed to its file. */
  const lookup = (file, name, depth = 0) => {
    if (depth > 6) return null;
    if (file.decls.has(name)) return { file, node: file.decls.get(name) };
    const imp = file.imports.get(name);
    if (!imp) return null;
    const path = resolveSpec(file.path, imp.spec);
    return path ? lookup(load(path), imp.name, depth + 1) : null;
  };
  const strip = node => {
    while (node && (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression?.(node) || ts.isTypeAssertionExpression?.(node))) node = node.expression;
    return node;
  };
  /** UI text (shared/text/<area>.ts, each key `[English, note]`): t/tr lookups and exported English helpers. */
  let areas;
  const enText = key => {
    if (areas === undefined) {
      areas = [];
      const dir = resolve(root, "shared/text");
      for (const name of existsSync(dir) ? readdirSync(dir) : []) {
        if (!name.endsWith(".ts") || name === "define.ts") continue;
        const file = load(resolve(dir, name));
        const visit = n => {
          // texts(() => ({ ... })): the table built on first use (text-tables-load-on-first-use); a plain literal reads too.
          const table = arg => { const a = strip(arg); return ts.isArrowFunction(a) && !ts.isBlock(a.body) ? strip(a.body) : a; };
          if (ts.isExportAssignment(n) && ts.isCallExpression(strip(n.expression)) && strip(n.expression).arguments[0]) areas.push(table(strip(n.expression).arguments[0]));
          else ts.forEachChild(n, visit);
        };
        visit(file.sf);
      }
    }
    for (const area of areas) {
      let node = area;
      for (const part of key.split(".")) {
        if (!node || !ts.isObjectLiteralExpression(node)) { node = null; break; }
        const prop = node.properties.find(p => ts.isPropertyAssignment(p) && (p.name.text ?? p.name.getText()) === part);
        node = prop ? strip(prop.initializer) : null;
      }
      if (node && ts.isArrayLiteralExpression(node) && node.elements[0] && ts.isStringLiteralLike(node.elements[0])) return node.elements[0].text;
    }
    return null;
  };
  /**
   * A static string, or the strings a ternary can show; null when the value is data. `env` holds the names the
   * component in hand binds: its props (to the expressions its parent passed) and its local constants.
   */
  const strings = (file, expr, env = EMPTY, depth = 0) => {
    expr = strip(expr);
    if (!expr || depth > 10) return null;
    if (ts.isStringLiteralLike(expr)) return [expr.text];
    if (ts.isTemplateExpression(expr)) {
      let out = [expr.head.text];
      for (const span of expr.templateSpans) {
        const v = strings(file, span.expression, env, depth + 1);
        if (!v || v.length !== 1) return null;
        out = out.map(s => s + v[0] + span.literal.text);
      }
      return out;
    }
    if (ts.isConditionalExpression(expr) || (ts.isBinaryExpression(expr) && (expr.operatorToken.kind === ts.SyntaxKind.BarBarToken || expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken))) {
      const [x, y] = ts.isConditionalExpression(expr) ? [expr.whenTrue, expr.whenFalse] : [expr.left, expr.right];
      const a = strings(file, x, env, depth + 1), b = strings(file, y, env, depth + 1);
      return a && b ? [...a, ...b] : a ?? b;
    }
    if (ts.isIdentifier(expr)) {
      const bound = env.get(expr.text);
      if (bound) return strings(bound.file, bound.node, bound.env ?? EMPTY, depth + 1);
      const hit = lookup(file, expr.text);
      return hit && !isFunction(hit.node) ? strings(hit.file, hit.node, EMPTY, depth + 1) : null;
    }
    if (ts.isPropertyAccessExpression(expr)) {
      const objs = objectsOf(file, expr.expression, env, depth + 1);
      if (!objs.length) return null;
      const out = [];
      for (const obj of objs) {
        const prop = propOf(obj, expr.name.text);
        const v = prop ? strings(obj.file, prop, obj.env ?? EMPTY, depth + 1) : null;
        if (!v) return null;
        out.push(...v);
      }
      return [...new Set(out)];
    }
    if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression) && (expr.expression.text === "t" || expr.expression.text === "tr" || expr.expression.text === "english") && expr.arguments[0] && ts.isStringLiteralLike(expr.arguments[0])) {
      const v = enText(expr.arguments[0].text);
      if (v == null) return null;
      // The same static values as a literal template: each placeholder must resolve to exactly one string.
      // Data labels remain unread, rather than becoming searchable text containing raw {{placeholders}}.
      const vars = strip(expr.arguments[1]);
      let unresolved = false;
      const filled = v.replace(/{{([^}]+)}}/g, (_, name) => {
        const prop = vars && ts.isObjectLiteralExpression(vars) ? propOf({ file, node: vars, env }, name) : null;
        const values = prop ? strings(file, prop, env, depth + 1) : null;
        if (!values || values.length !== 1) { unresolved = true; return ""; }
        return values[0];
      });
      return unresolved ? null : [filled];
    }
    return null;
  };
  /** A property's value expression in an object literal (`a: x`, or shorthand `a`, which reads the name `a`). */
  const propOf = (obj, name) => {
    for (const p of obj.node.properties) {
      if (ts.isPropertyAssignment(p) && p.name.getText(obj.file.sf).replace(/^["']|["']$/g, "") === name) return p.initializer;
      if (ts.isShorthandPropertyAssignment(p) && p.name.text === name) return p.name;
    }
    return null;
  };
  /**
   * Where a hint's words live, as the one copy the client already ships (invariant 1130, `settings-help-text-ships-once`):
   * a `t("key")` lookup into the text layer is `{ t: key }` (with its placeholders' static values, a translated one by its own ref), anything else
   * (a literal in a screen, a constant) is `{ loose: "file:line" }`, which the build's test refuses. It follows the
   * same branches `strings` reads, so the ref names the text `strings(...)[0]` is.
   */
  const refOf = (file, expr, env = EMPTY, depth = 0) => {
    expr = strip(expr);
    if (!expr || depth > 10) return null;
    if (ts.isStringLiteralLike(expr) || ts.isTemplateExpression(expr)) return { loose: where(file, expr) };
    if (ts.isConditionalExpression(expr) || (ts.isBinaryExpression(expr) && (expr.operatorToken.kind === ts.SyntaxKind.BarBarToken || expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken))) {
      const [x, y] = ts.isConditionalExpression(expr) ? [expr.whenTrue, expr.whenFalse] : [expr.left, expr.right];
      return strings(file, x, env, depth + 1) ? refOf(file, x, env, depth + 1) : refOf(file, y, env, depth + 1);
    }
    if (ts.isIdentifier(expr)) {
      const bound = env.get(expr.text);
      if (bound) return refOf(bound.file, bound.node, bound.env ?? EMPTY, depth + 1);
      const hit = lookup(file, expr.text);
      return hit && !isFunction(hit.node) ? refOf(hit.file, hit.node, EMPTY, depth + 1) : null;
    }
    if (ts.isPropertyAccessExpression(expr)) {
      const obj = objectsOf(file, expr.expression, env, depth + 1)[0];
      const prop = obj && propOf(obj, expr.name.text);
      return prop ? refOf(obj.file, prop, obj.env ?? EMPTY, depth + 1) : null;
    }
    if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression) && ["t", "tr", "english"].includes(expr.expression.text) && expr.arguments[0] && ts.isStringLiteralLike(expr.arguments[0])) {
      const key = expr.arguments[0].text;
      const v = enText(key);
      if (v == null) return null;
      const vars = strip(expr.arguments[1]);
      const out = {};
      for (const [, name] of v.matchAll(/{{([^}]+)}}/g)) {
        const prop = vars && ts.isObjectLiteralExpression(vars) ? propOf({ file, node: vars, env }, name) : null;
        const values = prop ? strings(file, prop, env, depth + 1) : null;
        if (!values || values.length !== 1) return null;
        // A translated value (a paragraph read with t()) stays a reference, so the index never carries its English;
        // a literal (a number, a name) is the value itself.
        const ref = refOf(file, prop, env, depth + 1);
        out[name] = ref && !("loose" in ref) ? ref : values[0];
      }
      return Object.keys(out).length ? { t: key, vars: out } : { t: key };
    }
    return null;
  };
  /** A hint: its English (for the agent's copy, shared/settings-hints.mjs) and where it lives (the client's index). */
  const hintOf = (file, expr, env) => {
    const text = expr == null ? null : strings(file, expr, env)?.[0] ?? null;
    return text ? { hint: text, hintRef: refOf(file, expr, env) ?? { loose: where(file, expr) } } : { hint: null, hintRef: null };
  };
  /** A hint UNREAD_OK names by its text key. */
  const keyHint = key => {
    if (!key) return { hint: null, hintRef: null };
    const text = enText(key);
    if (text == null) throw new Error(`settings-index: UNREAD_OK names ${key}, which shared/text/ doesn't hold`);
    return { hint: text, hintRef: { t: key } };
  };
  const isFunction = n => ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n);
  /** The object literals a name, property path, ternary or call (its returns) refers to. */
  const objectsOf = (file, expr, env = EMPTY, depth = 0) => {
    expr = strip(expr);
    if (!expr || depth > 10) return [];
    if (ts.isObjectLiteralExpression(expr)) return [{ file, node: expr, env }];
    if (ts.isConditionalExpression(expr)) return [...objectsOf(file, expr.whenTrue, env, depth + 1), ...objectsOf(file, expr.whenFalse, env, depth + 1)];
    if (ts.isIdentifier(expr)) {
      const bound = env.get(expr.text);
      if (bound) return objectsOf(bound.file, bound.node, bound.env ?? EMPTY, depth + 1);
      const hit = lookup(file, expr.text);
      return hit ? objectsOf(hit.file, hit.node, EMPTY, depth + 1) : [];
    }
    if (ts.isPropertyAccessExpression(expr)) {
      return objectsOf(file, expr.expression, env, depth + 1).flatMap(obj => {
        const prop = propOf(obj, expr.name.text);
        return prop ? objectsOf(obj.file, prop, obj.env ?? EMPTY, depth + 1) : [];
      });
    }
    if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression)) {
      const hit = lookup(file, expr.expression.text);
      if (!hit || !isFunction(hit.node)) return [];
      const fn = hit.node;
      const locals = envFor(hit.file, fn, null, null);
      if (fn.body && !ts.isBlock(fn.body)) return objectsOf(hit.file, fn.body, locals, depth + 1);
      const out = [];
      const visit = n => { if (ts.isReturnStatement(n) && n.expression) out.push(...objectsOf(hit.file, n.expression, locals, depth + 1)); else if (!isFunction(n)) ts.forEachChild(n, visit); };
      if (fn.body) ts.forEachChild(fn.body, visit);
      return out;
    }
    return [];
  };
  const attr = (el, name) => {
    const a = el.attributes.properties.find(p => ts.isJsxAttribute(p) && p.name.getText() === name);
    if (!a) return undefined;
    if (!a.initializer) return null;
    return ts.isJsxExpression(a.initializer) ? a.initializer.expression : a.initializer;
  };
  /** A select's option labels, when `options` is a literal array or a `.map` over one returning `{ label }`. */
  const optionLabels = (file, expr, env = EMPTY) => {
    expr = strip(expr);
    if (!expr) return [];
    const fromArray = arr => arr.elements.flatMap(e => { const o = strip(e); if (!ts.isObjectLiteralExpression(o)) return []; const p = o.properties.find(q => ts.isPropertyAssignment(q) && q.name.getText() === "label"); return p ? strings(file, p.initializer, env) ?? [] : []; });
    if (ts.isArrayLiteralExpression(expr)) return fromArray(expr);
    if (ts.isIdentifier(expr)) { const hit = lookup(file, expr.text); const n = hit && strip(hit.node); return n && ts.isArrayLiteralExpression(n) ? fromArray(n) : []; }
    return [];
  };

  let settingsFile = null;
  const entries = []; const unread = []; const seen = new Set(); const reached = new Set(); const placed = new Set();
  const where = (file, node) => `${relative(root, file.path)}:${file.sf.getLineAndCharacterOfPosition(node.getStart(file.sf)).line + 1}`;
  const add = entry => {
    const key = `${entry.category}|${entry.section ?? ""}|${entry.label}|${entry.kind}`;
    if (seen.has(key)) return;
    seen.add(key); entries.push(entry);
  };
  var tagName = el => ts.isIdentifier(el.tagName) ? el.tagName.text : null;
  /**
   * The names a component binds: each destructured prop to what its parent passed (`label="Fix with"`), and each
   * `const` in its body to its value, so `label={copy.title}` after `const copy = waitSwitchCopy(wait)` reads.
   */
  const envFor = (file, fn, el, parent) => {
    const env = new Map();
    const param = fn.parameters?.[0];
    if (param && ts.isObjectBindingPattern(param.name) && el) for (const b of param.name.elements) {
      const name = b.name.getText(file.sf), prop = (b.propertyName ?? b.name).getText(file.sf);
      const value = attr(el, prop);
      if (value) env.set(name, { file: parent.file, node: value, env: parent.env });
    }
    const visit = n => {
      if (ts.isVariableDeclaration(n) && n.initializer) {
        if (ts.isIdentifier(n.name)) env.set(n.name.text, { file, node: n.initializer, env });
        else if (ts.isObjectBindingPattern(n.name)) for (const b of n.name.elements) env.set(b.name.getText(file.sf), { file, node: ts.factory.createPropertyAccessExpression(n.initializer, (b.propertyName ?? b.name).getText(file.sf)), env });
      }
      if (!isFunction(n)) ts.forEachChild(n, visit);
    };
    if (fn.body) ts.forEachChild(fn.body, visit);
    return env;
  };
  const walkComponent = (file, node, ctx, stack, el, parent) => {
    const key = `${file.path}#${node.pos}`;
    if (stack.has(key)) return;
    const next = new Set(stack).add(key);
    const env = envFor(file, node, el, parent);
    // Rows a component draws outside its returned section's JSX (a render callback, a variable) still sit in it.
    const root = returnedSection(file, node);
    const titles = root && strings(file, attr(root, "title"), env);
    walk(file, node.body ?? node, titles ? { ...ctx, env, section: titles[0], parentSection: ctx.section, sectionEl: root } : { ...ctx, env }, next);
  };
  /** The SettingsSection a component returns as its root, if it returns one. */
  const returnedSection = (file, fn) => {
    const roots = [];
    if (fn.body && !ts.isBlock(fn.body)) roots.push(fn.body);
    const visit = n => { if (ts.isReturnStatement(n) && n.expression) roots.push(n.expression); else if (!isFunction(n)) ts.forEachChild(n, visit); };
    if (fn.body && ts.isBlock(fn.body)) ts.forEachChild(fn.body, visit);
    const els = roots.map(r => strip(r)).map(r => ts.isJsxElement(r) ? r.openingElement : ts.isJsxSelfClosingElement(r) ? r : null).filter(Boolean);
    return els.length && els.every(e => tagName(e) === "SettingsSection") ? els[els.length - 1] : null;
  };
  const walk = (file, node, ctx, stack) => {
    // FollowSettings' `only ? <under Paseo's tabs> : <0.15>`: the tabs' layout is the one indexed.
    if (ts.isConditionalExpression(node) && file === settingsFile && strip(node.condition).getText(file.sf) === "only") { walk(file, node.whenTrue, ctx, stack); return; }
    const el = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null;
    if (!el) { ts.forEachChild(node, n => walk(file, n, ctx, stack)); return; }
    const tag = tagName(el);
    const children = ts.isJsxElement(node) ? node.children : [];
    const walkAttrs = c => { for (const p of el.attributes.properties) ts.forEachChild(p, n => walk(file, n, c, stack)); };
    // A row under one whose id is data names the fold it is in.
    const inside = attr(el, "fold") && strings(file, attr(el, "fold"), ctx.env)?.[0];
    if (inside && !ctx.folds.includes(inside)) ctx = { ...ctx, folds: [...ctx.folds, inside] };
    if (tag && SECTIONS.has(tag)) {
      const titles = strings(file, attr(el, "title"), ctx.env);
      const fold = tag !== "SettingsSection" ? strings(file, attr(el, "id"), ctx.env)?.[0] ?? null : null;
      const okTitle = !titles && UNREAD_OK[`${relative(root, file.path)}:${attr(el, "title")?.getText(file.sf)}`];
      if (!titles && okTitle && typeof okTitle === "object" && okTitle.section) {
        add({ kind: "section", category: ctx.category, label: okTitle.section, ...keyHint(okTitle.hintKey), section: ctx.section, folds: ctx.folds, options: [] });
        const inner = { ...ctx, section: okTitle.section };
        walkAttrs(inner); for (const c of children) walk(file, c, inner, stack); return;
      }
      if (!titles && okTitle) { walkAttrs(ctx); for (const c of children) walk(file, c, ctx, stack); return; }
      if (!titles) { unread.push({ at: where(file, el), what: `${tag} title={${attr(el, "title")?.getText(file.sf)}}` }); walkAttrs(ctx); for (const c of children) walk(file, c, ctx, stack); return; }
      const infoAttr = strings(file, attr(el, "info"), ctx.env) ? attr(el, "info") : attr(el, "summary");
      const info = hintOf(file, infoAttr, ctx.env);
      const own = ctx.sectionEl && ctx.sectionEl.pos === el.pos && ctx.sectionEl.getSourceFile() === el.getSourceFile();
      add({ kind: "section", category: ctx.category, label: titles[0], ...(titles.length > 1 ? { also: titles.slice(1) } : {}), ...info, section: own ? ctx.parentSection : ctx.section, folds: ctx.folds, options: [] });
      const inner = { ...ctx, section: titles[0], folds: fold ? [...ctx.folds, fold] : ctx.folds };
      // A switch in the section's header (`trailing`: a feature's own on/off) belongs to that section.
      walkAttrs(inner);
      for (const c of children) walk(file, c, inner, stack);
      return;
    }
    // A fold named after what is in it is no setting of its own: its rows keep the section they are in.
    // One whose id is data can't be opened from a pick, which then lands on that section.
    if (tag === "MoreRow") { const id = strings(file, attr(el, "id"), ctx.env)?.[0], inner = id ? { ...ctx, folds: [...ctx.folds, id] } : ctx; for (const c of children) walk(file, c, inner, stack); return; }
    if (attr(el, "unlisted") !== undefined) { walkAttrs(ctx); for (const c of children) walk(file, c, ctx, stack); return; }
    if (tag && ROWS[tag]) {
      const labelExpr = attr(el, "label");
      const labels = labelExpr === undefined ? null : strings(file, labelExpr, ctx.env);
      if (!labels) {
        const what = `${tag} label={${labelExpr?.getText(file.sf) ?? ""}}`;
        const ok = labelExpr === undefined ? "no label" : UNREAD_OK[`${relative(root, file.path)}:${labelExpr.getText(file.sf)}`];
        if (!ok) unread.push({ at: where(file, el), what });
        else if (typeof ok === "object") add({ kind: ROWS[tag], category: ctx.category, label: ok.label, ...keyHint(ok.hintKey), section: ctx.section, folds: ctx.folds, options: [] });
      } else if (labels[0].trim() && !STATE_ROW.test(labels[0]) && (tag !== "Switch" || ctx.section)) {
        // A row that holds a switch is that switch, so "turn off …" finds it.
        const holds = tag === "SubRow" && children.some(c => ts.isJsxSelfClosingElement(c) && tagName(c) === "Switch");
        add({ kind: holds ? "switch" : ROWS[tag], category: ctx.category, label: labels[0], ...(labels.length > 1 ? { also: labels.slice(1) } : {}), ...hintOf(file, attr(el, "hint"), ctx.env), section: ctx.section, folds: ctx.folds, options: tag === "SettingsSelect" ? optionLabels(file, attr(el, "options"), ctx.env) : [] });
      }
      walkAttrs(ctx);
      for (const c of children) walk(file, c, ctx, stack);
      return;
    }
    // A big feature's one switch (client/features.tsx, invariant 242): its words come from the registry, by its id.
    if (tag === "FeatureSwitch") {
      const id = strings(file, attr(el, "id"), ctx.env)?.[0];
      const f = id && featureById(id);
      if (!f) { unread.push({ at: where(file, el), what: `FeatureSwitch id={${attr(el, "id")?.getText(file.sf) ?? ""}}` }); return; }
      add({ kind: "switch", category: ctx.category, label: strings(file, attr(el, "label"), ctx.env)?.[0] ?? f.label, hint: f.does, hintRef: { feature: f.id }, section: ctx.section, folds: ctx.folds, options: [] });
      return;
    }
    // A component of the plugin's own: walk what it renders, in this place.
    if (tag && /^[A-Z]/.test(tag)) {
      const hit = lookup(file, tag);
      // A service's row sits under Connected or under Add, whichever is so (`place`): one entry, under neither heading.
      if (attr(el, "place") && hit) {
        const key = `${ctx.category}|${tag}`;
        if (placed.has(key)) return;
        placed.add(key); ctx = { ...ctx, section: null, parentSection: null };
      }
      for (const t of TABLES) if (t.drawnBy === tag && hit) {
        const obj = objectsOf(load(resolve(root, t.file)), ts.factory.createIdentifier(t.table))[0];
        if (!obj) throw new Error(`settings-index: no table ${t.table} in ${t.file}`);
        reached.add(t.table);
        for (const p of obj.node.properties) {
          const rowObj = ts.isPropertyAssignment(p) ? objectsOf(obj.file, p.initializer)[0] : null;
          const label = rowObj && strings(rowObj.file, propOf(rowObj, t.label))?.[0];
          if (!label) throw new Error(`settings-index: ${t.table} has a row without a readable ${t.label}`);
          const hint = strings(rowObj.file, propOf(rowObj, t.hint))?.[0] ?? null;
          add({ kind: "row", category: ctx.category, label, hint, hintRef: hint ? { table: t.table, row: p.name.getText(obj.file.sf).replace(/^["']|["']$/g, ""), field: t.hint } : null, section: t.section, folds: ctx.folds, options: t.options });
        }
      }
      if (hit && /\/client\//.test(hit.file.path) && isFunction(hit.node)) walkComponent(hit.file, hit.node, ctx, stack, el, { file, env: ctx.env });
    }
    walkAttrs(ctx);
    for (const c of children) walk(file, c, ctx, stack);
  };

  // The roots: FollowSettings' `content`, one branch per category (`category === "x" ? <X/> : …`, the last one else).
  const settings = load(resolve(root, "client/settings.tsx"));
  settingsFile = settings;
  const follow = settings.decls.get("FollowSettings");
  let content = null;
  const findContent = n => { if (ts.isVariableDeclaration(n) && n.name.getText() === "content") content = n.initializer; else ts.forEachChild(n, findContent); };
  findContent(follow);
  if (!content) throw new Error("settings-index: FollowSettings has no `content`");
  const categories = [];
  const nav = load(resolve(root, "shared/settings-nav.ts"));
  const table = strip(nav.decls.get("SETTINGS_CATEGORIES"));
  const ids = table.elements.map(e => strings(nav, e.properties.find(p => p.name.getText() === "id").initializer)[0]);
  const titles = table.elements.map(e => strings(nav, e.properties.find(p => p.name.getText() === "title").initializer)[0]);
  let branch = strip(content); const done = new Set();
  while (branch && ts.isConditionalExpression(branch)) {
    const cond = strip(branch.condition);
    const id = ts.isBinaryExpression(cond) && ts.isStringLiteralLike(strip(cond.right)) ? strip(cond.right).text : null;
    if (!id) throw new Error(`settings-index: can't read the branch ${cond.getText(settings.sf)}`);
    categories.push([id, branch.whenTrue]); done.add(id);
    branch = strip(branch.whenFalse);
  }
  const rest = ids.filter(id => !done.has(id));
  if (rest.length !== 1) throw new Error(`settings-index: the last branch should be one category, found ${rest.join(", ")}`);
  categories.push([rest[0], branch]);
  const rootEnv = envFor(settings, follow, null, null);
  for (const [category, node] of categories) {
    // Under Paseo's tabs some branches pick between two layouts (`only ? … : …`): both are walked, entries dedupe.
    walk(settings, node, { category, section: null, folds: [], env: rootEnv }, new Set());
  }
  for (const t of TABLES) if (!reached.has(t.table)) throw new Error(`settings-index: ${t.drawnBy} no longer draws ${t.table}`);
  // Category order, then the order the screen draws them.
  const order = new Map(ids.map((id, i) => [id, i]));
  entries.sort((a, b) => order.get(a.category) - order.get(b.category));
  const counts = new Map();
  for (const e of entries) {
    const base = `${e.category}.${slug(e.section ?? "")}${e.section ? "." : ""}${slug(e.label)}`;
    const n = (counts.get(base) ?? 0) + 1; counts.set(base, n);
    e.id = n > 1 ? `${base}-${n}` : base;
  }
  const loose = entries.filter(e => e.hintRef?.loose).map(e => ({ id: e.id, at: e.hintRef.loose, hint: e.hint }));
  return {
    entries: entries.map(({ id, kind, category, section, label, also, hint, hintRef, options, folds }) => ({ id, kind, category, section, label, ...(also ? { also } : {}), hint: hint ?? null, hintRef: hint ? hintRef : null, options, folds })),
    unread, loose, categories: ids.map((id, i) => ({ id, title: titles[i] })),
  };
}
const slug = s => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");

export function renderSettingsIndex({ entries, categories }) {
  return `// Generated by scripts/settings-index.mjs from the settings screens (client/settings.tsx and what it renders).
// Edit the screens, then run node scripts/settings-index.mjs (scripts/build.mjs runs it too). Invariant 268.
// A hint is where its words live (\`hintRef\`), never the words: the client ships them once (invariant 1130).
/** The categories in order, with the titles their tabs show. */
export const SETTINGS_INDEX_CATEGORIES = ${JSON.stringify(categories)};
/** Every setting and section, in category order. */
export const SETTINGS_INDEX = [
${entries.map(({ hint, ...e }) => `  ${JSON.stringify(e)},`).join("\n")}
];
`;
}

export function renderSettingsHints({ entries }) {
  return `// Generated by scripts/settings-index.mjs with shared/settings-index.mjs: each hint's English, for agents only.
// The client never imports this file (invariant 1130, settings-help-text-ships-once).
/** Each setting's hint in English, by its index id. */
export const SETTINGS_HINTS = {
${entries.filter(e => e.hint).map(e => `  ${JSON.stringify(e.id)}: ${JSON.stringify(e.hint)},`).join("\n")}
};
`;
}

// Resolved on both sides: import.meta.url is the real path, argv[1] the path as typed (a symlinked folder differs).
if ((() => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } })()) {
  const built = buildSettingsIndex();
  const { entries, unread } = built;
  writeFileAtomicSync(resolve(ROOT, OUT), renderSettingsIndex(built));
  writeFileAtomicSync(resolve(ROOT, HINTS_OUT), renderSettingsHints(built));
  console.log(`${OUT}: ${entries.length} entries`);
  if (built.loose.length) { console.log(`hints outside shared/text/ (${built.loose.length}):`); for (const l of built.loose) console.log(`  ${l.at}  ${l.id}`); }
  if (unread.length) { console.log(`unread (${unread.length}):`); for (const u of unread) console.log(`  ${u.at}  ${u.what}`); }
}
