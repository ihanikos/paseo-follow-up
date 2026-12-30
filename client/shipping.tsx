import { useRef, useState } from "react";
import { SettingsSkeleton } from "./settings-skeleton";
import { PagedRows } from "./paged-list";
import { View } from "react-native";
import { Text } from "./text";
import { useRoutedRpc as useRpc } from "./fleet";
import { SettingsAction, SettingsCard, SettingsSection, SettingsSelect, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import { prWorkflowRpc, setPrWorkflowRpc } from "../shared/contracts";
import {
  MERGE_METHOD_LABELS, MERGE_METHODS, REVIEW_MODE_LABELS, REVIEW_MODES, REVIEW_COMMENTS_LABELS, type ReviewComments, setReviewRules, PR_WORKFLOWS, PR_WORKFLOW_LABELS, commandName, reviewFixLabel, workflowName,
  type MergeMethod, type PrWorkflowSetting, type ReviewFix, type ReviewMode,
} from "../shared/pr-workflow";
import {
  repoWorkflowLine, ruleHint, setupValue, setupWrite, workflowLine, workflowSummary, type setPrWorkflowInputSchema,
  type PrWorkflowView, type RepoWorkflowView, type WorkflowView,
} from "../shared/workflows";
import { replyChoice, stepAllowed, STEP_SWITCHES } from "../shared/pr-steps";
import { Button, errorText, text, type Theme, SubmitScope } from "./kit";
import { Disclosure } from "./settings-shell";
import { readable } from "./theme";
import { Lined, MoreRow, OpenRow, RowsCard, SubBody, SubRow, SwitchRow } from "./settings-rows";
import { RepoAdd } from "./repo-add";
import { useOptimisticSetting } from "./optimistic-setting";
import type { SettingSpec } from "./setting-mutation";
import { shippingShown } from "./settings-shown";
import { reviewerSettingsKey } from "./reviewers";
import { overviewKey } from "./keys";
import { Field } from "./field";
import { useText } from "./i18n";
import { forgeOf } from "../shared/forge";
import { GRAPHITE_DEFAULT_LABEL, labelClashes, queueLineShown, queueSettingsLine, type MergeQueueSetting } from "../shared/merge-queue";

export const shippingKey = ["follow-up", "pr-workflow"];
type Write = z.input<typeof setPrWorkflowInputSchema>;

/** The section's info tip. Graphite is explained only on a machine where it's in play. */
export function shippingInfo(view: PrWorkflowView | undefined): string {
  const base = `${view?.logins.length ? `${ruleHint(view.logins)} ` : ""}Each repository ships with one workflow: how Follow-up checks and merges its PRs, who reviews them, and what agents do with review comments. Auto picks Graphite or GitHub per repository from what's set up on this machine.`;
  const graphite = !!view && (view.gt.installed || view.repos.some(r => r.effective === "graphite" || r.detected === "graphite"));
  return graphite ? `${base} It picks Graphite where the gt CLI is signed in and the repository is initialised, and only reads files to decide.` : base;
}

/** A repository's own options start where every row's do (client/settings-rows.tsx). */
const REPO_INSET = 40;
const ago = (at: number, now = Date.now()) => { const m = Math.round((now - at) / 60_000); return m < 1 ? "just now" : m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`; };

/** The review rules a view implies, set at once after a change so Needs you agrees before reviewer-settings is read again. */
function viewRules(v: PrWorkflowView) {
  const review = (id: string) => v.workflows.find(w => w.id === id)?.review ?? "team";
  const picked = v.repos.filter(r => r.workflowFrom === "repo");
  return { own: review(v.rule.own), other: review(v.rule.other), logins: v.logins, repos: Object.fromEntries(picked.map(r => [r.repo, r.review])), assigned: Object.fromEntries(picked.map(r => [r.repo, r.workflow])) };
}

/**
 * Settings → Pull requests → How they ship: the workflow your own repositories get, everyone else's, then only the
 * repositories set differently (a pick, a merge queue, a deploy check), with a search to add one, and
 * the workflows themselves in one fold. Invariant a-no-review-repo-never-asks-for-review-or-merge.
 */
export function ShippingSettings({ theme, compact }: { theme: Theme; compact: boolean }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const read = useRpc(prWorkflowRpc); const write = useRpc(setPrWorkflowRpc); const cache = useQueryClient(); const toast = useToast();
  const query = useQuery({ queryKey: shippingKey, queryFn: () => read({}), staleTime: 60_000 });
  const recheck = useMutation({ mutationFn: () => read({ refresh: true }), onSuccess: v => { cache.setQueryData(shippingKey, v); toast.show("Checked again", { variant: "success" }); }, onError: e => toast.error(errorText(e)) });
  // One known only from its pick leaves the answer once it is back on the rule: its row stays, on the rule, and a new
  // pick puts it back in the copy, so it shows in the click's frame like any other's.
  const seen = useRef<Record<string, RepoWorkflowView>>({}).current;
  const onRule = (v: PrWorkflowView, row: RepoWorkflowView) => shippingShown({ ...v, repos: [row] }, { repo: row.repo, workflow: null, mergeQueue: null }).repos;
  const saving: SettingSpec<PrWorkflowView, Write & { toast?: string }, PrWorkflowView> = {
    queryKey: shippingKey, write: (input: Write & { toast?: string }) => { const { toast: _, ...rest } = input; return write(rest); },
    apply: (v, i) => { const gone = i.repo && !v.repos.some(r => r.repo === i.repo) && seen[i.repo]; return shippingShown(gone ? { ...v, repos: [...v.repos, ...onRule(v, gone)] } : v, i); },
    onSuccess: (v, input) => { if (input.toast) toast.show(input.toast, { variant: "success" }); void cache.invalidateQueries({ queryKey: ["follow-up", "workspace"] });
      // Review lives in the reviewer-settings payload too, which Needs you reads: set it now, then fetch it again.
      // From the copy on screen, not this reply: an older one landing last must not put its rules back.
      setReviewRules(viewRules(cache.getQueryData<PrWorkflowView>(shippingKey) ?? v)); void cache.invalidateQueries({ queryKey: reviewerSettingsKey }); void cache.invalidateQueries({ queryKey: overviewKey }); },
  };
  // Adding or removing a workflow waits for the reply (the server names it, or moves its repositories), so it is a write of its own: another setting's change never ends its wait.
  const change = useOptimisticSetting(saving); const remake = useOptimisticSetting(saving);
  const data = query.data;
  const checked = query.dataUpdatedAt ? ago(query.dataUpdatedAt) : null;
  // A repository picked from the search stays in the list until the page closes, so it can be set right there.
  const [added, setAdded] = useState<readonly string[]>([]);
  const look = { theme, compact };
  const listed = (r: RepoWorkflowView) => r.workflowFrom === "repo" || queueLineShown(r) || !!r.deploy || added.includes(r.repo);
  for (const r of data?.repos ?? []) seen[r.repo] = r;
  const shown = Object.values(seen).flatMap(r => data!.repos.includes(r) ? listed(r) ? r : [] : added.includes(r.repo) ? onRule(data!, r) : []);
  return <SettingsSection title={tr("settings.shipping.title")} info={shippingInfo(data)}>
    {query.isPending && <SettingsSkeleton rows={2} control="select" c={c} label="Loading how PRs ship" />}
    {query.error && <SettingsCard><SettingsAction label="Couldn't load how PRs ship" hint={errorText(query.error)} actionLabel="Retry" onPress={() => void query.refetch()} /></SettingsCard>}
    {data && <RowsCard theme={theme}>
      <Lined {...look}><SettingsSelect<string> label="Your own repositories" hint={data.logins.length ? shipsWith(data, data.rule.own) : ruleHint(data.logins)} value={data.rule.own}
        options={data.workflows.map(w => ({ value: w.id, label: w.name }))}
        onValueChange={id => change.mutate({ rule: { own: id }, toast: `Your own repositories: ${nameOf(data, id)}` })} /></Lined>
      <Lined {...look}><SettingsSelect<string> label="Everyone else's" hint={shipsWith(data, data.rule.other)} value={data.rule.other}
        options={data.workflows.map(w => ({ value: w.id, label: w.name }))}
        onValueChange={id => change.mutate({ rule: { other: id }, toast: `Everyone else's repositories: ${nameOf(data, id)}` })} /></Lined>
      <PagedRows items={shown} theme={theme} compact={compact} noun="repositories" row={row => <RepoRow key={row.repo} row={row} view={data} theme={theme} compact={compact}
        change={(input, label) => { setAdded(old => [...old, row.repo]); change.mutate({ ...input, repo: row.repo, toast: `${row.repo}: ${label}` }); }} />} />
      <RepoAdd {...look} id="shipping.add" label={tr("settings.shipping.add")} repos={data.repos.filter(r => !listed(r)).map(r => r.repo)} onPick={repo => setAdded(old => [...old, repo])} />
      <MoreRow {...look} id="shipping.workflows" title={`${tr("settings.shipping.ways")} · ${data.workflows.map(w => w.name).join(", ")}`}>
        {data.workflows.map(w => <OpenRow {...look} key={w.id} id={`shipping.workflow.${w.id}`} title={w.name} line={workflowSummary(w)}>
          <WorkflowFields w={w} view={data} theme={theme} compact={compact} busy={remake.isPending} change={(input, label) => (input.define || input.delete ? remake : change).mutate({ ...input, toast: label })} />
        </OpenRow>)}
        <SubRow {...look} lead label={tr("settings.shipping.check")} hint={tr("settings.shipping.checkHint", { when: checked ?? "—" })}>
          <Button theme={theme} compact={compact} title="Check again" disabled={recheck.isPending} loading={recheck.isPending} onPress={() => recheck.mutate()} />
        </SubRow>
      </MoreRow>
    </RowsCard>}
    {data && signInWarning(data) && <Text accessibilityRole="alert" style={[t.meta, { color: c.statusWarning }]}>{signInWarning(data)}</Text>}
  </SettingsSection>;
}

/** What a repository gets from its workflow, in one line: "GitHub · squash · no review". */
const shipsWith = (view: PrWorkflowView, id: string) => { const w = view.workflows.find(x => x.id === id); return w ? workflowLine(w) : undefined; };
const RULE = "__rule";
const SET_QUEUE = "__queue";

/**
 * One repository's row: its workflow, and its Merge queue line only where there is something to say (a queue was
 * detected or the developer set one; invariant 829). Elsewhere the workflow select ends with "Set merge queue…",
 * which opens the same line, so a long list of repositories without queues stays one row each.
 */
function RepoRow({ row, view, theme, compact, change }: { row: RepoWorkflowView; view: PrWorkflowView; theme: Theme; compact: boolean; change: (input: { workflow?: string | null; mergeQueue?: MergeQueueSetting | null }, label: string) => void }) {
  const tr = useText();
  const [opened, setOpened] = useState(false);
  const github = forgeOf(row.repo) === "github";
  const queueShown = github && (opened || queueLineShown(row));
  return <Lined theme={theme} compact={compact}>
    <SettingsSelect<string> label={row.repo} hint={repoHint(row)} value={row.workflowFrom === "repo" ? row.workflow : RULE}
      options={[{ value: RULE, label: `By the rule · ${nameOf(view, row.workflowFrom === "own" ? view.rule.own : row.workflowFrom === "other" ? view.rule.other : ruleFor(view, row))}` }, ...view.workflows.map(w => ({ value: w.id, label: w.name })),
        ...(github && !queueShown ? [{ value: SET_QUEUE, label: tr("prs.queue.settings.open") }] : [])]}
      onValueChange={id => { if (id === SET_QUEUE) { setOpened(true); return; } change({ workflow: id === RULE ? null : id }, id === RULE ? "back to the rule" : nameOf(view, id)); }} />
    {queueShown && <QueueSelect row={row} theme={theme} compact={compact} onSave={(mergeQueue, label) => change({ mergeQueue }, label)} />}
  </Lined>;
}
const nameOf = (view: PrWorkflowView, id: string) => view.workflows.find(w => w.id === id)?.name ?? id;
/** The rule's workflow for a repository that picked its own: its owner decides which half of the rule. */
const ruleFor = (view: PrWorkflowView, row: RepoWorkflowView) => view.logins.includes(row.repo.split("/")[0]) ? view.rule.own : view.rule.other;
/** The repository's line: why it's on its workflow, what it ships with, and its deploy check when it has one. */
function repoHint(row: RepoWorkflowView): string {
  const deploy = row.deploy ? ` · deploy check in ${row.deploy.gcpProject}${row.deployFailing ? ` isn't working: ${row.deployFailing}` : ""}` : "";
  return `${repoWorkflowLine(row)}${deploy}`;
}

type Edit = (patch: Omit<NonNullable<Write["edit"]>, "workflow">, label: string) => void;

/**
 * What agents may do on the developer's own pull requests without asking (a-pr-step-needs-permission): one closed row
 * that says which are on, its switches inside. What No review brings is on and can't be turned off here. An older
 * host sends no `steps`, so nothing of this is drawn or written there.
 */
function StepRows({ w, view, theme, compact, edit }: { w: WorkflowView; view: PrWorkflowView; theme: Theme; compact: boolean; edit: Edit }) {
  const tr = useText(); const t = text(theme.colors, compact); const look = { theme, compact }, of = { ...look, w, edit };
  const on = STEP_SWITCHES.filter(s => stepAllowed(w, s));
  return <>
    <MoreRow {...look} sub id={`shipping.steps.${w.id}`} title={`${tr("settings.steps.title")}: ${on.map(s => tr(`settings.steps.${s === "labels" && !stepAllowed(w, "assignees") ? "labelsOnly" : s}Short`)).join(", ") || tr("settings.steps.nothing")}`}>
      <SubBody {...look}><Text style={t.meta}>{tr("settings.steps.hint")}</Text></SubBody>
      <StepSwitch {...of} step="ready" label={tr("settings.steps.ready")} hint={tr("settings.steps.readyHint")} />
      <StepSwitch {...of} step="reviewers" label={tr("settings.steps.reviewers")} hint={tr("settings.steps.reviewersHint")} />
      <StepSwitch {...of} step="comment" label={tr("settings.steps.comment")} />
      <StepSwitch {...of} step="labels" label={tr("settings.steps.labels")} hint={tr("settings.steps.labelsHint")} />
      <StepSwitch {...of} step="retarget" label={tr("settings.steps.retarget")} />
      <StepSwitch {...of} step="close" label={tr("settings.steps.close")} />
    </MoreRow>
    <SubBody {...look}><Text style={t.meta}>{tr("settings.steps.script")}</Text>
      {view.codexUnguarded && <Text style={[t.meta, { color: readable(theme.colors.statusWarning, theme.colors) }]}>{tr("settings.steps.codex")}</Text>}</SubBody>
  </>;
}

function StepSwitch({ step, label, hint, w, edit, theme, compact }: { step: typeof STEP_SWITCHES[number]; label: string; hint?: string; w: WorkflowView; edit: Edit; theme: Theme; compact: boolean }) {
  const tr = useText();
  // No review brings labels but not assignees, so there this switch is about assignees, and off leaves the labels as they came.
  const came = stepAllowed(w, step) && stepAllowed({ review: w.review }, step), labels = came && step === "labels";
  return <SwitchRow theme={theme} compact={compact} label={label} hint={came ? tr(labels ? "settings.steps.labelsNoReview" : "settings.steps.noReview") : hint} value={stepAllowed(w, step === "labels" ? "assignees" : step)} disabled={came && !labels}
    onChange={v => edit({ steps: { [step]: v ? "agent" : labels ? null : "ask" } }, `${label}: ${tr(v ? "settings.steps.alone" : "settings.steps.ask")}`)} />;
}

/** One workflow's settings, flat inside its fold, then Rename, Duplicate and Delete. */
function WorkflowFields({ w, view, theme, compact, busy, change }: { w: WorkflowView; view: PrWorkflowView; theme: Theme; compact: boolean; busy: boolean; change: (input: Write, label: string) => void }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const edit: Edit = (patch, label) => change({ edit: { workflow: w.id, ...patch } }, `${w.name}: ${label}`);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState(w.name);
  const taken = view.workflows.some(x => x.id !== w.id && x.name.toLowerCase() === name.trim().toLowerCase());
  const nameOk = !!name.trim() && name.trim().length <= 40 && !taken;
  const ruled = [view.rule.own === w.id ? "Your own repositories" : "", view.rule.other === w.id ? "Everyone else's" : ""].filter(Boolean);
  // Refuse up front, with the reason, what the server would refuse (invariant 8).
  const cantDelete = view.workflows.length === 1 ? "The last workflow stays: every repository needs one." : ruled.length ? `The rule uses it for ${ruled.join(" and ")}. Pick another there first.` : null;
  const sub = { theme, compact, sub: true };
  return <>
    <Lined {...sub}><SettingsSelect<PrWorkflowSetting> label="Ship with" hint={PR_WORKFLOW_LABELS[w.ship].hint} value={w.ship}
      options={PR_WORKFLOWS.map(s => ({ value: s, label: PR_WORKFLOW_LABELS[s].label }))}
      onValueChange={v => edit({ ship: v }, `ship with ${PR_WORKFLOW_LABELS[v].label}`)} /></Lined>
    {w.ship !== "graphite" && <Lined {...sub}><SettingsSelect<"default" | MergeMethod> label="Merge method"
      hint={tr("settings.hints.mergeMethod")}
      value={w.mergeMethod ?? "default"}
      options={[{ value: "default", label: "Repository default" }, ...MERGE_METHODS.map(m => ({ value: m, label: MERGE_METHOD_LABELS[m] }))]}
      onValueChange={v => edit({ mergeMethod: v === "default" ? null : v }, v === "default" ? "each repository's default merge method" : MERGE_METHOD_LABELS[v])} /></Lined>}
    <Lined {...sub}><SettingsSelect<ReviewMode> label="Review" hint={REVIEW_MODE_LABELS[w.review].hint} value={w.review}
      options={REVIEW_MODES.map(m => ({ value: m, label: REVIEW_MODE_LABELS[m].label }))}
      onValueChange={v => edit({ review: v }, REVIEW_MODE_LABELS[v].label.toLowerCase())} /></Lined>
    <Lined {...sub}><ReviewCommentsSelect w={w} onChange={edit} /></Lined>
    {w.reviewComments !== "off" && <Lined {...sub}><ReviewFixSelect label="Fix with" value={w.reviewFix} theme={theme} compact={compact}
      onSave={fix => edit({ reviewFix: fix }, `fix review comments with ${reviewFixLabel(fix)}`)} /></Lined>}
    {w.steps && <StepRows w={w} view={view} theme={theme} compact={compact} edit={edit} />}
    <Lined {...sub}>
    {naming ? <SubmitScope enabled={nameOk} onSubmit={() => { edit({ name: name.trim() }, `renamed to ${name.trim()}`); setNaming(false); }}
      style={compact ? { gap: 8, paddingHorizontal: 16, paddingVertical: 12 } : { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 10 }}>
      <Field accessibilityLabel={`Name for ${w.name}`} value={name} onChangeText={setName} maxLength={40} autoFocus placeholderTextColor={c.foregroundMuted}
        style={{ flex: compact ? undefined : 1, minWidth: 0, minHeight: compact ? 44 : 32, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderColor: name && !nameOk ? c.statusDanger : c.border, color: c.foreground, fontSize: compact ? 15 : 13, backgroundColor: c.surface0 }} />
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Button shortcut theme={theme} compact={compact} grow={compact} kind="primary" title="Save" disabled={!nameOk} onPress={() => { edit({ name: name.trim() }, `renamed to ${name.trim()}`); setNaming(false); }} />
        <Button theme={theme} compact={compact} grow={compact} kind={compact ? "secondary" : "ghost"} title="Cancel" onPress={() => { setName(w.name); setNaming(false); }} />
      </View>
    </SubmitScope> : <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingHorizontal: compact ? 16 : 14, paddingVertical: 10 }}>
      <Button theme={theme} compact={compact} grow={compact} title="Rename" onPress={() => { setName(w.name); setNaming(true); }} />
      <Button theme={theme} compact={compact} grow={compact} title="Duplicate" disabled={busy} onPress={() => change({ define: { from: w.id, name: `${w.name} copy` } }, `Added ${w.name} copy`)} />
      <Button theme={theme} compact={compact} grow={compact} kind="ghost" title="Delete" disabled={busy || !!cantDelete}
        onPress={() => change({ delete: { workflow: w.id } }, w.repos ? `Deleted ${w.name}. Its repositories went back to the rule.` : `Deleted ${w.name}`)} />
    </View>}
    {naming && taken && <Text style={[t.meta, { color: c.statusDanger, paddingHorizontal: compact ? 16 : 14, paddingBottom: 10 }]}>There is already a workflow with that name.</Text>}
    {!naming && cantDelete && view.workflows.length > 1 && <Text style={[t.meta, { paddingHorizontal: compact ? 16 : 14, paddingBottom: 10 }]}>{cantDelete}</Text>}
    </Lined>
  </>;
}
/** Only when a repository is on Graphite and the CLI can't merge for it; a missing gt is normal otherwise. */
function signInWarning(view: PrWorkflowView): string | null {
  if (!view.repos.some(r => r.effective === "graphite") || view.gt.installed && view.gt.signedIn) return null;
  return view.gt.installed ? "The Graphite CLI isn't signed in on this machine. Run gt auth, or merges in Graphite repositories will fail." : "A repository is set to Graphite, but the gt CLI isn't installed on this machine.";
}

/**
 * The Review comments row (shared/pr-workflow.ts REVIEW_COMMENTS): Fix and reply, fix and ask before replying, Fix only
 * (people write every GitHub comment) or Off. While nobody picked one, that stands first and names the saved command:
 * one answer covers replies with and without it. An older host keeps no such answer, so it has the three it knows.
 */
function ReviewCommentsSelect({ w, onChange }: { w: WorkflowView; onChange: Edit }) {
  const tr = useText();
  const is = w.steps ? replyChoice(w) : "agent", now = is === "off" || is === "agent" ? w.reviewComments : is, command = commandName(w.reviewFix);
  const label = (v: ReviewComments | "ask" | "open") => v === "ask" || v === "open" ? tr(`settings.steps.reply.${v}`) : REVIEW_COMMENTS_LABELS[v].label;
  return <SettingsSelect<ReviewComments | "ask" | "open"> label="Review comments" value={now}
    hint={now === "open" ? command ? tr("settings.steps.reply.openCommand", { command }) : tr("settings.steps.reply.openHint") : now === "ask" ? tr("settings.steps.reply.askHint") : REVIEW_COMMENTS_LABELS[now].hint}
    options={[...now === "open" ? ["open" as const] : [], "reply" as const, ...w.steps ? ["ask" as const] : [], "fix" as const, "off" as const].map(v => ({ value: v, label: label(v) }))}
    onValueChange={v => { if (v !== "open") onChange(v === "ask" || v === "reply" ? { reviewComments: "reply", ...(w.steps && { steps: { reply: v === "ask" ? "ask" : "agent" } }) } : { reviewComments: v }, `review comments: ${label(v)}`); }} />;
}

/**
 * Built-in steps or a skill/command name. Choosing "A skill or command" opens a one-line field with Save.
 */
function ReviewFixSelect({ label, value, theme, compact, onSave }: { label: string; value: ReviewFix; theme: Theme; compact: boolean; onSave: (fix: ReviewFix) => void }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(commandName(value) || "");
  const valid = /^\/?[\w:.-]{1,80}$/.test(draft.trim());
  const shown = editing ? "command" : value.kind;
  const hint = shown === "builtin" ? tr("settings.hints.reviewFixBuiltin") : value.kind === "command" && !editing ? `Agents run ${commandName(value)} for review comments.` : "The skill or slash command agents run for review comments, such as /fix-pr.";
  return <View>
    <SettingsSelect<"builtin" | "command"> label={label} hint={hint} value={shown}
      options={[{ value: "builtin", label: "Built-in steps" }, { value: "command", label: value.kind === "command" ? commandName(value)! : "A skill or command…" }]}
      onValueChange={next => { if (next === "command") { setEditing(true); return; } setEditing(false); onSave({ kind: "builtin" }); }} />
    {/* Phones: the field gets the full width and Save / Cancel split the row under it. */}
    {editing && <SubmitScope enabled={valid} onSubmit={() => { onSave({ kind: "command", command: draft.trim() }); setEditing(false); }} style={compact ? { gap: 8, paddingHorizontal: 16, paddingBottom: 12 } : { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingBottom: 12 }}>
      <Field accessibilityLabel="Skill or command for review comments" value={draft} onChangeText={setDraft} placeholder="/fix-pr" placeholderTextColor={c.foregroundMuted} autoCapitalize="none" autoCorrect={false} autoFocus
        style={{ flex: 1, minWidth: 0, minHeight: compact ? 44 : 32, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderColor: draft && !valid ? c.statusDanger : c.border, color: c.foreground, fontSize: compact ? 15 : 13, backgroundColor: c.surface0, fontFamily: "monospace", ...(compact ? { flex: undefined } : {}) }} />
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Button shortcut theme={theme} compact={compact} grow={compact} kind="primary" title="Save" disabled={!valid} onPress={() => { onSave({ kind: "command", command: draft.trim() }); setEditing(false); }} />
        <Button theme={theme} compact={compact} grow={compact} kind={compact ? "secondary" : "ghost"} title="Cancel" onPress={() => setEditing(false)} />
      </View>
    </SubmitScope>}
    {editing && draft !== "" && !valid && <Text style={[t.meta, { color: c.statusDanger, paddingHorizontal: compact ? 16 : 14, paddingBottom: 10 }]}>Use a name like /fix-pr: letters, digits, dashes, dots or colons.</Text>}
  </View>;
}

/**
 * A repository's merge queue (invariant 829): what Follow-up detected and how ("Graphite, label merge-queue · found its
 * label on GitHub"), and the developer's override when detection is wrong. Graphite's choice takes the label its queue
 * watches (Graphite → Settings → Merge queue → Merge queue label).
 */
function QueueSelect({ row, theme, compact, onSave }: { row: RepoWorkflowView; theme: Theme; compact: boolean; onSave: (setting: MergeQueueSetting | null, label: string) => void }) {
  const c = theme.colors; const t = text(c, compact); const tr = useText();
  const setting = row.queueSetting;
  const [editing, setEditing] = useState<"graphite" | "label" | "other" | null>(null);
  const [draft, setDraft] = useState(setting && "label" in setting ? setting.label : row.queue?.label ?? (row.queue?.kind === "other" ? "" : GRAPHITE_DEFAULT_LABEL));
  const [needsYou, setNeedsYou] = useState(row.queue?.needsYou ?? ""); const [fast, setFast] = useState(row.queue?.fast ?? "");
  const [every, setEvery] = useState(setting?.kind === "label" && !!setting.every);
  const [check, setCheck] = useState((setting?.kind === "label" || setting?.kind === "other" ? setting.check : undefined) ?? row.queue?.check ?? "");
  const named = (v: string) => /^\S(.{0,48}\S)?$/.test(v.trim());
  // One label can't mean two things: the queue would be joined, or asked for help, by the wrong one.
  const clashes = editing === "label" ? labelClashes([draft, needsYou, fast]) : [];
  const twice = (v: string) => clashes.includes(v.trim().toLowerCase());
  const valid = editing === "other" ? !!check.trim() : named(draft) && !clashes.length;
  const line = row.queue ? queueSettingsLine(row.queue, tr) : null;
  const hint = line ? `${line.text} · ${line.from}` : tr("prs.queue.settings.fromNone");
  const shown = editing ?? (setting ? setting.kind : "auto");
  const save = () => {
    const label = draft.trim();
    if (editing === "label") onSave({ kind: "label", label, ...(check.trim() ? { check: check.trim() } : {}), ...(needsYou.trim() ? { needsYou: needsYou.trim() } : {}), ...(fast.trim() ? { fast: fast.trim() } : {}), ...(every ? { every: true } : {}) }, tr(every ? "prs.queue.settings.byLabelEvery" : "prs.queue.settings.byLabel", { label }));
    else if (editing === "other") onSave({ kind: "other", check: check.trim() }, tr("prs.queue.settings.byCheck", { check: check.trim() }));
    else onSave({ kind: "graphite", label }, tr("prs.queue.settings.graphite", { label }));
    setEditing(null);
  };
  // A label queue has four fields, so each says what it is: filled in, its placeholder is gone.
  const field = (label: string, value: string, change: (v: string) => void, placeholder: string, o: { max: number; focus?: boolean; bad?: boolean }) => {
    const named = editing !== "graphite";
    const input = <Field accessibilityLabel={label} value={value} onChangeText={change} placeholder={placeholder} placeholderTextColor={c.foregroundMuted} autoCapitalize="none" autoCorrect={false} autoFocus={o.focus} maxLength={o.max}
      style={{ flex: compact || named ? undefined : 1, minWidth: 0, minHeight: compact ? 44 : 32, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderColor: o.bad ? c.statusDanger : c.border, color: c.foreground, fontSize: compact ? 15 : 13, backgroundColor: c.surface0 }} />;
    return named ? <View style={{ flex: compact ? undefined : 1, minWidth: 0, gap: 4 }}><Text style={t.meta}>{label}</Text>{input}</View> : input;
  };
  const buttons = <View style={{ flexDirection: "row", gap: 8 }}>
    <Button shortcut theme={theme} compact={compact} grow={compact} kind="primary" title={tr("prs.queue.settings.save")} disabled={!valid} onPress={save} />
    <Button theme={theme} compact={compact} grow={compact} kind={compact ? "secondary" : "ghost"} title={tr("prs.queue.settings.cancel")} onPress={() => setEditing(null)} />
  </View>;
  const pair = compact ? { gap: 8 } as const : { flexDirection: "row", alignItems: "center", gap: 8 } as const;
  // What GitHub says of the repository's labels, best first: a press fills the field; only Save sets it (invariant 1234).
  const suggest = (words: string, labels: readonly string[], value: string, pick: (l: string) => void) => {
    const left = labels.filter(l => l !== value.trim()); if (editing !== "label" || !left.length || words !== tr("prs.queue.settings.likely") && value.trim()) return null;
    return <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, paddingHorizontal: compact ? 16 : 14, paddingBottom: 12 }}>
      <Text style={t.meta}>{words}</Text>
      {left.map(l => <Button key={l} theme={theme} compact={compact} kind="secondary" title={l} onPress={() => pick(l)} />)}
    </View>;
  };
  return <View style={{ paddingLeft: compact ? 8 : REPO_INSET }}>
    <SettingsSelect<"auto" | "none" | "github" | "graphite" | "label" | "other"> label={tr("prs.queue.settings.title")} hint={hint} value={shown}
      options={[{ value: "auto" as const, label: tr("prs.queue.settings.auto") }, { value: "none" as const, label: tr("prs.queue.settings.pickNone") }, { value: "github" as const, label: tr("prs.queue.settings.pickGithub") },
        { value: "graphite" as const, label: setting?.kind === "graphite" ? `${tr("prs.queue.settings.pickGraphite")} · ${setting.label}` : tr("prs.queue.settings.pickGraphite") },
        { value: "label" as const, label: setting?.kind === "label" ? `${tr("prs.queue.settings.pickLabel")} · ${setting.label}` : tr("prs.queue.settings.pickLabel") },
        { value: "other" as const, label: tr("prs.queue.settings.pickStatus") }]}
      onValueChange={next => {
        if (next === "graphite" || next === "label" || next === "other") { setEditing(next); return; }
        setEditing(null);
        onSave(next === "auto" ? null : { kind: next }, next === "auto" ? tr("prs.queue.settings.auto") : next === "none" ? tr("prs.queue.settings.none") : tr("prs.queue.settings.github"));
      }} />
    {editing && <SubmitScope enabled={valid} onSubmit={save} style={{ gap: 8, paddingHorizontal: compact ? 16 : 14, paddingBottom: 12 }}>
      <View style={pair}>
        {editing === "other" ? field(tr("prs.queue.settings.check"), check, setCheck, tr("prs.queue.settings.checkNeeded"), { max: 100, focus: true }) : field(tr("prs.queue.settings.label"), draft, setDraft, editing === "label" ? tr("prs.queue.settings.mergeLabel") : tr("prs.queue.settings.labelHint"), { max: 50, focus: true, bad: !!draft && (!named(draft) || twice(draft)) })}
        {editing === "label" && field(tr("prs.queue.settings.check"), check, setCheck, tr("prs.queue.settings.checkHint"), { max: 100 })}
        {editing === "graphite" && buttons}
      </View>
      {editing === "label" && <View style={pair}>
        {field(tr("prs.queue.settings.needsYou"), needsYou, setNeedsYou, tr("prs.queue.settings.needsYouHint"), { max: 50, bad: twice(needsYou) })}
        {field(tr("prs.queue.settings.fast"), fast, setFast, tr("prs.queue.settings.fastHint"), { max: 50, bad: twice(fast) })}
      </View>}
      {!!clashes.length && <Text accessibilityLiveRegion="polite" style={[t.meta, { color: c.statusDanger }]}>{tr("prs.queue.settings.clash")}</Text>}
      {editing === "label" && <View style={{ marginHorizontal: compact ? -16 : -14 }}>
        <SettingsSelect<"top" | "every"> label={tr("prs.queue.settings.goesOn")} value={every ? "every" : "top"} onValueChange={v => setEvery(v === "every")}
          options={[{ value: "top", label: tr("prs.queue.settings.goesOnTop") }, { value: "every", label: tr("prs.queue.settings.goesOnEvery") }]} />
      </View>}
      {editing !== "graphite" && buttons}
    </SubmitScope>}
    {editing === "graphite" && <Text style={[t.meta, { paddingHorizontal: compact ? 16 : 14, paddingBottom: 10 }]}>{tr("prs.queue.settings.labelHint")}</Text>}
    {suggest(tr("prs.queue.settings.likely"), row.queueLabels ?? [], draft, setDraft)}
    {suggest(tr("prs.queue.settings.needsYou"), row.queueOthers?.needsYou ?? [], needsYou, setNeedsYou)}
    {suggest(tr("prs.queue.settings.fast"), row.queueOthers?.fast ?? [], fast, setFast)}
  </View>;
}

/**
 * Setup's "How do you ship PRs?" step: one row per repository with what Auto picked and why, and a select that writes
 * the same setting as Settings. Graphite is named only as an option, or on a repository that already ships with it.
 */
export function ShippingStep({ theme, compact }: { theme: Theme; compact: boolean }) {
  const c = theme.colors; const t = text(c, compact);
  const read = useRpc(prWorkflowRpc); const write = useRpc(setPrWorkflowRpc);
  const query = useQuery({ queryKey: shippingKey, queryFn: () => read({}), staleTime: 60_000 });
  const change = useOptimisticSetting({ queryKey: shippingKey, write: (input: Write) => write(input), apply: shippingShown });
  const later = <Text style={t.meta}>Change this later in Settings → Pull requests → How they ship.</Text>;
  if (query.isPending) return <SettingsSkeleton rows={2} control="none" c={c} label="Checking how your repositories ship PRs" />;
  if (query.error) return <Text accessibilityRole="alert" style={[t.meta, { color: c.statusDanger }]}>{errorText(query.error)}</Text>;
  const data = query.data!;
  if (!data.repos.length) return <View style={{ gap: 10 }}><Text style={t.body}>Follow-up works this out per repository when it sees the first PR.</Text>{later}</View>;
  const warning = signInWarning(data);
  // Graphite repositories first: they're the ones worth a look.
  const rows = [...data.repos].sort((a, b) => Number(b.effective === "graphite") - Number(a.effective === "graphite"));
  const uniform = rows.every(r => r.effective === "github" && r.inherits);
  const row = (r: RepoWorkflowView) => <SettingsSelect<PrWorkflowSetting> key={r.repo} label={r.repo} hint={r.reason} value={setupValue(data, r)}
    options={PR_WORKFLOWS.map(w => ({ value: w, label: w === "auto" ? `Auto (${workflowName(r.detected)})` : PR_WORKFLOW_LABELS[w].label }))}
    onValueChange={choice => change.mutate(setupWrite(data, r.repo, choice))} />;
  // Nothing to decide (every repository on GitHub by Auto): one row for the default, the repositories folded.
  if (uniform) return <View style={{ gap: 10 }}>
    <SettingsCard>
      <SettingsSelect<PrWorkflowSetting> label={`All ${rows.length} repositor${rows.length === 1 ? "y ships" : "ies ship"} with GitHub`} hint={rows[0].reason} value={data.default}
        options={PR_WORKFLOWS.map(w => ({ value: w, label: PR_WORKFLOW_LABELS[w].label }))}
        onValueChange={value => change.mutate({ default: value })} />
    </SettingsCard>
    <Disclosure id="setup.shipping.repos" title="Show repositories" summary={`${rows.length} on GitHub`} defaultOpen={false} theme={theme} compact={compact}>
      <PagedRows items={rows} theme={theme} compact={compact} noun="repositories" row={(r, i) => <View key={r.repo} style={{ borderTopWidth: i ? 1 : 0, borderTopColor: c.border }}>{row(r)}</View>} />
    </Disclosure>
    {later}
  </View>;
  return <View style={{ gap: 10 }}>
    <SettingsCard><PagedRows items={rows} theme={theme} compact={compact} noun="repositories" row={row} /></SettingsCard>
    {warning && <Text accessibilityRole="alert" style={[t.meta, { color: c.statusWarning }]}>{warning}</Text>}
    {later}
  </View>;
}
