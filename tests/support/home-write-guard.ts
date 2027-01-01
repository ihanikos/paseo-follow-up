import ts from "typescript-5";
import { bindings, parse, visit } from "./store-temp-dir-guard";

/**
 * tests-write-only-in-their-own-home (invariant 1707). Finds a file-system write whose path starts at a home or config
 * dir the file didn't choose: homedir(), userInfo().homedir or one of the variables below, followed through this file's
 * variables, small functions and path building. Read from the syntax tree, never run.
 *
 * A variable is the file's own after `process.env.X = dir` or `Object.assign(process.env, { X: dir })` above the use, in
 * its block or one around it. Set any other way (a hook, a helper, a loop over names) it still counts as the developer's:
 * write to `dir` itself. homedir() goes by HOME.
 *
 * Not seen: a path that comes from another file, through a parameter, an object's field, a callback's argument or
 * destructuring in a loop; a write inside a helper, the code under test or a shell command. For those the preload's own
 * home is the protection.
 */
const HOME_KEYS = /^(HOME|USERPROFILE|PASEO_HOME|CLAUDE_CONFIG_DIR|CLAUDE_SECURESTORAGE_CONFIG_DIR|CODEX_HOME|GH_CONFIG_DIR|XDG_(CONFIG|DATA|STATE|CACHE)_HOME)$/;
/** Which arguments of a write are written to. */
const WRITES = new Map<string, number[]>([
  ...["writeFile", "appendFile", "mkdir", "mkdtemp", "rm", "rmdir", "unlink", "truncate", "chmod", "chown", "lchown", "utimes", "lutimes", "createWriteStream", "open"].map(n => [n, [0]] as [string, number[]]),
  ["rename", [0, 1]], ["copyFile", [1]], ["cp", [1]], ["symlink", [1]], ["link", [1]],
]);
/** A path built from its first argument. resolve() also starts over at a later absolute one. */
const PATHS = new Set(["join", "resolve", "normalize", "dirname", "realpath", "realpathSync"]);

type EnvSet = { key: string; value?: ts.Node; at: ts.Node };
type Declared = { scope: ts.Node; value?: ts.Node; key?: string };

export function homeWriteProblems(file: string, source: string): string[] {
  const ast = parse(file, source), imports = bindings(ast);
  const block = (node: ts.Node): ts.Node => { let n = node.parent; while (!ts.isBlock(n) && !ts.isSourceFile(n) && !ts.isFunctionLike(n) && !ts.isForOfStatement(n) && !ts.isForStatement(n)) n = n.parent; return n; };
  const inside = (node: ts.Node, scope: ts.Node) => node.pos >= scope.pos && node.end <= scope.end;
  const nameOf = (callee: ts.Expression) => ts.isIdentifier(callee) ? imports.get(callee.text)?.name ?? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";

  const declared = new Map<string, Declared[]>(), sets: { value: ts.Node; at: ts.Identifier }[] = [];
  const envSets: EnvSet[] = [];
  const declare = (name: string, d: Declared) => declared.set(name, [...declared.get(name) ?? [], d]);
  const find = (id: ts.Identifier) => declared.get(id.text)?.filter(d => inside(id, d.scope)).sort((a, b) => (a.scope.end - a.scope.pos) - (b.scope.end - b.scope.pos))[0];
  /** process.env itself, or a variable that is it. */
  const isEnv = (node: ts.Node): boolean => {
    if (ts.isPropertyAccessExpression(node)) return node.getText(ast) === "process.env";
    if (!ts.isIdentifier(node)) return false;
    const value = find(node)?.value, from = imports.get(node.text);
    if (!value && from?.name === "env" && /^(node:)?process$/.test(from.module)) return true;
    return !!value && ts.isPropertyAccessExpression(value) && isEnv(value);
  };
  /** KEY in process.env.KEY or process.env["KEY"]. */
  const envKey = (node: ts.Node) => ts.isPropertyAccessExpression(node) && isEnv(node.expression) ? node.name.text
    : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && isEnv(node.expression) ? node.argumentExpression.text : undefined;

  visit(ast, node => {
    if (ts.isFunctionDeclaration(node) && node.name) declare(node.name.text, { scope: block(node), value: node });
    if (!ts.isVariableDeclaration(node) && !ts.isParameter(node)) return;
    const scope = block(node), loop = node.parent.parent;
    const value = ts.isVariableDeclaration(node) && ts.isForOfStatement(loop) ? loop.expression : node.initializer;
    if (ts.isIdentifier(node.name)) declare(node.name.text, { scope, value });
    else node.name.elements.forEach((e, i) => {
      if (!ts.isBindingElement(e) || !ts.isIdentifier(e.name)) return;
      const array = ts.isArrayBindingPattern(node.name) && value && ts.isArrayLiteralExpression(value) && !ts.isForOfStatement(loop) ? value.elements[i] : undefined;
      const fromEnv = ts.isObjectBindingPattern(node.name) && value && isEnv(value);
      declare(e.name.text, fromEnv ? { scope, value: e, key: (e.propertyName ?? e.name).getText(ast) } : { scope, value: array });
    });
  });
  visit(ast, node => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const key = envKey(node.left);
      if (key) envSets.push({ key, value: node.right, at: node });
      else if (ts.isIdentifier(node.left)) sets.push({ value: node.right, at: node.left });
    }
    if (ts.isDeleteExpression(node)) { const key = envKey(node.expression); if (key) envSets.push({ key, at: node }); }
    if (ts.isCallExpression(node) && node.expression.getText(ast) === "Object.assign" && node.arguments[0] && isEnv(node.arguments[0])) {
      for (const o of node.arguments) if (ts.isObjectLiteralExpression(o)) for (const p of o.properties) {
        if (ts.isPropertyAssignment(p)) envSets.push({ key: p.name.getText(ast).replace(/^["']|["']$/g, ""), value: p.initializer, at: node });
        else if (ts.isShorthandPropertyAssignment(p)) envSets.push({ key: p.name.text, value: p.name, at: node });
      }
    }
  });

  /** The variables, functions and process.env changes known to give such a dir; grown below until nothing new is found. */
  const found = new Set<Declared | EnvSet>();
  /** The variable names the developer's dir here: nothing set it before, in this block or one around it, or its old value came back. */
  const liveEnv = (key: string, at: ts.Node): boolean => {
    if (!HOME_KEYS.test(key)) return false;
    const last = envSets.filter(s => s.key === key && s.at.end <= at.pos && inside(at, block(s.at))).at(-1);
    return !last?.value || found.has(last);
  };
  const returned = (fn: ts.Node): ts.Node[] => {
    if (ts.isArrowFunction(fn) && !ts.isBlock(fn.body)) return [fn.body];
    const out: ts.Node[] = [];
    if (ts.isArrowFunction(fn) || ts.isFunctionDeclaration(fn) || ts.isFunctionExpression(fn)) visit(fn, n => { if (ts.isReturnStatement(n) && n.expression) out.push(n.expression); });
    return out;
  };
  /** Whether this path is, or starts at, a home or config dir the file didn't choose. */
  function live(node: ts.Node | undefined): boolean {
    if (!node) return false;
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isAwaitExpression(node) || ts.isSatisfiesExpression(node)) return live(node.expression);
    if (ts.isIdentifier(node)) return found.has(find(node)!);
    const key = envKey(node);
    if (key) return liveEnv(key, node);
    if (ts.isPropertyAccessExpression(node)) return node.name.text === "homedir" && ts.isCallExpression(node.expression) && nameOf(node.expression.expression) === "userInfo";
    if (ts.isConditionalExpression(node)) return live(node.whenTrue) || live(node.whenFalse);
    if (ts.isBinaryExpression(node)) return live(node.left) || (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || node.operatorToken.kind === ts.SyntaxKind.BarBarToken) && live(node.right);
    if (ts.isTemplateExpression(node)) return !node.head.text && live(node.templateSpans[0]!.expression);
    if (ts.isArrayLiteralExpression(node)) return node.elements.some(live);
    if (!ts.isCallExpression(node)) return false;
    const name = nameOf(node.expression);
    if (name === "homedir") return liveEnv("HOME", node);
    if (PATHS.has(name)) return live(node.arguments[0]) || name === "resolve" && node.arguments.some(live);
    return ts.isIdentifier(node.expression) && found.has(find(node.expression)!);
  }
  const variables = [...declared.values()].flat();
  for (let size = -1; size !== found.size;) {
    size = found.size;
    for (const s of envSets) if (live(s.value)) found.add(s);
    for (const d of variables) if (d.key ? liveEnv(d.key, d.value!) : live(d.value) || d.value && returned(d.value).some(live)) found.add(d);
    for (const s of sets) { const d = find(s.at); if (d && live(s.value)) found.add(d); }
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
