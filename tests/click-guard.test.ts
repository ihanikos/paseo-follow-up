import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "@babel/parser";

type N = { type: string; start: number; end: number; loc: { start: { line: number } }; [k: string]: unknown };
const kids = (n: N): N[] => Object.entries(n).flatMap(([k, v]) => k === "loc" || k === "extra" ? [] : Array.isArray(v) ? v.filter(x => x && typeof x.type === "string") : v && typeof (v as N).type === "string" ? [v as N] : []);
/** The names a pattern binds: `m`, `{ m }`, `{ a: m = 1 }`, `[m]`, `...m`. */
const bound = (p: N | null | undefined): string[] => !p ? [] : p.type === "Identifier" ? [p.name as string]
  : p.type === "ObjectPattern" ? (p.properties as N[]).flatMap(x => bound((x.type === "RestElement" ? x.argument : x.value) as N)) : p.type === "ArrayPattern" ? (p.elements as (N | null)[]).flatMap(bound)
  : p.type === "AssignmentPattern" ? bound(p.left as N) : p.type === "RestElement" ? bound(p.argument as N) : [];
/** Whether this node is a scope that declares `name` itself: a function's own name and parameters, a block's, a loop's, a catch's. */
function declares(n: N, name: string): boolean {
  const by = (s: N | null | undefined): string[] => !s ? [] : /^Export/.test(s.type) ? by(s.declaration as N) : s.type === "VariableDeclaration" ? (s.declarations as N[]).flatMap(d => bound(d.id as N))
    : /^(?:Function|Class)Declaration$/.test(s.type) ? bound(s.id as N) : [];
  const names = /^(?:Program|BlockStatement)$/.test(n.type) ? (n.body as N[]).flatMap(by) : n.type === "SwitchStatement" ? (n.cases as N[]).flatMap(k => (k.consequent as N[]).flatMap(by))
    : /^For(?:In|Of)?Statement$/.test(n.type) ? by((n.init ?? n.left) as N) : n.type === "CatchClause" ? bound(n.param as N)
    : /^(?:Function(?:Declaration|Expression)|ArrowFunctionExpression|ObjectMethod|ClassMethod)$/.test(n.type) ? [...(n.params as N[]).flatMap(bound), ...n.type === "FunctionExpression" ? bound(n.id as N) : []] : [];
  return names.includes(name);
}
const WRITES = new Set(["useMutation", "runAction", "runUndoable"]);
/**
 * a-click-draws-in-its-frame (invariant 1143), the guard. 2026-12-21, the click-timing audit (task ead72c6f) measured
 * clicks that drew nothing until the server answered, one at a time; this reads the source, so the next one fails here.
 */
const CONTROLS = new Set(["SettingsSwitch", "SettingsSelect", "Switch", "SwitchRow", "ChoiceRow", "Segmented", "ChipGroup"]);

/** `where`: "file function case-or-variable-or-label", stable when lines move; a second site with the same words gets " #2". */
export type Site = { where: string; line: number; drawn: boolean };
/**
 * Every write a click can start in one client file, and whether it draws on the click by itself: it is optimistic
 * (`optimistic`, `onMutate`, `patchNow`, `hideNow`) or its own pending state is read in the file.
 */
export function clickWrites(file: string, src: string): { sites: Site[]; waiting: string[] } {
  const ast = parse(src, { sourceType: "module", plugins: ["typescript", "jsx"], errorRecovery: true }).program as unknown as N;
  const text = (n: N) => src.slice(n.start, n.end);
  /** The nearest scope around a site that declares `name`; its reads are those no inner scope's own `name` takes over. */
  const home = (name: string, up: N[]) => up.findLast(p => declares(p, name)) ?? ast;
  const readsPending = (name: string, scope: N): boolean => (function reads(n: N): boolean {
    if (/^(?:Optional)?MemberExpression$/.test(n.type) && !n.computed && (n.object as N).type === "Identifier" && (n.object as N).name === name && /^(?:isPending|variables)$/.test((n.property as N).name as string)) return true;
    return kids(n).some(k => !declares(k, name) && reads(k));
  })(scope);
  /** The names `hook`'s callers here give its mutation: the hook's own result, or (`key`) that field taken from it. */
  const callers = (hook: string, key = "") => { const out: { name: string; scope: N }[] = [];
    (function find(n: N, up: N[]) {
      const init = n.type === "VariableDeclarator" ? n.init as N | null : null;
      if (init?.type === "CallExpression" && (init.callee as N).name === hook) {
        const id = n.id as N;
        if (!key && id.type === "Identifier") out.push({ name: id.name as string, scope: home(id.name as string, up) });
        for (const p of key && id.type === "ObjectPattern" ? id.properties as N[] : []) if ((p.key as N | undefined)?.name === key && (p.value as N).type === "Identifier") out.push({ name: (p.value as N).name as string, scope: home((p.value as N).name as string, up) });
      }
      for (const k of kids(n)) find(k, [...up, n]);
    })(ast, []);
    return out; };
  const sites: Site[] = []; const waiting: string[] = []; const seen = new Map<string, number>();
  (function visit(n: N, up: N[]) {
    const callee = n.type === "CallExpression" ? n.callee as N : null;
    if (callee?.type === "Identifier" && WRITES.has(callee.name as string)) {
      const fn = up.findLast(p => p.type === "FunctionDeclaration"); const kase = up.findLast(p => p.type === "SwitchCase");
      const parent = up.at(-1)!; const name = parent.type === "VariableDeclarator" && (parent.id as N).type === "Identifier" ? (parent.id as N).name as string : "";
      const spec = (n.arguments as N[]).find(a => a.type === "ObjectExpression");
      const props = new Map((spec?.properties as N[] | undefined ?? []).filter(p => p.key).map(p => [(p.key as N).name as string, p]));
      const label = props.get("label"); const fnName = ((fn?.id as N | undefined)?.name ?? "") as string;
      // A hook that hands its mutation back: its callers in the file hold the pending state.
      const held = /^use[A-Z]/.test(fnName) && parent.type === "ReturnStatement" ? callers(fnName)
        : /^use[A-Z]/.test(fnName) && name && new RegExp(`return \\{[^{}]*\\b${name}\\b[^{}:]*\\}`).test(text(fn!)) ? callers(fnName, name) : [];
      const base = [file, fnName, kase?.test ? (kase.test as N).value : name || (label ? text(label.value as N).replace(/^.*?["'`]([^"'`]+)["'`].*$/s, "$1") : "")].filter(Boolean).join(" ");
      const nth = (seen.get(base) ?? 0) + 1; seen.set(base, nth);
      const drawn = props.has("optimistic") || props.has("onMutate") || /\b(?:patchNow|hideNow|settingMutation)\(/.test(text(n)) || !!name && readsPending(name, home(name, up)) || held.length > 0 && held.every(h => readsPending(h.name, h.scope));
      sites.push({ where: nth > 1 ? `${base} #${nth}` : base, line: n.loc.start.line, drawn });
    }
    if (n.type === "JSXOpeningElement" && CONTROLS.has((n.name as N).name as string)) {
      const attr = (k: string) => (n.attributes as N[]).find(a => (a.name as N | undefined)?.name === k);
      const off = attr("disabled"); const label = attr("accessibilityLabel") ?? attr("label");
      if (off && /\b(?:isPending|busy)\b/.test(text(off))) waiting.push([file, (n.name as N).name, label ? text(label.value as N) : ""].join(" "));
    }
    for (const k of kids(n)) visit(k, [...up, n]);
  })(ast, []);
  return { sites, waiting };
}
const root = join(fileURLToPath(new URL("..", import.meta.url)), "client");
const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter(f => /\.tsx?$/.test(f) && !/\.d\.ts$/.test(f)).sort();
const all = files.map(f => clickWrites(f, readFileSync(join(root, f), "utf8")));
const silent = all.flatMap(a => a.sites).filter(s => !s.drawn);
const waiting = all.flatMap(a => a.waiting);
const under = (prefix: string, names: string) => names.split(" ").map(n => `${prefix} ${n}`);

/** Writes that draw on the click through something this scan can't see, or change nothing on screen. Each says which. */
const FINE: Record<string, string[]> = {
  "opens a chat, a sheet, a page or a link: what it opens is what the click shows": [
    ...under("row-actions.ts useRowMenu", "answer open_chat settings ask_overseer report rename_ai"), "row-actions.ts runCardAction card_open", "row-actions.ts runResourceAction resource_details",
    ...under("row-actions.ts runPrAction", "pr_open pr_send_agent pr_open_workspace pr_pick_reviewers pr_fast_track_graphite"), ...under("row-actions.ts runSectionAction", "section_rename section_filter"),
  ],
  "copies on this device: no request": [
    ...under("row-actions.ts useRowMenu", "copy_name copy_id copy_branch"), "row-actions.ts runResourceAction resource_copy", "row-actions.ts copyPrLink", "row-actions.ts copyStack prs.stack.copy", ...under("row-actions.ts runPrAction", "pr_copy_link pr_copy_github_link"),
  ],
  "the inbox store patches the row before its request (client/inbox-store.ts)": ["row-actions.ts putOff moves.later", ...under("row-actions.ts useRowMenu", "bring_back sign_off")],
  "the caller hides or brings back the row first (client/pending-removals.ts)": ["dismiss.tsx useDismiss needsYou.dismiss.undoRemove", "dismiss.tsx useDismiss needsYou.dismiss.remove", "row-actions.ts runCardAction card_remove"],
  "p.act draws the PR's pending outcome before its request (client/prs.tsx)": under("row-actions.ts runPrAction", "pr_auto_merge pr_draft pr_rerun_checks pr_dequeue pr_retarget pr_fast_track"),
  "the view's own state changes first (the page's editSections, extras.setView)": ["row-actions.ts useRowMenu only", ...under("row-actions.ts runSectionAction", "section_sort section_fold section_hide section_move section_delete")],
  "the button or card has its own busy state, set on the click": ["alert-press.tsx AlertAction shape.label", "brief.tsx BriefCardBody home.briefCardBody.answer", "brief.tsx BriefCardBody home.briefCardBody.brief"],
  "the answer or its hold is drawn on the click, before the send": ["brief.tsx BriefCardBody id", "questions.tsx QuestionBodyBody Answer to ${q.id}", "row-chips.tsx useRowChipActions needsYou.rowChips.send", "row-chips.tsx useRowChipActions needsYou.rowChips.answer"],
  "its sheet closes on the click": ["pr-controls.tsx PrControls Reviewers", "spec.tsx SpecSheet Spec link", "tasks.tsx TriggerEditor Schedule"],
  "the switch, the rules or the cached copy is set before the request": ["panel.tsx WorkspaceViewBody auto", "review-mode.tsx useSetReviewMode Review", "setup-gate.tsx useReopenSetup run"],
  "calls usePinResource, listed below": under("row-actions.ts runResourceAction", "resource_pin resource_unpin"),
  "the helper itself": ["toast-store.ts runAction", "toast-store.ts runUndoable", "toast-store.ts runUndoable #2"],
};
/** Draw nothing until the reply. This list only shrinks: a new write draws on the click instead (`optimistic`, or a pending state). */
const SILENT = ["alert-rows.tsx AlertRows approve", "linked.tsx usePinResource Pin", "linked.tsx usePinResource Unpin", "linked.tsx usePinResource Unpin #2", ...under("row-actions.ts useRowMenu", "send_repairs retry_batch rewrite_summary"), "row-actions.ts runCardAction card_keep"];

/** Setting controls whose `disabled` reads a `busy` that never waits on their own write, or that draw it anyway. */
const NOT_WAITING = [
  ...["settings.following.pauseAutoSendAfter", "settings.following.repairsAtOnce"].map(k => `settings.tsx SettingsSelect {tr("${k}")}`),
  ...["settings.workspaces.followThisWorkspace", "settings.workspaces.autoSend"].map(k => `settings.tsx Switch {tr("${k}")}`),
  "features.tsx SettingsSwitch {label ?? def.label}",
];
/** Setting controls that still wait for the server. This list only shrinks: `useOptimisticSetting` (client/optimistic-setting.ts), and no `disabled` on its pending state. */
const WAITING = [
  "agents.tsx SettingsSwitch {copy.label}", ...["Permissions", "Written ahead per day", "Rename title with AI: words", "Rename title with AI: characters", "Ranks every", "At most per day"].map(l => `agents.tsx SettingsSelect "${l}"`),
  ...["Provider", "Model", "Effort"].map(l => `job-rows.tsx SettingsSelect "${l}"`), 'onboarding.tsx SwitchRow "Summaries"',
  'new-settings.tsx Switch {tr("settings.actions.showIn", { action: row.name, dispatch: NEW_NAME })}', 'new-settings.tsx SettingsSelect {tr("settings.routing.everythingElse")}', 'new-settings.tsx SettingsSelect {tr("settings.routing.issues", { team: rule.team })}',
  "pr-stats-settings.tsx SettingsSwitch {row.repo}", 'pr-stats-settings.tsx SettingsSwitch {tr("settings.stats.countStacksFairly")}', ...["mostOfGitHubSHourlyLimitStats", "clock", "history", "team"].map(k => `pr-stats-settings.tsx SettingsSelect {tr("settings.stats.${k}")}`),
];
const minus = (a: readonly string[], b: readonly string[]) => a.filter(x => !b.includes(x));

test("a-click-draws-in-its-frame: the sweep tells a write that draws on the click from one that waits", () => {
  const drawn = (src: string) => clickWrites("x.tsx", src).sites.map(s => [s.where, s.drawn]);
  assert.deepEqual(drawn('function A() { const go = () => runAction({ label: "Go", run: () => rpc() }); }'), [["x.tsx A Go", false]]);
  assert.deepEqual(drawn('function A() { const go = () => runAction({ label: "Go", optimistic: () => patch(), run: () => rpc() }); }'), [["x.tsx A Go", true]]);
  assert.deepEqual(drawn("function A() { const m = useMutation({ mutationFn }); return <B onPress={() => m.mutate()} />; }"), [["x.tsx A m", false]]);
  assert.deepEqual(drawn("function A() { const m = useMutation({ mutationFn }); return <B loading={m.isPending} />; }"), [["x.tsx A m", true]]);
  assert.deepEqual(drawn("function A() { const m = useMutation({ mutationFn }); return <B loading={other.m.isPending} />; }"), [["x.tsx A m", false]]);
  const hook = "function useIt() { return useMutation({ mutationFn }); }";
  assert.deepEqual(drawn(`${hook} function A() { const m = useIt(); return <B loading={m.isPending} />; }`), [["x.tsx useIt", true]]);
  assert.deepEqual(drawn(`${hook} function A() { const m = useIt(); return <B loading={m.isPending} />; } function C() { const n = useIt(); return <B onPress={n.mutate} />; }`), [["x.tsx useIt", false]], "every caller shows it");
  assert.deepEqual(drawn("function A() { const m = useMutation({ mutationFn }); return <B loading={m.isPending} />; } function C() { const m = useMutation({ mutationFn }); return <B onPress={m.mutate} />; }"), [["x.tsx A m", true], ["x.tsx C m", false]], "another function's mutation of the same name");
  const inner = (body: string) => `function A() { const m = useMutation({ mutationFn }); ${body} return <B onPress={() => m.mutate()} />; }`;
  for (const body of ["const Row = () => { const m = useQuery(q); return <B loading={m.isPending} />; };", "const Row = ({ m }) => <B loading={m.isPending} />;", "if (x) { const m = other; use(m.isPending); }", "// m.isPending\n", 'const s = "m.isPending";'])
    assert.deepEqual(drawn(inner(body)), [["x.tsx A m", false]], `not this mutation's: ${body}`);
  assert.deepEqual(drawn(inner("const Row = () => <B loading={m.isPending} />;")), [["x.tsx A m", true]], "a nested function reading this one");
  assert.deepEqual(drawn(inner("const Row = () => <B loading={m?.isPending} on={m.variables} />;")), [["x.tsx A m", true]]);
  assert.deepEqual(drawn(`${hook} ${inner("const Row = ({ m }) => <B loading={m.isPending} />;").replace("useMutation({ mutationFn })", "useIt()")}`), [["x.tsx useIt", false]], "a caller's too");
  const given = "function useIt() { const m = useMutation({ mutationFn }); return { query, m }; }";
  assert.deepEqual(drawn(`${given} function A() { const { m } = useIt(); return <B loading={m.isPending} />; }`), [["x.tsx useIt m", true]], "handed back in an object");
  assert.deepEqual(drawn(`${given} function A() { const { m } = useIt(); return <B onPress={m.mutate} />; }`), [["x.tsx useIt m", false]]);
  assert.deepEqual(clickWrites("x.tsx", 'const a = <SettingsSwitch label="On" value={v} disabled={save.isPending} />; const b = <SettingsSwitch label="Two" value={v} disabled={!can} />;').waiting, ['x.tsx SettingsSwitch "On"']);
});

test("a-click-draws-in-its-frame: every write a click starts is optimistic or shows it is pending", () => {
  const listed = [...Object.values(FINE).flat(), ...SILENT];
  assert.deepEqual(silent.filter(s => !listed.includes(s.where)).map(s => `client/${s.where} (line ${s.line})`), [],
    "draws nothing on the click: give it `optimistic` (client/toast-store.ts), or `useOptimisticSetting` for a setting, or show its isPending");
  assert.deepEqual(minus(listed, silent.map(s => s.where)), [], "listed, but it is gone or draws on the click now: take it off the list");
  assert.equal(new Set(listed).size, listed.length, "listed once");
});

test("a-click-draws-in-its-frame: no new setting control waits for its write", () => {
  const listed = [...NOT_WAITING, ...WAITING];
  assert.deepEqual(minus(waiting, listed), [], "this control is off until the server answers: write it through useOptimisticSetting and drop `disabled`");
  assert.deepEqual(minus(listed, waiting), [], "listed, but it no longer waits: take it off the list");
});
