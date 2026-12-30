import { SettingsSkeleton } from "./settings-skeleton";
import { useText } from "./i18n";
import { FeatureSwitch, useFeatureOn } from "./features";
import { AddRow, Lined, MoreRow, OpenRow, Row, RowsCard, SettingsSection, SubBody, SubRow } from "./settings-rows";
import { RepoAdd } from "./repo-add";
import { useRef, useState } from "react";
import { PagedRows } from "./paged-list";
import { View } from "react-native";
import { useRoutedRpc as useRpc } from "./fleet";
import { Icon, SettingsAction, SettingsCard, SettingsSelect, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Text } from "./text";
import { Button, IconButton, SubmitScope, Switch, errorText, type Theme } from "./kit";
import { focusRing } from "./action-row";
import { isMac } from "../shared/search-key";
import { dispatchActionsRpc, dispatchSettingsRpc, setDispatchActionsRpc, setDispatchSettingsRpc } from "../shared/contracts";
import type { z } from "zod";
import type { DispatchAction, actionChangeSchema, settingsChangeSchema } from "../shared/dispatch";
import { ACTION_KEYS, actionKeyLabel } from "../shared/new-view";
import { actionRows, dropPlace, learnedTeams, projectLabels, teamKey, type ActionRowModel, type SettingsView } from "../shared/new-settings";
import { NEW_NAME, NEW_OF, NEW_WORK } from "../shared/new-name";
import { Field } from "./field";

export const newActionsKey = ["follow-up", "dispatch-actions"];
export const newSettingsKey = ["follow-up", "dispatch-settings"];
type ActionsView = { actions: DispatchAction[]; edited: boolean };
type ActionChange = z.infer<typeof actionChangeSchema>;
type SettingsChange = z.infer<typeof settingsChangeSchema>;
const PICK = "__pick";
const RESET_ALL = "__reset-all";

/**
 * Settings → Dispatch (docs/dispatch.md#settings): its one switch (invariant 242) and, while it is on, the actions it
 * offers in their order, where work goes and the branch new work starts from. Read when the tab opens, never polled;
 * every change goes through the RPCs the agent tools run (set_dispatch_actions, set_dispatch_settings).
 */
export function NewWorkCategory({ theme, compact }: { theme: Theme; compact: boolean }) {
  const look = { theme, compact }; const on = useFeatureOn("dispatch");
  return <>
    <RowsCard theme={theme}><FeatureSwitch id="dispatch" look={{ ...look, lead: true }} /></RowsCard>
    {on && <><ActionsSection {...look} /><WhereSection {...look} /><BasesSection {...look} /></>}
  </>;
}

function useActions() {
  const read = useRpc(dispatchActionsRpc);
  return useQuery({ queryKey: newActionsKey, queryFn: async () => await read({}) as ActionsView, staleTime: 30_000 });
}
function useNewSettings() {
  const read = useRpc(dispatchSettingsRpc);
  return useQuery({ queryKey: newSettingsKey, queryFn: async () => await read({}) as SettingsView, staleTime: 30_000 });
}

function ActionsSection({ theme, compact }: { theme: Theme; compact: boolean }) {
  const tr = useText();
  const c = theme.colors;
  const query = useActions();
  const write = useRpc(setDispatchActionsRpc); const cache = useQueryClient(); const toast = useToast();
  const change = useMutation({
    mutationFn: async (change: ActionChange) => await write({ change }),
    onSuccess: (value, change) => cache.setQueryData<ActionsView>(newActionsKey, { actions: value.actions as DispatchAction[], edited: change.op !== "reset-all" }),
    onError: error => toast.error(errorText(error)),
  });
  // The keys only where the rows show them.
  const info = compact ? tr("settings.actions.whatOffersForAnIssueALink", { dispatch: NEW_NAME })
    : `${tr("settings.actions.whatOffersForAnIssueALink", { dispatch: NEW_NAME })} ${tr("settings.actions.itsKeys", { first: actionKeyLabel(ACTION_KEYS[0]!, isMac()), second: actionKeyLabel(ACTION_KEYS[1]!, isMac()), third: actionKeyLabel(ACTION_KEYS[2]!, isMac()) })}`;
  const rows = query.data ? actionRows(query.data.actions) : [];
  const shown = rows.filter(r => !r.hidden), hidden = rows.filter(r => r.hidden);
  /** A place among the shown ones, as the whole list's: hidden ones keep theirs between them. */
  const placeOf = (i: number) => shown[i] ? rows.indexOf(shown[i]!) : null;
  /** Each row's height as it is drawn now, open or closed. */
  const heights = useRef<Record<string, number>>({});
  const drop = (at: number, by: number) => { const all = shown.map(r => heights.current[r.id] ?? 0), to = dropPlace(all, at, by); if (to !== at && all.every(Boolean)) change.mutate({ op: "move", id: shown[at]!.id, to: placeOf(to)! }); };
  const [confirm, setConfirm] = useState<string | null>(null);
  const added = query.data?.actions.filter(a => !a.builtin).length ?? 0;
  const look = { theme, compact };
  const view = (row: ActionRowModel, i: number) => <ActionRowView key={row.id} {...look} row={row} at={i} count={shown.length} up={i > 0 ? placeOf(i - 1) : null} down={i >= 0 ? placeOf(i + 1) : null} busy={change.isPending}
    confirming={confirm === row.id} onConfirm={v => setConfirm(v ? row.id : null)} drop={by => drop(i, by)} measured={h => { heights.current[row.id] = h; }} onChange={op => { setConfirm(null); change.mutate(op); }} />;
  return <SettingsSection title={tr("settings.actions.actions")} info={info} theme={theme} compact={compact}>
    {query.isPending && <SettingsSkeleton rows={2} control="none" c={c} label={tr("settings.actions.loadingActions", { dispatchPossessive: NEW_OF })} />}
    {query.error && <SettingsCard><SettingsAction label={tr("settings.actions.couldnTLoadActions", { dispatchPossessive: NEW_OF })} hint={errorText(query.error)} actionLabel={tr("settings.actions.retry")} onPress={() => void query.refetch()} /></SettingsCard>}
    {query.data && <RowsCard theme={theme}>
      {shown.map((row, i) => view(row, i))}
      {hidden.length > 0 && <MoreRow {...look} id="dispatch.hidden" title={tr("settings.actions.hiddenOnes", { count: hidden.length, names: hidden.map(r => r.name).join(", ") })}>{hidden.map(row => view(row, -1))}</MoreRow>}
      {/* Reset all removes added actions, so it asks in place first, like Delete. */}
      {query.data.edited && <SubRow {...look} lead label={tr("settings.actions.resetAllToBuiltIn")} hint={added ? tr("settings.actions.resetEffect", { count: added }) : tr("settings.actions.restoresTheBuiltInOrderAndText2")}>
        {confirm === RESET_ALL
          ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Button {...look} kind="ghost" title={tr("settings.actions.keepThem")} onPress={() => setConfirm(null)} />
            <Button {...look} kind="danger" title={added ? tr("settings.actions.resetAndRemoveAdded", { added: added }) : tr("settings.actions.resetAll")} disabled={change.isPending} onPress={() => { setConfirm(null); change.mutate({ op: "reset-all" }); }} />
          </View>
          : <Button {...look} title={tr("settings.actions.resetAll")} disabled={change.isPending} onPress={() => setConfirm(RESET_ALL)} />}
      </SubRow>}
    </RowsCard>}
  </SettingsSection>;
}

/** One action. Its handle drags it on a computer (the arrow keys move it too); it opens to Move up, Move down, Reset and Delete, for a phone and a keyboard. */
function ActionRowView({ row, up, down, at, count, theme, compact, busy, confirming, onConfirm, onChange, drop, measured }: {
  row: ActionRowModel; /** Where one step up and down puts it; null at an end, and for a hidden one. */ up: number | null; down: number | null; at: number; count: number; theme: Theme; compact: boolean; busy: boolean; confirming: boolean;
  onConfirm: (v: boolean) => void; onChange: (change: ActionChange) => void; /** Let go this far from its place. */ drop: (by: number) => void; measured: (height: number) => void;
}) {
  const tr = useText(); const look = { theme, compact };
  const c = theme.colors;
  const alt = isMac() ? tr("settings.actions.option") : tr("settings.actions.alt");
  const spoken = (tag: string) => tag === "⌘↵" ? tr("settings.actions.enterIn", { modifier: isMac() ? tr("settings.actions.command") : tr("settings.actions.control"), dispatch: NEW_NAME }) : tag === "⌥↵" ? tr("settings.actions.enterIn", { modifier: alt, dispatch: NEW_NAME }) : tag === "⌥⇧↵" ? tr("settings.actions.shiftEnterIn", { modifier: alt, dispatch: NEW_NAME }) : tag;
  const step = (to: number | null) => { if (to !== null && !busy) onChange({ op: "move", id: row.id, to }); };
  const [by, setBy] = useState(0);
  return <View onLayout={e => measured(e.nativeEvent.layout.height)} style={by ? { transform: [{ translateY: by }], zIndex: 1, backgroundColor: c.surface2 } : undefined}>
    <OpenRow {...look} id={`action.${row.id}`} title={row.name} mark={<Icon name={row.icon} size={15} color={c.foreground} />}
      line={[row.description, compact ? row.scope : null, row.origin].filter(Boolean).join(" · ")} closed={at < 0 && !row.canReset && !row.canDelete}
      controls={<>
        {!compact && [row.key, row.scope].map(tag => tag && <View key={tag} accessible accessibilityLabel={spoken(tag)} style={{ borderRadius: 4, backgroundColor: c.surface2, paddingHorizontal: 6, paddingVertical: 2 }}>
          <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{tag === row.key ? actionKeyLabel(row.key, isMac()) : tag}</Text>
        </View>)}
        {!compact && at >= 0 && count > 1 && <DragHandle theme={theme} label={tr("settings.actions.drag", { action: row.name })} step={d => step(d < 0 ? up : down)}
          drag={y => setBy(y)} drop={y => { setBy(0); if (!busy) drop(y); }} />}
        <Switch {...look} label="" accessibilityLabel={tr("settings.actions.showIn", { action: row.name, dispatch: NEW_NAME })} value={!row.hidden} disabled={busy} onChange={on => onChange({ op: "hide", id: row.id, hidden: !on })} />
      </>}>
      <SubBody {...look}><View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {confirming ? <>
          <Button {...look} kind="danger" title={tr("settings.actions.deleteNamedAction", { action: row.name })} disabled={busy} onPress={() => onChange({ op: "delete", id: row.id })} />
          <Button {...look} kind="ghost" title={tr("settings.actions.keepIt")} onPress={() => onConfirm(false)} />
        </> : <>
          {at >= 0 && <Button {...look} icon="ArrowUp" title={tr("settings.actions.up")} accessibilityLabel={tr("settings.actions.moveUp", { action: row.name })} disabled={busy || up === null} onPress={() => step(up)} />}
          {at >= 0 && <Button {...look} icon="ArrowDown" title={tr("settings.actions.down")} accessibilityLabel={tr("settings.actions.moveDown", { action: row.name })} disabled={busy || down === null} onPress={() => step(down)} />}
          {row.canReset && <Button {...look} icon="RotateCcw" title={tr("settings.actions.resetToBuiltIn")} disabled={busy} onPress={() => onChange({ op: "reset", id: row.id })} />}
          {row.canDelete && <Button {...look} icon="Trash2" title={tr("settings.actions.deleteAction")} disabled={busy} onPress={() => onConfirm(true)} />}
        </>}
      </View></SubBody>
    </OpenRow>
  </View>;
}

/** Six dots to drag a row by, on a pointer screen. Its own pointer capture, so the page never scrolls or selects under it. */
function DragHandle({ theme, label, step, drag, drop }: { theme: Theme; label: string; step: (d: -1 | 1) => void; drag: (y: number) => void; drop: (y: number) => void }) {
  const from = useRef<number | null>(null);
  const end = (y: number | null) => { const at = from.current; from.current = null; if (at !== null) drop(y === null ? 0 : y - at); };
  type P = { pointerId: number; clientY: number; button: number; preventDefault(): void; currentTarget: { setPointerCapture?(id: number): void } };
  const web = {
    tabIndex: 0,
    onPointerDown: (e: P) => { if (e.button) return; e.preventDefault(); from.current = e.clientY; e.currentTarget.setPointerCapture?.(e.pointerId); },
    onPointerMove: (e: P) => { if (from.current !== null) drag(e.clientY - from.current); },
    onPointerUp: (e: P) => end(e.clientY), onPointerCancel: () => end(null),
    onKeyDown: (e: { key: string; preventDefault(): void }) => { if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return; e.preventDefault(); step(e.key === "ArrowUp" ? -1 : 1); },
  };
  return <View {...(web as object)} accessible accessibilityRole="button" accessibilityLabel={label} style={{ width: 24, height: 28, alignItems: "center", justifyContent: "center", ...({ cursor: "grab", touchAction: "none" } as object) }}>
    <Icon name="GripVertical" size={14} color={theme.colors.foregroundMuted} />
  </View>;
}

function useSettingsChange() {
  const write = useRpc(setDispatchSettingsRpc); const cache = useQueryClient(); const toast = useToast();
  return useMutation({
    mutationFn: async (change: SettingsChange) => await write(change) as SettingsView,
    onSuccess: value => cache.setQueryData(newSettingsKey, value),
    onError: error => toast.error(errorText(error)),
  });
}

/** Where work goes: a team's rule wins over what its past work learned; the no-team rule covers everything else. */
function WhereSection({ theme, compact }: { theme: Theme; compact: boolean }) {
  const tr = useText();
  const c = theme.colors;
  const query = useNewSettings(); const change = useSettingsChange();
  const [team, setTeam] = useState(""); const [project, setProject] = useState(PICK);
  const [removing, setRemoving] = useState<string | null>(null);
  const view = query.data;
  const info = tr("settings.routing.whichProjectStartsAnIssueSWork", { dispatch: NEW_NAME });
  const projectOptions = (view?.projects ?? []).map(p => ({ value: p.id, label: p.name }));
  const key = teamKey(team);
  // The fields clear only once the rule is saved: a failed save keeps what was typed.
  const add = (done: () => void) => change.mutate({ rules: { [key]: project } }, { onSuccess: () => { setTeam(""); setProject(PICK); done(); } });
  const look = { theme, compact };
  return <SettingsSection title={tr("settings.routing.whereWorkGoes")} info={info} theme={theme} compact={compact}>
    {query.isPending && <SettingsSkeleton rows={2} control="select" c={c} label={tr("settings.routing.loadingWhereStartsWork", { dispatch: NEW_NAME })} />}
    {query.error && <SettingsCard><SettingsAction label={tr("settings.routing.couldnTLoadRules", { dispatchPossessive: NEW_OF })} hint={errorText(query.error)} actionLabel={tr("settings.routing.retry")} onPress={() => void query.refetch()} /></SettingsCard>}
    {view && <RowsCard theme={theme}>
      <PagedRows items={view.rules} theme={theme} compact={compact} noun="rules" row={rule => <Lined {...look} key={rule.team}>
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <View style={{ flex: 1, minWidth: 0 }}><SettingsSelect label={tr("settings.routing.issues", { team: rule.team })} hint={rule.project ? undefined : tr("settings.routing.thatProjectIsGonePickAnotherOr")}
            value={rule.project ? rule.projectId : PICK} disabled={change.isPending}
            options={[...(rule.project ? [] : [{ value: PICK, label: tr("settings.routing.pickAProject") }]), ...projectOptions]}
            onValueChange={v => v !== PICK && change.mutate({ rules: { [rule.team]: v } })} /></View>
          {/* Removing is its own control, asked twice in place; never an option hidden in the project list. */}
          <View style={{ paddingRight: 10 }}><IconButton {...look} icon="Trash2" label={tr("settings.routing.removeSRule", { team: rule.team })} disabled={change.isPending} onPress={() => setRemoving(removing === rule.team ? null : rule.team)} /></View>
        </View>
        {removing === rule.team && <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, paddingHorizontal: 12, paddingBottom: 10 }}>
          <Button {...look} kind="ghost" title={tr("settings.routing.keep")} onPress={() => setRemoving(null)} />
          <Button {...look} kind="danger" title={tr("settings.routing.removeSRule", { team: rule.team })} disabled={change.isPending} onPress={() => { setRemoving(null); change.mutate({ rules: { [rule.team]: null } }); }} />
        </View>}
      </Lined>} />
      <PagedRows items={learnedTeams(view)} theme={theme} compact={compact} noun="teams" row={l => <SubRow {...look} key={l.team} lead label={tr("settings.routing.issues", { team: l.team })} hint={tr("settings.routing.learned", { count: l.count, project: l.project })}>
        <Button {...look} title={tr("settings.routing.makeItARule")} disabled={change.isPending} onPress={() => change.mutate({ rules: { [l.team]: l.projectId } })} />
      </SubRow>} />
      <Lined {...look}><SettingsSelect label={tr("settings.routing.everythingElse")} value={view.noTeam} disabled={change.isPending}
        options={[{ value: "last", label: tr("settings.routing.theProjectYouUsedLast") }, { value: "ask", label: tr("settings.routing.askWhichProject") }]} onValueChange={noTeam => change.mutate({ noTeam })} /></Lined>
      <AddRow {...look} id="dispatch.team" label={tr("settings.routing.aLinearTeam")}>{done => <>
        <SubRow {...look} label={tr("settings.routing.addARule")} hint={tr("settings.routing.aLinearTeamSKeyLikeACME")}>
          <TeamInput theme={theme} compact={compact} value={team} onChange={setTeam} />
        </SubRow>
        <Lined {...look} sub><SettingsSelect label={tr("settings.routing.itsProject")} value={project} options={[{ value: PICK, label: tr("settings.routing.pickAProject") }, ...projectOptions]} onValueChange={setProject} /></Lined>
        <SubBody {...look}><View style={{ flexDirection: "row" }}><Button {...look} kind="primary" title={tr("settings.routing.addRule")} disabled={!key || project === PICK || change.isPending} onPress={() => add(done)} /></View></SubBody>
      </>}</AddRow>
    </RowsCard>}
  </SettingsSection>;
}

function TeamInput({ theme, compact, value, onChange }: { theme: Theme; compact: boolean; value: string; onChange: (v: string) => void }) {
  const tr = useText();
  const c = theme.colors; const [focused, setFocused] = useState(false);
  return <Field value={value} onChangeText={onChange} placeholder={tr("settings.routing.teamKey")} placeholderTextColor={c.foregroundMuted} accessibilityLabel={tr("settings.routing.teamKey")} autoCapitalize="characters" autoCorrect={false}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    style={{ minWidth: 120, minHeight: compact ? 44 : 32, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: focused ? c.accent : c.border, color: c.foreground, backgroundColor: c.surface0, fontSize: compact ? 15 : 13, ...focusRing(c, false) }} />;
}

/** The base a new worktree starts from, per project; empty is the repository's default branch. */
function BasesSection({ theme, compact }: { theme: Theme; compact: boolean }) {
  const tr = useText();
  // A project picked here, or one whose branch was just cleared, stays until the page closes, so a branch can be typed.
  const [added, setAdded] = useState<readonly string[]>([]);
  const query = useNewSettings(); const change = useSettingsChange();
  const view = query.data;
  if (!view) return null;
  const look = { theme, compact };
  const baseOf = (id: string) => view.bases.find(b => b.projectId === id)?.base ?? "";
  const worktrees = view.projects.filter(p => p.worktree);
  const labels = projectLabels(worktrees), called = (p: (typeof worktrees)[number]) => labels.get(p.id)!;
  const own = worktrees.filter(p => baseOf(p.id) || added.includes(p.id));
  return <SettingsSection title={tr("settings.bases.bases")} info={tr("settings.bases.theBranchANewWorktreeStartsFrom")} theme={theme} compact={compact}>
    <RowsCard theme={theme}>
      <PagedRows items={own} theme={theme} compact={compact} noun="projects" row={p => <BaseRow key={p.id} theme={theme} compact={compact} name={called(p)} saved={baseOf(p.id)} busy={change.isPending}
        onSave={(base, done) => { if (!base) setAdded(old => [...old, p.id]); change.mutate({ bases: { [p.id]: base || null } }, { onSuccess: done }); }} />} />
      <Row {...look} title={tr(own.length ? "settings.bases.elsewhere" : "settings.bases.everywhere")} line={tr("settings.bases.defaultBranch")} />
      <RepoAdd {...look} projects id="dispatch.base" label={tr("settings.bases.another")} repos={worktrees.filter(p => !own.includes(p)).map(called)} onPick={name => { const p = worktrees.find(x => called(x) === name); if (p) setAdded(old => [...old, p.id]); }} />
    </RowsCard>
  </SettingsSection>;
}

function BaseRow({ theme, compact, name, saved, busy, onSave }: { theme: Theme; compact: boolean; name: string; saved: string; busy: boolean; onSave: (base: string, done: () => void) => void }) {
  const tr = useText();
  const c = theme.colors;
  const [draft, setDraft] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const value = draft ?? saved;
  const dirty = draft !== null && draft.trim() !== saved;
  // The draft stays until the save lands: a failed save keeps what was typed.
  const save = () => { if (dirty) onSave(draft!.trim(), () => setDraft(null)); else setDraft(null); };
  return <SubRow theme={theme} compact={compact} lead label={name}>
    <SubmitScope enabled={dirty && !busy} onSubmit={save} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Field value={value} onChangeText={setDraft} placeholder={tr("settings.bases.repositoryDefault")} placeholderTextColor={c.foregroundMuted} accessibilityLabel={tr("settings.bases.baseFor", { name: name })} autoCapitalize="none" autoCorrect={false}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} onSubmitEditing={save}
        style={{ minWidth: compact ? 140 : 180, minHeight: compact ? 44 : 32, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: focused ? c.accent : c.border, color: c.foreground, backgroundColor: c.surface0, fontSize: compact ? 15 : 13, fontFamily: "ui-monospace, Menlo, monospace" }} />
      {dirty && <Button theme={theme} compact={compact} kind="primary" shortcut title={tr("settings.bases.save")} disabled={busy} onPress={save} />}
    </SubmitScope>
  </SubRow>;
}
