// The client entry the npm package ships (`hermes-sees-what-v8-sees`, AGENTS.md invariant 299).
//
// Paseo compiles a plugin's client from source (esbuild, es2020) and the phone app evaluates that bundle with Hermes
// from source, without Metro, whose Babel step lowers block scoping for app code. Hermes compiles plugin source without
// block scoping, so `let` and `const` behave as `var`: a closure made in a loop sees the loop variable's last value (on
// an index loop, one past the end: undefined), on phones only. Paseo's own compiler patches that for esbuild's interop
// getters (makeHermesInteropEager); nothing patches the plugin's code.
//
// So the package ships `index.client.ts`, which Paseo prefers over `index.client.tsx` (CLIENT_ENTRY_FILENAMES): the
// client bundled once here with the same externals Paseo gives it, then lowered by Babel's block-scoping transform, so
// every loop binding a closure keeps is its own and no `let` or `const` is left for Hermes to read as `var`. Written
// by `prepack` and removed by `postpack`, so a working tree never holds a stale copy that would shadow the source
// (a directory install, as the harness does, compiles index.client.tsx as before).
import { readFileSync, writeFileSync, rmSync, realpathSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * What Paseo's client compile leaves external (its runtime injects them), exactly: a module missing here would be
 * bundled twice (a second React), one extra would be imported from a host that never supplies it. Mirrors Paseo's
 * `compileTarget` in packages/server/src/server/plugins/compiler.ts (dist: compiler-build.js), whose client list is
 * `PLUGIN_SDK_SPECIFIERS` (plugin-sdk-specifiers.ts) plus five names. tests/hermes-sees-what-v8-sees.test.ts reads that
 * list from the installed Paseo and fails when the two differ in more than NEWER_PASEO_EXTERNALS.
 */
export const CLIENT_EXTERNALS = [
  "@getpaseo/plugin", "@getpaseo/plugin/server", "@getpaseo/plugin/server/provider", "@getpaseo/plugin/server/usage",
  "@getpaseo/plugin/server/acp", "@getpaseo/plugin/client", "@getpaseo/plugin/client/ui", "@getpaseo/plugin/client/react-native",
  "@tanstack/react-query", "react", "react/jsx-runtime", "react-native", "zod",
];
/**
 * Names only a newer Paseo's client list has (since the version named), so an older supported one can't supply them.
 * Our client may not import them: such an import stays in the built entry (esbuild keeps all of @getpaseo/plugin out), and
 * tests/hermes-sees-what-v8-sees.test.ts fails on it. Once every supported Paseo has a name, it moves to CLIENT_EXTERNALS.
 */
export const NEWER_PASEO_EXTERNALS = [
  "@getpaseo/plugin/server/authentication", // 0.23.0
];
export const SHIPPED_ENTRY = "index.client.ts";
const root = fileURLToPath(new URL("..", import.meta.url));

/**
 * Paseo's compile turns each `import { a as X } from "react"` into `import_react12 = require("react")` and every use of
 * X into `(0, import_react12.a)`, and doesn't minify those names: ~300 KB of the bundle once our own names are short.
 * So each external is read once, into one short namespace (`import * as _e from "react"`, a name no other binding has), and every
 * named or default import becomes a short local (`var X = _e.a`). Externals are the host's finished modules (no cycle with ours), so
 * reading them at start is what the live binding would read.
 */
function readExternalsOnce({ types: t }) {
  return {
    visitor: {
      Program(path) {
        const spaces = new Map(); const locals = []; const keep = [];
        for (const stmt of path.get("body")) {
          if (!stmt.isImportDeclaration() || !CLIENT_EXTERNALS.includes(stmt.node.source.value)) { keep.push(stmt.node); continue; }
          const from = stmt.node.source.value;
          for (const s of stmt.node.specifiers) {
            if (t.isImportNamespaceSpecifier(s)) { locals.push(t.variableDeclarator(s.local, spaceOf(from))); continue; }
            const name = t.isImportDefaultSpecifier(s) ? "default" : t.isIdentifier(s.imported) ? s.imported.name : s.imported.value;
            locals.push(t.variableDeclarator(s.local, t.memberExpression(spaceOf(from), t.identifier(name))));
          }
          if (!stmt.node.specifiers.length) spaceOf(from);
        }
        function spaceOf(from) { if (!spaces.has(from)) spaces.set(from, path.scope.generateUidIdentifier("e")); return t.cloneNode(spaces.get(from)); }
        const imports = [...spaces].map(([from, id]) => t.importDeclaration([t.importNamespaceSpecifier(id)], t.stringLiteral(from)));
        path.node.body = [...imports, ...(locals.length ? [t.variableDeclaration("var", locals)] : []), ...keep];
      },
    },
  };
}

/**
 * Short names stay short in Paseo's compile (`short-names-stay-short`, invariant 1568). Its esbuild keeps our names, but gives a local another one when the
 * same name also stands at the bundle's top level: one top-level `e` turned nearly every `e` into `e212`. esbuild's own
 * minifier never makes such a pair; two came after it: a `let` in a block at a module's top level, which block-scoping
 * hoists there as a `var`, and a function expression's own name (`forwardRef(function Text() {})`), which esbuild counts
 * as top-level too. So a top-level name that a scope inside also has gets one of its own, and a function
 * expression's name nothing reads or writes goes (one only a direct `eval` reads goes too: the client has none). Runs
 * after block-scoping, on the scopes it left.
 */
export function keepShortNames() {
  return {
    visitor: {
      Program: { exit(path) {
        path.scope.crawl();
        const inner = new Set();
        path.traverse({
          FunctionExpression(fn) { const { id } = fn.node, own = id && fn.scope.getOwnBinding(id.name); if (own && !own.referenced && !own.constantViolations.length) { fn.node.id = null; fn.scope.removeOwnBinding(id.name); } },
          Scope(at) { for (const name of Object.keys(at.scope.bindings)) inner.add(name); },
        });
        for (const name of Object.keys(path.scope.bindings)) if (inner.has(name)) path.scope.rename(name);
      } },
    },
  };
}

/** An area's text file (`shared/text/<area>.ts`), whose leaves are `[English, note]`; define.ts is the helper, not an area. */
export const TEXT_AREA_FILE = /[\\/]shared[\\/]text[\\/][^\\/]+\.ts$/;

/**
 * Translator notes never ship (`translator-notes-never-ship`, invariant 1027). Each UI string is `[English, note]`
 * (shared/text/define.ts) and the note is for translators only: `npm run i18n:export` reads it from source through tsx,
 * and nothing in the client reads `textNotes()`. So the client bundle loads each area file with every leaf cut to
 * its English, a plain string (`textOf` takes it as it is): 1,303 notes, ~145 KB of source, 2026-12-17.
 * The build walks each file's `texts(() => ({ ... }))` table: every value must be a nested table or a leaf written in
 * place whose parts are plain strings (a literal, or a template with no `${}`). Anything else (a leaf held in a
 * variable, a spread, a computed key, a file with no table) fails the build, so a note can't slip through in another shape.
 *
 * With `ids` (textKeyIds), the table is also flattened to `{ <short id>: English }` (invariant 1092,
 * `text-keys-ship-short`): shortenTextKeys gives every call site the same ids.
 */
export function stripTranslatorNotes(babel, ids) {
  return {
    name: "strip-translator-notes",
    setup(build) {
      build.onLoad({ filter: TEXT_AREA_FILE }, async args => {
        if (/[\\/]define\.ts$/.test(args.path)) return undefined;
        return { contents: (await loadTextArea(babel, args.path, ids)).code, loader: "js" };
      });
    },
  };
}

/** Marks a flattened table until shortenTextKeys, which knows the keys the client asks for, takes the others out. */
const TABLE_MARK = "$texts";

/** One area file read through the table walk: its code with notes cut (and, with `ids`, the table flattened), and its full keys in order. */
async function loadTextArea(babel, file, ids) {
  const { transform } = await import("esbuild");
  const js = (await transform(readFileSync(file, "utf8"), { loader: "ts", format: "esm", target: "es2020", sourcefile: file })).code;
  const keys = [];
  const out = await babel.transformAsync(js, {
    babelrc: false, configFile: false, sourceType: "module", compact: false, comments: false, filename: file,
    plugins: [({ types: t }) => {
      const plain = node => t.isStringLiteral(node) || (t.isTemplateLiteral(node) && node.expressions.length === 0);
      const fail = (path, what) => { throw path.buildCodeFrameError(`scripts/build-client.mjs: ${what}`); };
      // Walk the table itself, so every value is a nested table or a leaf written in place: a leaf held in a
      // variable, a spread or a computed key fails the build rather than ship a note the walk can't see.
      const table = (path, prefix) => {
        if (!path.isObjectExpression()) fail(path, "a text table is an object literal of tables and [English, note] leaves");
        for (const prop of path.get("properties")) {
          if (!prop.isObjectProperty() || prop.node.computed) fail(prop, "a text table holds only plain `key: value` entries");
          const name = t.isIdentifier(prop.node.key) ? prop.node.key.name : String(prop.node.key.value);
          const value = prop.get("value");
          if (value.isObjectExpression()) { table(value, `${prefix}${name}.`); continue; }
          if (!value.isArrayExpression()) fail(value, "a text leaf is [English, note] written in place, not a name or an expression");
          const [text, note] = value.node.elements;
          if (value.node.elements.length !== 2 || !plain(text) || !plain(note))
            fail(value, "a text leaf is [English, note], two plain string literals");
          value.replaceWith(text);
          keys.push({ key: `${prefix}${name}`, text });
        }
      };
      let seen = false;
      return { visitor: {
        Program: { exit(path) { if (!seen) fail(path, "an area file exports default texts(() => ({ ... }))"); } },
        CallExpression(path) {
          if (!path.get("callee").isIdentifier({ name: "texts" })) return;
          const fn = path.get("arguments.0");
          if (!fn?.isArrowFunctionExpression() || !fn.get("body").isObjectExpression()) fail(path, "an area file exports default texts(() => ({ ... }))");
          table(fn.get("body"), ""); seen = true;
          if (ids) fn.get("body").replaceWith(t.objectExpression([t.objectProperty(t.identifier(TABLE_MARK), t.numericLiteral(0)), ...keys.map(({ key, text }) => {
            const id = ids.get(key);
            if (!id) fail(fn, `no short id for the text key ${key}`);
            return t.objectProperty(t.isValidIdentifier(id) ? t.identifier(id) : t.stringLiteral(id), text);
          })]));
        },
      } };
    }],
  });
  if (!out?.code) throw new Error(`scripts/build-client.mjs: Babel produced no output for ${file}`);
  return { code: out.code, keys: keys.map(k => k.key) };
}

/** Calls that only make a value: `defineRpc` checks a name and copies it, `lazySchema` builds nothing until it is read. */
const DEFINITIONS = /(?<![\w$.])(?<!function )(?:defineRpc|lazySchema)\(/g;
/**
 * Definitions only the worker uses never ship (`server-only-definitions-never-ship`, invariant 1420). Every contract and schema is a call
 * at its module's top level, and esbuild keeps an unused call, since it could do something: about 100, with the schemas
 * and constants only they read, sat in the client. So each such call is marked pure as its file loads, and esbuild drops
 * the ones nothing in the client reads. esbuild's own mark on the function (`@__NO_SIDE_EFFECTS__`) counts only inside its file.
 */
export function markDefinitionsPure() {
  return {
    name: "mark-definitions-pure",
    setup(build) {
      build.onLoad({ filter: /[\\/](?:shared|client)[\\/][^\\/]+\.tsx?$/ }, async args => {
        const source = readFileSync(args.path, "utf8");
        if (!/\b(?:defineRpc|lazySchema)\(/.test(source)) return undefined;
        const { transform } = await import("esbuild");
        // Printed first, so no comment that names one of them is edited.
        const { code } = await transform(source, { loader: args.path.endsWith("x") ? "tsx" : "ts", jsx: "automatic", format: "esm", target: "es2020", sourcefile: args.path });
        return { contents: code.replace(DEFINITIONS, "/* @__PURE__ */ $&"), loader: "js" };
      });
    },
  };
}

/** A plural form's suffix (shared/i18n.ts `translator` appends `_<form>` to the key it's given, then `_other`). */
const PLURAL_FORM = /_(zero|one|two|few|many|other)$/;

/**
 * Text keys ship short (`text-keys-ship-short`, invariant 1092). A key like `home.cardViewBody.moreContext` sat in the
 * client twice, as each call site's literal and as the table's nesting; when Home's text moved into keys, the key names were most of its ~25 KB raw growth.
 * Every leaf key gets a short id here (`a`, `b`, ... `aB`), from every area file's table in a fixed order; a plural form
 * is its base's id plus its suffix (`home.count_one` → `<id of home.count>_one`), so the lookup, which appends the
 * suffix at run time, resolves from the base key. Ids hold no `.` or `_`. Source, the worker and `npm run i18n:export`
 * keep the full keys; only the packed client (scripts/build-client.mjs) reads these.
 */
export async function textKeyIds(babel, dir = join(root, "shared", "text")) {
  const files = readdirSync(dir).filter(f => f.endsWith(".ts") && f !== "define.ts").sort();
  const ids = new Map(); let n = 0;
  const next = () => {
    const first = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ", rest = `${first}0123456789`;
    let i = n++, id = first[i % first.length]; i = Math.floor(i / first.length);
    while (i > 0) { i--; id += rest[i % rest.length]; i = Math.floor(i / rest.length); }
    return id;
  };
  for (const file of files) for (const key of (await loadTextArea(babel, join(dir, file))).keys) {
    if (ids.has(key)) throw new Error(`scripts/build-client.mjs: the text key ${key} is declared twice (${file})`);
    const form = key.match(PLURAL_FORM);
    if (!form) { ids.set(key, ids.get(key) ?? next()); continue; }
    const base = key.slice(0, -form[0].length);
    if (!ids.has(base)) ids.set(base, next());
    ids.set(key, `${ids.get(base)}${form[0]}`);
  }
  return ids;
}

/**
 * The call-site half of invariant 1092, run on the bundled client: every string literal that is a full text key (or a
 * plural key's base) becomes its short id, wherever it sits (a `tr()` argument, a table of keys, a `?? "moves.x"`
 * fallback), and a template that spells a key (`issues.decision.${d}`) becomes a lookup over the keys it can spell,
 * `{ __proto__: null, mine: "<id>", ... }[d] || ""`, which reads no key ("" → nothing shown) for a value outside them,
 * as the full key would. A key the build can't see fails it: a literal ending in `.` that starts keys (a key built with
 * `+`), or a template that starts like a key and spells none, so nothing reaches the client unresolved.
 * So the pass sees every key the bundle can ask for, and the texts of the others (the worker's own, and those of
 * components nothing in the bundle draws) leave the tables: a full key the worker sent could never be read here, the tables hold short ids.
 */
export function shortenTextKeys(ids) {
  const keys = [...ids.keys()];
  /** A template whose text starts with an area's namespace (`issues.`) spells a key. */
  const spaces = new Set(keys.map(k => `${k.split(".")[0]}.`));
  /** Every `a.`, `a.b.` a key starts with: a literal that is one of them is half a key. */
  const heads = new Set(keys.flatMap(k => k.split(".").slice(0, -1).map((_, i, parts) => `${parts.slice(0, i + 1).join(".")}.`)));
  return ({ types: t }) => { const read = new Set(), tables = []; return {
    visitor: {
      Program: { exit() {
        for (const table of tables) table.properties = table.properties.filter(p => {
          const id = p.key.name ?? p.key.value;
          return id !== TABLE_MARK && (read.has(id) || read.has(id.replace(PLURAL_FORM, "")));
        });
      } },
      ObjectExpression({ node }) { const first = node.properties[0]; if (first && t.isObjectProperty(first) && t.isIdentifier(first.key, { name: TABLE_MARK })) tables.push(node); },
      StringLiteral(path) {
        const value = path.node.value;
        const id = ids.get(value);
        if (id) { read.add(id); path.replaceWith(t.stringLiteral(id)); path.skip(); return; }
        if (value.includes(".") && heads.has(value.endsWith(".") ? value : `${value}.`) && !path.parentPath.isImportDeclaration())
          throw path.buildCodeFrameError(`scripts/build-client.mjs: "${value}" looks like part of a text key built from parts; write the key as one literal or a template (invariant 1092)`);
      },
      TemplateLiteral(path) {
        if (path.parentPath.isTaggedTemplateExpression()) return;
        const quasis = path.node.quasis.map(q => q.value.cooked ?? q.value.raw);
        const head = quasis[0];
        if (path.node.expressions.length === 0) { // a plain template is a literal
          if (ids.has(head)) { read.add(ids.get(head)); path.replaceWith(t.stringLiteral(ids.get(head))); path.skip(); }
          else if (head.includes(".") && heads.has(head.endsWith(".") ? head : `${head}.`))
            throw path.buildCodeFrameError(`scripts/build-client.mjs: \`${head}\` looks like part of a text key built from parts (invariant 1092)`);
          return;
        }
        if (![...spaces].some(space => head.startsWith(space))) return;
        const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const shape = new RegExp(`^${quasis.map(escape).join("([^]+?)")}$`);
        const spelled = keys.filter(k => shape.test(k));
        if (!spelled.length) throw path.buildCodeFrameError(`scripts/build-client.mjs: this template starts with a text area's name but spells no text key (invariant 1092)`);
        for (const k of spelled) read.add(ids.get(k));
        const rest = path.node.quasis.map((q, i) => i === 0 ? t.templateElement({ raw: "", cooked: "" }) : t.cloneNode(q));
        const lookup = quasis.length === 2 && quasis[1] === "" ? path.node.expressions[0] : t.templateLiteral(rest, path.node.expressions);
        const table = t.objectExpression([
          t.objectProperty(t.identifier("__proto__"), t.nullLiteral()),
          ...spelled.map(k => t.objectProperty(t.stringLiteral(k.slice(head.length)), t.stringLiteral(ids.get(k)))),
        ]);
        path.replaceWith(t.logicalExpression("||", t.memberExpression(table, lookup, true), t.stringLiteral("")));
        path.skip();
      },
    },
  }; };
}

/** Built-ins that only make a value of what they are given, and methods that only make one of what they are called on. */
const MAKERS = { new: new Set(["Set", "Map", "RegExp"]), object: new Set(["freeze", "keys", "values", "entries", "fromEntries"]), method: new Set(["split", "join", "slice", "map", "filter", "flat", "flatMap"]), running: new Set(["map", "filter", "flatMap"]) };
/**
 * Whether making this value does nothing else, so it can go when nobody reads it. Asked of the shipped code, where every
 * object is ours or a built-in. Anything not named here (a call of a function of ours, an assignment) counts as doing something.
 * That leaves out what it can't see, so don't count on one of these in a constant nobody reads: a getter, a generator or iterator
 * others still read (spread, or given to `new Set`), an object of ours with its own `slice`, `valueOf` or `toString`, `Object.freeze` of a table others use.
 */
function onlyMakes(t, n) {
  const all = nodes => nodes.every(x => x && onlyMakes(t, x));
  if (t.isLiteral(n) && !t.isTemplateLiteral(n) || t.isIdentifier(n) || t.isFunction(n)) return true;
  if (t.isTemplateLiteral(n)) return all(n.expressions);
  if (t.isTaggedTemplateExpression(n)) return t.matchesPattern(n.tag, "String.raw") && all(n.quasi.expressions);
  if (t.isArrayExpression(n)) return all(n.elements);
  if (t.isObjectExpression(n)) return n.properties.every(p => t.isSpreadElement(p) ? onlyMakes(t, p.argument) : (!p.computed || onlyMakes(t, p.key)) && (t.isObjectMethod(p) || onlyMakes(t, p.value)));
  if (t.isSpreadElement(n) || t.isUnaryExpression(n) && n.operator !== "delete") return onlyMakes(t, n.argument);
  if (t.isBinaryExpression(n) || t.isLogicalExpression(n)) return all([n.left, n.right]);
  if (t.isConditionalExpression(n)) return all([n.test, n.consequent, n.alternate]);
  // What a list is made with runs while it is made.
  const given = args => args.every(a => t.isArrowFunctionExpression(a) ? !a.async && a.params.every(p => t.isIdentifier(p)) && onlyMakes(t, a.body) && !t.isBlockStatement(a.body) : t.isFunction(a) ? false : onlyMakes(t, a));
  if (t.isNewExpression(n)) return t.isIdentifier(n.callee) && MAKERS.new.has(n.callee.name) && given(n.arguments);
  if (t.isMemberExpression(n)) return onlyMakes(t, n.object) && (!n.computed || onlyMakes(t, n.property));
  if (!t.isCallExpression(n) || !t.isMemberExpression(n.callee) || n.callee.computed) return false;
  const { object, property } = n.callee;
  if (t.isIdentifier(object, { name: "Object" })) return MAKERS.object.has(property.name) && given(n.arguments);
  // A function given by its name runs too, and what it does isn't seen here.
  const runs = MAKERS.running.has(property.name) && !(t.isArrowFunctionExpression(n.arguments[0]) || t.isIdentifier(n.arguments[0], { name: "Boolean" }));
  return MAKERS.method.has(property.name) && !runs && onlyMakes(t, object) && given(n.arguments);
}
/**
 * What nothing in the client reads leaves it (`server-only-definitions-never-ship`, invariant 1420). esbuild drops unused
 * functions, but keeps a constant whose value is made by a call (a list of words, a pattern): only the worker reads those.
 * What only they read goes with them, found in one walk from everything that must stay.
 */
function dropUnread({ types: t }) {
  return {
    visitor: {
      Program: {
        exit(program) {
          program.scope.crawl();
          const bindings = Object.values(program.scope.bindings), mayGo = new Map();
          for (const b of bindings) {
            const { path } = b;
            if (b.constant && (path.isFunctionDeclaration() && path.parentPath === program
              || path.isVariableDeclarator() && path.parentPath.parentPath === program && t.isIdentifier(path.node.id) && (!path.node.init || onlyMakes(t, path.node.init)))) mayGo.set(path.node, b);
          }
          /** The one of them this stands in, if any. */
          const inside = path => { for (let p = path; p; p = p.parentPath) if (mayGo.has(p.node)) return mayGo.get(p.node); return null; };
          const readBy = new Map(), stays = new Set(), next = [];
          for (const b of mayGo.values()) for (const ref of b.referencePaths) {
            const by = inside(ref);
            if (!by) { if (!stays.has(b)) { stays.add(b); next.push(b); } } else if (by !== b) { if (!readBy.has(by)) readBy.set(by, new Set()); readBy.get(by).add(b); }
          }
          while (next.length) for (const b of readBy.get(next.pop()) ?? []) if (!stays.has(b)) { stays.add(b); next.push(b); }
          for (const b of mayGo.values()) if (!stays.has(b)) b.path.remove();
        },
      },
    },
  };
}

/** The client bundled, its text keys still whole: what buildClientEntry shortens, and what tells a test which keys it names. */
export async function bundleClient(ids, { stdin } = {}) {
  const { build } = await import("esbuild");
  const babel = await import("@babel/core");
  const bundled = await build({
    ...(stdin ? { stdin } : { entryPoints: [`${root}index.client.tsx`] }), absWorkingDir: root, bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    target: "es2020", mainFields: ["module", "main"], external: CLIENT_EXTERNALS, write: false, logLevel: "silent", legalComments: "none",
    minifyIdentifiers: true,
    // The packed client trusts its own worker's list without the shadow parse (shared/list-trust.ts, invariant 908);
    // tests and directory installs (dev) keep it.
    define: { FOLLOW_UP_SHADOW_PARSE: "false" },
    plugins: [stripTranslatorNotes(babel, ids), markDefinitionsPure()],
  });
  return bundled.outputFiles[0].text;
}

/**
 * The shipped client entry's source text: index.client.tsx bundled (ESM, externals kept), text keys shortened
 * (invariant 1092), then block-scoping lowered. `stdin` builds another entry through the same steps (tests).
 */
export async function buildClientEntry({ stdin } = {}) {
  const babel = await import("@babel/core");
  const ids = await textKeyIds(babel);
  const lowered = await babel.transformAsync(await bundleClient(ids, { stdin }), {
    babelrc: false, configFile: false, sourceType: "module", compact: false, comments: false,
    plugins: [shortenTextKeys(ids), readExternalsOnce, ["@babel/plugin-transform-block-scoping", { tdz: false, throwIfClosureRequired: false }], dropUnread, keepShortNames],
  });
  if (!lowered?.code) throw new Error("scripts/build-client.mjs: Babel produced no output");
  return `// @ts-nocheck\n// Generated at pack time by scripts/build-client.mjs from index.client.tsx (invariant 299). Edit the source.\n${lowered.code}\n`;
}

// Resolved on both sides: import.meta.url is the real path, argv[1] the path as typed (a symlinked folder differs).
if ((() => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } })()) {
  const path = `${root}${SHIPPED_ENTRY}`;
  if (process.argv.includes("--clean")) rmSync(path, { force: true });
  else {
    const started = Date.now();
    const text = await buildClientEntry();
    writeFileSync(path, text);
    process.stderr.write(`scripts/build-client.mjs: ${SHIPPED_ENTRY} ${Math.round(text.length / 1024)} KB in ${Date.now() - started} ms\n`);
  }
}
