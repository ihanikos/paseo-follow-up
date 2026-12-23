import { useState } from "react";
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
  MERGE_METHOD_LABELS, MERGE_METHODS, REVIEW_MODE_LABELS, REVIEW_MODES, REVIEW_COMMENTS, REVIEW_COMMENTS_LABELS, type ReviewComments, setReviewRules, PR_WORKFLOWS, PR_WORKFLOW_LABELS, commandName, reviewFixLabel, workflowName,
  type MergeMethod, type PrWorkflowSetting, type ReviewFix, type ReviewMode,
} from "../shared/pr-workflow";
import {
  repoWorkflowLine, reposShippingSummary, ruleHint, setupValue, setupWrite, workflowSummary, type setPrWorkflowInputSchema,
  type PrWorkflowView, type RepoWorkflowView, type WorkflowView,
} from "../shared/workflows";
import { Button, errorText, text, type Theme, SubmitScope } from "./kit";
import { Disclosure } from "./settings-shell";
import { useOptimisticSetting } from "./optimistic-setting";
import type { SettingSpec } from "./setting-mutation";
import { shippingShown } from "./settings-shown";
import { reviewerSettingsKey } from "./reviewers";
import { overviewKey } from "./keys";
import { Field } from "./field";
import { useText } from "./i18n";
import { forgeOf } from "../shared/forge";
import { GRAPHITE_DEFAULT_LABEL, queueLineShown, queueSettingsLine, type MergeQueueSetting } from "../shared/merge-queue";

export const shippingKey = ["follow-up", "pr-workflow"];
type Write = z.input<typeof setPrWorkflowInputSchema>;

/** The section's info tip. Graphite is explained only on a machine where it's in play. */
export function shippingInfo(view: PrWorkflowView | undefined): string {
  const base = "Each repository ships with one workflow: how Follow-up checks and merges its PRs, who reviews them, and what agents do with review comments. Auto picks Graphite or GitHub per repository from what's set up on this machine.";
  const graphite = !!view && (view.gt.installed || view.repos.some(r => r.effective === "graphite" || r.detected === "graphite"));
  return graphite ? `${base} It picks Graphite where the gt CLI is signed in and the repository is initialised, and only reads files to decide.` : base;
}

/** Where a nested fold's title starts (Disclosure: 36 in, 14 chevron, 8 gap) less a settings row's own 16 padding. */
const REPO_INSET = 36 + 14 + 8 - 16;
const ago = (at: number, now = Date.now()) => { const m = Math.round((now - at) / 60_000); return m < 1 ? "just now" : m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`; };

/** The review rules a view implies, set at once after a change so Needs you agrees before reviewer-settings is read again. */
function viewRules(v: PrWorkflowView) {
  const review = (id: string) => v.workflows.find(w => w.id === id)?.review ?? "team";
  const picked = v.repos.filter(r => r.workflowFrom === "repo");
  return { own: review(v.rule.own), other: review(v.rule.other), logins: v.logins, repos: Object.fromEntries(picked.map(r => [r.repo, r.review])), assigned: Object.fromEntries(picked.map(r => [r.repo, r.workflow])) };
}

/**
 * Settings → Pull requests → Shipping PRs: the workflows (one fold each), the rule that gives new repositories one, then
 * every repository with its workflow picker. Invariant a-no-review-repo-never-asks-for-review-or-merge.
 */
export function ShippingSettings({ theme, compact }: { theme: Theme; compact: boolean }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const read = useRpc(prWorkflowRpc); const write = useRpc(setPrWorkflowRpc); const cache = useQueryClient(); const toast = useToast();
  const query = useQuery({ queryKey: shippingKey, queryFn: () => read({}), staleTime: 60_000 });
  const recheck = useMutation({ mutationFn: () => read({ refresh: true }), onSuccess: v => { cache.setQueryData(shippingKey, v); toast.show("Checked again", { variant: "success" }); }, onError: e => toast.error(errorText(e)) });
  const saving: SettingSpec<PrWorkflowView, Write & { toast?: string }, PrWorkflowView> = {
    queryKey: shippingKey, write: (input: Write & { toast?: string }) => { const { toast: _, ...rest } = input; return write(rest); }, apply: shippingShown,
    onSuccess: (v, input) => { if (input.toast) toast.show(input.toast, { variant: "success" }); void cache.invalidateQueries({ queryKey: ["follow-up", "workspace"] });
      // Review lives in the reviewer-settings payload too, which Needs you reads: set it now, then fetch it again.
      // From the copy on screen, not this reply: an older one landing last must not put its rules back.
      setReviewRules(viewRules(cache.getQueryData<PrWorkflowView>(shippingKey) ?? v)); void cache.invalidateQueries({ queryKey: reviewerSettingsKey }); void cache.invalidateQueries({ queryKey: overviewKey }); },
  };
  // Adding or removing a workflow waits for the reply (the server names it, or moves its repositories), so it is a write of its own: another setting's change never ends its wait.
  const change = useOptimisticSetting(saving); const remake = useOptimisticSetting(saving);
  const data = query.data;
  const checked = query.dataUpdatedAt ? ago(query.dataUpdatedAt) : null;
  return <SettingsSection title="Shipping PRs" info={shippingInfo(data)}>
    {query.isPending && <SettingsSkeleton rows={1} control="select" c={c} label="Loading how PRs ship" />}
    {query.error && <SettingsCard><SettingsAction label="Couldn't load how PRs ship" hint={errorText(query.error)} actionLabel="Retry" onPress={() => void query.refetch()} /></SettingsCard>}
    {data && <>
      <Text style={[t.label, { marginTop: 4 }]}>Workflows</Text>
      <SettingsCard>
        {data.workflows.map((w, i) => <View key={w.id} style={{ borderTopWidth: i ? 1 : 0, borderTopColor: c.border }}>
          <Disclosure framed={false} id={`shipping.workflow.${w.id}`} title={w.name} summary={workflowSummary(w)} defaultOpen={false} theme={theme} compact={compact}>
            <WorkflowFields w={w} view={data} theme={theme} compact={compact} busy={remake.isPending} change={(input, label) => (input.define || input.delete ? remake : change).mutate({ ...input, toast: label })} />
          </Disclosure>
        </View>)}
      </SettingsCard>
      <Text style={[t.label, { marginTop: 8 }]}>Repositories with no pick</Text>
      <SettingsCard>
        <SettingsSelect<string> label="Your own repositories" hint={ruleHint(data.logins)} value={data.rule.own}
          options={data.workflows.map(w => ({ value: w.id, label: w.name }))}
          onValueChange={id => change.mutate({ rule: { own: id }, toast: `Your own repositories: ${nameOf(data, id)}` })} />
        <SettingsSelect<string> label="Other repositories" hint={tr("settings.hints.otherRepositories")} value={data.rule.other}
          options={data.workflows.map(w => ({ value: w.id, label: w.name }))}
          onValueChange={id => change.mutate({ rule: { other: id }, toast: `Other repositories: ${nameOf(data, id)}` })} />
      </SettingsCard>
      {signInWarning(data) && <Text accessibilityRole="alert" style={[t.meta, { color: c.statusWarning }]}>{signInWarning(data)}</Text>}
      {data.repos.length ? <Disclosure id="shipping.repos" title="Repositories" summary={reposShippingSummary(data.repos)}
        defaultOpen={data.repos.length <= 6} theme={theme} compact={compact}>
        <PagedRows items={data.repos} theme={theme} compact={compact} noun="repositories" row={(row, i) => <RepoRow key={row.repo} row={row} first={!i} view={data} theme={theme} compact={compact}
          change={(input, label) => change.mutate({ ...input, repo: row.repo, toast: `${row.repo}: ${label}` })} />} />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12, borderTopWidth: 1, borderTopColor: c.border, paddingHorizontal: compact ? 16 : 14, paddingVertical: 8 }}>
          <Text style={[t.meta, { flex: 1 }]}>{`${checked ? `Checked ${checked}` : "Not checked yet"} · looks at what's installed and how each repository is set up.`}</Text>
          <Button theme={theme} compact={compact} title="Check again" disabled={recheck.isPending} loading={recheck.isPending} onPress={() => recheck.mutate()} />
        </View>
      </Disclosure> : <Text style={t.meta}>Repositories show here once Follow-up sees a PR in them or a project with a GitHub remote.</Text>}
    </>}
  </SettingsSection>;
}

const RULE = "__rule";
const SET_QUEUE = "__queue";

/**
 * One repository's row: its workflow, and its Merge queue line only where there is something to say (a queue was
 * detected or the developer set one; invariant 829). Elsewhere the workflow select ends with "Set merge queue…",
 * which opens the same line, so a long list of repositories without queues stays one row each.
 */
function RepoRow({ row, first, view, theme, compact, change }: { row: RepoWorkflowView; first: boolean; view: PrWorkflowView; theme: Theme; compact: boolean; change: (input: { workflow?: string | null; mergeQueue?: MergeQueueSetting | null }, label: string) => void }) {
  const c = theme.colors; const tr = useText();
  const [opened, setOpened] = useState(false);
  const github = forgeOf(row.repo) === "github";
  const queueShown = github && (opened || queueLineShown(row));
  return <View style={{ borderTopWidth: first ? 0 : 1, borderTopColor: c.border }}>
    <SettingsSelect<string> label={row.repo} hint={repoHint(row)} value={row.workflowFrom === "repo" ? row.workflow : RULE}
      options={[{ value: RULE, label: `By the rule · ${nameOf(view, row.workflowFrom === "own" ? view.rule.own : row.workflowFrom === "other" ? view.rule.other : ruleFor(view, row))}` }, ...view.workflows.map(w => ({ value: w.id, label: w.name })),
        ...(github && !queueShown ? [{ value: SET_QUEUE, label: tr("prs.queue.settings.open") }] : [])]}
      onValueChange={id => { if (id === SET_QUEUE) { setOpened(true); return; } change({ workflow: id === RULE ? null : id }, id === RULE ? "back to the rule" : nameOf(view, id)); }} />
    {queueShown && <QueueSelect row={row} theme={theme} compact={compact} onSave={(mergeQueue, label) => change({ mergeQueue }, label)} />}
  </View>;
}
const nameOf = (view: PrWorkflowView, id: string) => view.workflows.find(w => w.id === id)?.name ?? id;
/** The rule's workflow for a repository that picked its own: its owner decides which half of the rule. */
const ruleFor = (view: PrWorkflowView, row: RepoWorkflowView) => view.logins.includes(row.repo.split("/")[0]) ? view.rule.own : view.rule.other;
/** The repository's line: why it's on its workflow, what it ships with, and its deploy check when it has one. */
function repoHint(row: RepoWorkflowView): string {
  const deploy = row.deploy ? ` · deploy check in ${row.deploy.gcpProject}` : "";
  return `${repoWorkflowLine(row)}${deploy}`;
}

/** One workflow's settings, flat inside its fold, then Rename, Duplicate and Delete. */
function WorkflowFields({ w, view, theme, compact, busy, change }: { w: WorkflowView; view: PrWorkflowView; theme: Theme; compact: boolean; busy: boolean; change: (input: Write, label: string) => void }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const edit = (patch: Omit<NonNullable<Write["edit"]>, "workflow">, label: string) => change({ edit: { workflow: w.id, ...patch } }, `${w.name}: ${label}`);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState(w.name);
  const taken = view.workflows.some(x => x.id !== w.id && x.name.toLowerCase() === name.trim().toLowerCase());
  const nameOk = !!name.trim() && name.trim().length <= 40 && !taken;
  const ruled = [view.rule.own === w.id ? "your own repositories" : "", view.rule.other === w.id ? "other repositories" : ""].filter(Boolean);
  // Refuse up front, with the reason, what the server would refuse (invariant 8).
  const cantDelete = view.workflows.length === 1 ? "The last workflow stays: every repository needs one." : ruled.length ? `The rule uses it for ${ruled.join(" and ")}. Pick another there first.` : null;
  const rule = <View style={{ height: 1, backgroundColor: c.border, marginLeft: 16 }} />;
  return <View style={{ paddingLeft: REPO_INSET, paddingBottom: 4 }}>
    <SettingsSelect<PrWorkflowSetting> label="Ship with" hint={PR_WORKFLOW_LABELS[w.ship].hint} value={w.ship}
      options={PR_WORKFLOWS.map(s => ({ value: s, label: PR_WORKFLOW_LABELS[s].label }))}
      onValueChange={v => edit({ ship: v }, `ship with ${PR_WORKFLOW_LABELS[v].label}`)} />
    {w.ship !== "graphite" && <View>{rule}<SettingsSelect<"default" | MergeMethod> label="Merge method"
      hint={tr("settings.hints.mergeMethod")}
      value={w.mergeMethod ?? "default"}
      options={[{ value: "default", label: "Repository default" }, ...MERGE_METHODS.map(m => ({ value: m, label: MERGE_METHOD_LABELS[m] }))]}
      onValueChange={v => edit({ mergeMethod: v === "default" ? null : v }, v === "default" ? "each repository's default merge method" : MERGE_METHOD_LABELS[v])} /></View>}
    <View>{rule}<SettingsSelect<ReviewMode> label="Review" hint={REVIEW_MODE_LABELS[w.review].hint} value={w.review}
      options={REVIEW_MODES.map(m => ({ value: m, label: REVIEW_MODE_LABELS[m].label }))}
      onValueChange={v => edit({ review: v }, REVIEW_MODE_LABELS[v].label.toLowerCase())} /></View>
    <View>{rule}<ReviewCommentsSelect value={w.reviewComments}
        onChange={v => { if (v) edit({ reviewComments: v }, `review comments: ${REVIEW_COMMENTS_LABELS[v].label}`); }} />
      {w.reviewComments !== "off" && <ReviewFixSelect label="Fix with" value={w.reviewFix} theme={theme} compact={compact}
        onSave={fix => { if (fix) edit({ reviewFix: fix }, `fix review comments with ${reviewFixLabel(fix)}`); }} />}</View>
    {rule}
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
  </View>;
}
/** Only when a repository is on Graphite and the CLI can't merge for it; a missing gt is normal otherwise. */
function signInWarning(view: PrWorkflowView): string | null {
  if (!view.repos.some(r => r.effective === "graphite") || view.gt.installed && view.gt.signedIn) return null;
  return view.gt.installed ? "The Graphite CLI isn't signed in on this machine. Run gt auth, or merges in Graphite repositories will fail." : "A repository is set to Graphite, but the gt CLI isn't installed on this machine.";
}

/**
 * The Review comments row (shared/pr-workflow.ts REVIEW_COMMENTS): Fix and reply, Fix only (people write every GitHub
 * comment) or Off. First, since it's the choice people come for; "Fix with" (the command) follows it unless it's Off.
 * `inherited`: a repository's row.
 */
function ReviewCommentsSelect({ value, inherited, onChange }: { value: ReviewComments | null; inherited?: ReviewComments; onChange: (v: ReviewComments | null) => void }) {
  const shown = value ?? (inherited ? "inherit" : "reply");
  const hint = shown === "inherit" ? `Uses the default: ${REVIEW_COMMENTS_LABELS[inherited!].label}. ${REVIEW_COMMENTS_LABELS[inherited!].hint}` : REVIEW_COMMENTS_LABELS[shown].hint;
  return <SettingsSelect<"inherit" | ReviewComments> label="Review comments" hint={hint} value={shown}
    options={[...(inherited ? [{ value: "inherit" as const, label: `Default · ${REVIEW_COMMENTS_LABELS[inherited].label}` }] : []), ...REVIEW_COMMENTS.map(v => ({ value: v, label: REVIEW_COMMENTS_LABELS[v].label }))]}
    onValueChange={next => onChange(next === "inherit" ? null : next)} />;
}

/**
 * Built-in steps or a skill/command name. Choosing "A skill or command" opens a one-line field with Save; an
 * inherited row (`inherited` set) adds "Same as default".
 */
function ReviewFixSelect({ label, value, inherited, theme, compact, onSave }: { label: string; value: ReviewFix | null; inherited?: ReviewFix; theme: Theme; compact: boolean; onSave: (fix: ReviewFix | null) => void }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const current = value ? value.kind : inherited ? "inherit" : "builtin";
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value && commandName(value) || "");
  const valid = /^\/?[\w:.-]{1,80}$/.test(draft.trim());
  const shown = editing ? "command" : current;
  const hint = shown === "inherit" ? `Uses the default: ${reviewFixLabel(inherited!)}.` : shown === "builtin" ? tr("settings.hints.reviewFixBuiltin") : value?.kind === "command" && !editing ? `Agents run ${commandName(value)} for review comments.` : "The skill or slash command agents run for review comments, such as /fix-pr.";
  return <View>
    <SettingsSelect<"inherit" | "builtin" | "command"> label={label} hint={hint} value={shown}
      options={[...(inherited ? [{ value: "inherit" as const, label: `Default · ${reviewFixLabel(inherited)}` }] : []), { value: "builtin" as const, label: "Built-in steps" }, { value: "command" as const, label: value?.kind === "command" ? commandName(value)! : "A skill or command…" }]}
      onValueChange={next => { if (next === "command") { setEditing(true); return; } setEditing(false); onSave(next === "inherit" ? null : { kind: "builtin" }); }} />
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
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(setting?.kind === "graphite" ? setting.label : row.queue?.label ?? GRAPHITE_DEFAULT_LABEL);
  const valid = /^\S(.{0,48}\S)?$/.test(draft.trim());
  const line = row.queue ? queueSettingsLine(row.queue, tr) : null;
  const hint = line ? `${line.text} · ${line.from}` : tr("prs.queue.settings.fromNone");
  const shown = editing ? "graphite" : setting ? setting.kind : "auto";
  const save = () => { onSave({ kind: "graphite", label: draft.trim() }, tr("prs.queue.settings.graphite", { label: draft.trim() })); setEditing(false); };
  return <View style={{ paddingLeft: REPO_INSET }}>
    <SettingsSelect<"auto" | "none" | "github" | "graphite"> label={tr("prs.queue.settings.title")} hint={hint} value={shown}
      options={[{ value: "auto" as const, label: tr("prs.queue.settings.auto") }, { value: "none" as const, label: tr("prs.queue.settings.pickNone") }, { value: "github" as const, label: tr("prs.queue.settings.pickGithub") },
        { value: "graphite" as const, label: setting?.kind === "graphite" ? `${tr("prs.queue.settings.pickGraphite")} · ${setting.label}` : tr("prs.queue.settings.pickGraphite") }]}
      onValueChange={next => {
        if (next === "graphite") { setEditing(true); return; }
        setEditing(false);
        onSave(next === "auto" ? null : { kind: next }, next === "auto" ? tr("prs.queue.settings.auto") : next === "none" ? tr("prs.queue.settings.none") : tr("prs.queue.settings.github"));
      }} />
    {editing && <SubmitScope enabled={valid} onSubmit={save} style={compact ? { gap: 8, paddingHorizontal: 16, paddingBottom: 12 } : { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingBottom: 12 }}>
      <Field accessibilityLabel={tr("prs.queue.settings.label")} value={draft} onChangeText={setDraft} placeholder={tr("prs.queue.settings.labelHint")} placeholderTextColor={c.foregroundMuted} autoCapitalize="none" autoCorrect={false} autoFocus maxLength={50}
        style={{ flex: 1, minWidth: 0, minHeight: compact ? 44 : 32, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderColor: draft && !valid ? c.statusDanger : c.border, color: c.foreground, fontSize: compact ? 15 : 13, backgroundColor: c.surface0, ...(compact ? { flex: undefined } : {}) }} />
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Button shortcut theme={theme} compact={compact} grow={compact} kind="primary" title={tr("prs.queue.settings.save")} disabled={!valid} onPress={save} />
        <Button theme={theme} compact={compact} grow={compact} kind={compact ? "secondary" : "ghost"} title={tr("prs.queue.settings.cancel")} onPress={() => setEditing(false)} />
      </View>
    </SubmitScope>}
    {editing && <Text style={[t.meta, { paddingHorizontal: compact ? 16 : 14, paddingBottom: 10 }]}>{tr("prs.queue.settings.labelHint")}</Text>}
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
  const later = <Text style={t.meta}>Change this later in Settings → Pull requests → Shipping PRs.</Text>;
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
