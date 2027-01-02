import ts from "typescript-5";
import { bindings, parse, visit } from "./store-temp-dir-guard";

/**
 * tests-write-only-in-their-own-home (invariant 1707). Finds a file-system write whose path starts at a home or
 * config dir the file didn't choose: homedir(), userInfo().homedir or one of the variables below, followed through
 * this file's variables, small functions and path building. Read from the syntax tree, never run.
 *
 * process.env.X is the file's own after `process.env.X = dir` or `Object.assign(process.env, { X: dir })` above the
 * use, in its block or one around it, until a change like these gives the old value back. In a function with a
 * name, the use is where that name is called or handed on; one such place with the developer's value is enough. Set any other way (in
 * each branch of an if, a hook, a helper, a loop over names) it still counts as the developer's: write to `dir` itself.
 * homedir() needs both HOME and USERPROFILE set.
 *
 * Not seen: a path that comes from another file, through a parameter, an object's field or an array's element, a
 * callback's argument or destructuring in a loop; a write inside a helper, the code under test or a shell command,
 * or in a function handed on (to a test, an object, another name) and run only after the variable was given back.
 * For those the preload's own home is the protection.
 */
const HOME_KEYS = /^(HOME|USERPROFILE|PASEO_HOME|CLAUDE_CONFIG_DIR|CLAUDE_SECURESTORAGE_CONFIG_DIR|CODEX_HOME|GH_CONFIG_DIR|XDG_(CONFIG|DATA|STATE|CACHE)_HOME)$/;
/** Which arguments of a write are written to. */
const WRITES = new Map<string, number[]>([
  ...["writeFile", "appendFile", "mkdir", "mkdtemp", "rm", "rmdir", "unlink", "truncate", "chmod", "chown", "lchown", "utimes", "lutimes", "createWriteStream", "open"].map(n => [n, [0]] as [string, number[]]),
  ["rename", [0, 1]], ["copyFile", [1]], ["cp", [1]], ["symlink", [1]], ["link", [1]],
]);
/** A path built from its first argument. resolve() also starts over at a later absolute one. */
const PATHS = new Set(["join", "resolve", "normalize", "dirname", "realpath", "realpathSync"]);

/** A variable or a process.env key given a value at `at`. `key`: the value is that process.env key's. */
type Change = { at: ts.Node; value?: ts.Node; key?: string; sometimes?: boolean };
type Declared = { scope: ts.Node; changes: Change[] };
/** What a process.env key names before the file changes it, and again once deleted. */
const DEVELOPERS: Change = { at: undefined as never };

export function homeWriteProblems(file: string, source: string): string[] {
  const ast = parse(file, source), imports = bindings(ast);
  const block = (node: ts.Node): ts.Node => { let n = node.parent; while (!ts.isBlock(n) && !ts.isSourceFile(n) && !ts.isFunctionLike(n) && !ts.isForOfStatement(n) && !ts.isForStatement(n)) n = n.parent; return n; };
  const inside = (node: ts.Node, scope: ts.Node) => node.pos >= scope.pos && node.end <= scope.end;
  const nameOf = (callee: ts.Expression) => ts.isIdentifier(callee) ? imports.get(callee.text)?.name ?? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";

  const declared = new Map<string, Declared[]>(), env = new Map<string, Change[]>();
  const declare = (name: string, scope: ts.Node, change: Change) => declared.set(name, [...declared.get(name) ?? [], { scope, changes: [change] }]);
  const setEnv = (key: string, change: Change) => env.set(key, [...env.get(key) ?? [], change]);
  const find = (id: ts.Identifier) => declared.get(id.text)?.filter(d => inside(id, d.scope)).sort((a, b) => (a.scope.end - a.scope.pos) - (b.scope.end - b.scope.pos))[0];
  /** process.env itself, or a variable that is it. */
  const isEnv = (node: ts.Node): boolean => {
    if (ts.isPropertyAccessExpression(node)) return node.getText(ast) === "process.env";
    if (!ts.isIdentifier(node)) return false;
    const value = find(node)?.changes[0]!.value, from = imports.get(node.text);
    if (!value && from?.name === "env" && /^(node:)?process$/.test(from.module)) return true;
    return !!value && ts.isPropertyAccessExpression(value) && isEnv(value);
  };
  /** KEY in process.env.KEY or process.env["KEY"]. */
  const envKey = (node: ts.Node) => ts.isPropertyAccessExpression(node) && isEnv(node.expression) ? node.name.text
    : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && isEnv(node.expression) ? node.argumentExpression.text : undefined;

  visit(ast, node => {
    if (ts.isFunctionDeclaration(node) && node.name) declare(node.name.text, block(node), { at: node, value: node });
    if (!ts.isVariableDeclaration(node) && !ts.isParameter(node)) return;
    const scope = block(node), loop = node.parent.parent;
    const value = ts.isVariableDeclaration(node) && ts.isForOfStatement(loop) ? loop.expression : node.initializer;
    if (ts.isIdentifier(node.name)) declare(node.name.text, scope, { at: node, value });
    else node.name.elements.forEach((e, i) => {
      if (!ts.isBindingElement(e) || !ts.isIdentifier(e.name)) return;
      const array = ts.isArrayBindingPattern(node.name) && value && ts.isArrayLiteralExpression(value) && !ts.isForOfStatement(loop) ? value.elements[i] : undefined;
      const fromEnv = ts.isObjectBindingPattern(node.name) && value && isEnv(value);
      declare(e.name.text, scope, fromEnv ? { at: e, key: (e.propertyName ?? e.name).getText(ast) } : { at: e, value: array });
    });
  });
  const sets = [ts.SyntaxKind.EqualsToken, ts.SyntaxKind.QuestionQuestionEqualsToken, ts.SyntaxKind.BarBarEqualsToken];
  visit(ast, node => {
    if (ts.isBinaryExpression(node) && sets.includes(node.operatorToken.kind)) {
      const key = envKey(node.left), change = { at: node, value: node.right, sometimes: node.operatorToken.kind !== ts.SyntaxKind.EqualsToken };
      if (key) setEnv(key, change);
      else if (ts.isIdentifier(node.left)) find(node.left)?.changes.push(change);
    }
    if (ts.isDeleteExpression(node)) { const key = envKey(node.expression); if (key) setEnv(key, { at: node, key }); }
    if (ts.isCallExpression(node) && node.expression.getText(ast) === "Object.assign" && node.arguments[0] && isEnv(node.arguments[0])) {
      for (const o of node.arguments) if (ts.isObjectLiteralExpression(o)) for (const p of o.properties) {
        if (ts.isPropertyAssignment(p)) setEnv(p.name.getText(ast).replace(/^["']|["']$/g, ""), { at: node, value: p.initializer });
        else if (ts.isShorthandPropertyAssignment(p)) setEnv(p.name.text, { at: node, value: p.name });
      }
    }
  });

  /** The changes known to give such a dir; grown below until nothing new is found. */
  const found = new Set<Change>([DEVELOPERS, ...[...env.values()].flat().filter(c => c.key)]);
  const around = (node: ts.Node, is: (n: ts.Node) => boolean) => { let n = node.parent; while (!ts.isSourceFile(n) && !is(n)) n = n.parent; return n; };
  const MAYBE = [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.AmpersandAmpersandEqualsToken, ts.SyntaxKind.BarBarEqualsToken, ts.SyntaxKind.QuestionQuestionEqualsToken];
  /** The code around a change that runs only when the change does: its block, its branch, or what follows its &&, ||, ?? or ?. */
  const together = (at: ts.Node) => {
    const branch = (n: ts.Node, p: ts.Node) => ts.isOptionalChain(p) && n !== p.expression || ts.isIfStatement(p) && n !== p.expression || ts.isConditionalExpression(p) && n !== p.condition
      || ts.isBinaryExpression(p) && n === p.right && MAYBE.includes(p.operatorToken.kind);
    return branch(at, at.parent) ? at : around(at, n => ts.isBlock(n) || ts.isFunctionLike(n) || ts.isCaseOrDefaultClause(n) || ts.isIterationStatement(n, false) || branch(n, n.parent));
  };
  /**
   * Which changes can hold at `use`, after those in `can`. A change above it, in its block or one around it, replaces those
   * before it; one above it in an if, a switch, a loop, a finally, an && or the like may have run. A variable's change in
   * another function (a hook) may have run too; process.env's there is not followed, as it mostly gives the home back.
   */
  const holding = (can: Change[], changes: readonly Change[], use: ts.Node, hooks: boolean): Change[] => {
    for (const c of changes) {
      const above = c.at.end <= use.pos || ts.isFunctionDeclaration(c.at), fn = around(c.at, ts.isFunctionLike);
      const always = !c.sometimes && inside(use, together(c.at));
      if (above && always) can = [c];
      else if (above && inside(use, fn) || hooks && fn !== around(use, ts.isFunctionLike)) can = [...can, c];
    }
    return can;
  };
  /** Where each of this file's functions is named: called, or handed on to run. One that is exported may also run where it is made. */
  const named = new Map<ts.Node, ts.Node[]>();
  visit(ast, node => {
    const p = node.parent;
    if (!ts.isIdentifier(node) || ts.isPropertyAccessExpression(p) && p.name === node || ts.isPropertyAssignment(p) && p.name === node || ts.isBinaryExpression(p) && p.left === node && sets.includes(p.operatorToken.kind)) return;
    const made = (ts.isVariableDeclaration(p) || ts.isFunctionDeclaration(p)) && p.name === node;
    const uses = !made ? [node] : ts.getCombinedModifierFlags(p) & ts.ModifierFlags.Export ? [p] : [];
    for (const { value } of find(node)?.changes ?? []) if (value && ts.isFunctionLike(value)) named.set(value, [...named.get(value) ?? [], ...uses]);
  });
  type Entries = Map<ts.Node, Set<Change>>;
  /** What a process.env key can be at `use`: in a named function, what it can be where that one runs, then what the function itself changes. */
  const envAt = (key: string, use: ts.Node, entries: Entries): Change[] => {
    const fn = around(use, n => entries.has(n)), from = entries.get(fn), changes = env.get(key) ?? [];
    return holding(from ? [...from] : [DEVELOPERS], from ? changes.filter(c => inside(c.at, fn)) : changes, use, false);
  };
  /** What a key can be when each named function starts, grown until nothing new is found. One that nothing here runs starts where it is made. */
  const entriesOf = (key: string): Entries => {
    const entries: Entries = new Map([...named.keys()].map(fn => [fn, new Set()]));
    const add = (fn: ts.Node, changes: Change[]) => { const to = entries.get(fn)!, size = to.size; changes.forEach(c => to.add(c)); return to.size > size; };
    for (;;) {
      for (let grew = true; grew;) { grew = false; for (const [fn, uses] of named) for (const use of uses) if (add(fn, envAt(key, use, entries))) grew = true; }
      const unused = [...entries].find(([, from]) => !from.size)?.[0];
      if (!unused) return entries;
      if (!add(unused, envAt(key, unused, entries))) add(unused, [DEVELOPERS]);
    }
  };
  const started = new Map<string, Entries>();
  const liveEnv = (key: string, at: ts.Node) => {
    if (!HOME_KEYS.test(key)) return false;
    if (!started.has(key)) started.set(key, entriesOf(key));
    return envAt(key, at, started.get(key)!).some(c => found.has(c));
  };
  /** What a function returns, without what the functions in it return. */
  const returned = (fn: ts.Node): ts.Node[] => {
    if (!ts.isArrowFunction(fn) && !ts.isFunctionDeclaration(fn) && !ts.isFunctionExpression(fn) || !fn.body) return [];
    if (!ts.isBlock(fn.body)) return [fn.body];
    const out: ts.Node[] = [];
    visit(fn.body, n => { if (ts.isReturnStatement(n) && n.expression && around(n, ts.isFunctionLike) === fn) out.push(n.expression); });
    return out;
  };
  const isLive = (id: ts.Identifier) => { const d = find(id); return !!d && holding([], d.changes, id, true).some(c => found.has(c)); };
  /** Whether this path is, or starts at, a home or config dir the file didn't choose. */
  function live(node: ts.Node | undefined): boolean {
    if (!node) return false;
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isAwaitExpression(node) || ts.isSatisfiesExpression(node)) return live(node.expression);
    if (ts.isIdentifier(node)) return isLive(node);
    const key = envKey(node);
    if (key) return liveEnv(key, node);
    if (ts.isPropertyAccessExpression(node)) return node.name.text === "homedir" && ts.isCallExpression(node.expression) && nameOf(node.expression.expression) === "userInfo";
    if (ts.isConditionalExpression(node)) return live(node.whenTrue) || live(node.whenFalse);
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (op === ts.SyntaxKind.EqualsToken) return live(node.right);
      return live(node.left) || op !== ts.SyntaxKind.PlusToken && live(node.right);
    }
    if (ts.isTemplateExpression(node)) return !node.head.text && live(node.templateSpans[0]!.expression);
    if (ts.isArrayLiteralExpression(node)) return node.elements.some(live);
    if (!ts.isCallExpression(node)) return false;
    const name = nameOf(node.expression);
    // It reads USERPROFILE on Windows and HOME elsewhere.
    if (name === "homedir") return liveEnv("HOME", node) || liveEnv("USERPROFILE", node);
    if (PATHS.has(name)) return live(node.arguments[0]) || name === "resolve" && node.arguments.some(live);
    return ts.isIdentifier(node.expression) && isLive(node.expression);
  }
  const all = [...[...declared.values()].flat().flatMap(d => d.changes), ...[...env.values()].flat()];
  for (let size = -1; size !== found.size;) {
    size = found.size;
    for (const c of all) if (!found.has(c) && (c.key ? liveEnv(c.key, c.at) : live(c.value) || c.value && returned(c.value).some(live))) found.add(c);
  }

  const problems: string[] = [];
  visit(ast, node => {
    if (!ts.isCallExpression(node)) return;
    const name = nameOf(node.expression), written = WRITES.get(name.replace(/Sync$/, ""));
    if (!written?.some(i => live(node.arguments[i]))) return;
    const flags = node.arguments[1];
    if (/^open(Sync)?$/.test(name) && (!flags || ts.isObjectLiteralExpression(flags) || ts.isStringLiteralLike(flags) && /^r?s?$/.test(flags.text))) return;
    problems.push(`${file}:${ast.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${name}() in the developer's home or config dir when this file runs directly: write in tempDir(t, prefix), and point the variable at it first`);
  });
  return problems;
}
