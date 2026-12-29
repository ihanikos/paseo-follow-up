import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { PagedRows } from "./paged-list";
import { View } from "react-native";
import { AfterDelay, Skeleton, skeletonColor } from "./motion";
import { Pressable, Text } from "./text";
import { useRoutedRpc as useRpc } from "./fleet";
import { useJoinedRpc } from "./joined-reads";
import { useText } from "./i18n";
import { Icon, SettingsAction, SettingsCard, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { reviewerSettingsRpc, reviewerSuggestionsRpc, saveReviewersRpc } from "../shared/contracts";
import { forgeOf, isGithubRepo } from "../shared/forge";
import type { AddKind } from "../shared/pr-inbox";
import { LABELS_READ, MAX_REVIEWERS, pickRows, isTeam, reviewerLoginFits, resolveReviewers, mergeAsked, reviewerConfig, reviewerLabel, sameLogin, setReviewerConfig, pickerStart, type ReviewerEntry } from "../shared/reviewers";
import { noReviewReposVersion, onNoReviewRepos, setNoReviewRepos, setReviewRules, type ReviewRules } from "../shared/pr-workflow";
import { Button, Switch, errorText, text, type Theme, OWN_ENTER, SubmitScope } from "./kit";
import { OpenRow, RowsCard, SubBody } from "./settings-rows";
import { RepoAdd } from "./repo-add";
import { SettingsSkeleton } from "./settings-skeleton";
import { repoSummary } from "../shared/settings-nav";
import { Field } from "./field";
import { hoverTitle } from "./hover-title";

export const reviewerSettingsKey = ["follow-up", "reviewer-settings"];

/** The saved reviewer lists. Loading them also updates what Needs you and the briefs read. */
export function useReviewerSettings() {
  const read = useJoinedRpc(reviewerSettingsRpc);
  const cache = useQueryClient();
  const query = useQuery({ queryKey: reviewerSettingsKey, queryFn: () => read({}), staleTime: 60_000 });
  // A No review change (here, Settings or the Needs-you link) re-renders every surface that computed Needs you.
  useSyncExternalStore(onNoReviewRepos, noReviewReposVersion, noReviewReposVersion);
  useEffect(() => {
    // Every mounted user shares one query; only a real change re-renders what read the old lists.
    if (!query.data) return;
    // The review rules decide agentMerges (shared/pr-workflow.ts), so Needs you agrees with the server's. An older
    // worker sends only the No review list.
    const review = query.data.review;
    const version = noReviewReposVersion();
    const sameConfig = JSON.stringify(query.data.config) === JSON.stringify(reviewerConfig());
    if (review) setReviewRules(review as Partial<ReviewRules>); else setNoReviewRepos(query.data.noReview ?? []);
    // Who was last asked per repository (invariant 395): Needs you's Add reviewers names who the page names.
    const askedMoved = mergeAsked(query.data.lastAsked ?? {});
    if (sameConfig && version === noReviewReposVersion() && !askedMoved) return;
    if (!sameConfig) setReviewerConfig(query.data.config);
    // Needs-you rows and counts were computed with the previous lists: every open workspace redraws from the copy it
    // already read (useWorkspace follows both lists), never a read of it again (invariant 150).
    void cache.invalidateQueries({ queryKey: ["follow-up", "overview"] });
  }, [query.data]);
  return query;
}

const valid = (login: string, repo: string | null) => reviewerLoginFits(login, !!repo && forgeOf(repo) === "gitlab");

function ReviewerChip({ r, theme, compact, onRemove }: { r: ReviewerEntry; theme: Theme; compact: boolean; onRemove?: () => void }) {
  const tr = useText();
  const c = theme.colors;
  const label = reviewerLabel(r);
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingLeft: 8, paddingRight: onRemove ? 2 : 8, minHeight: compact ? 44 : 28, borderRadius: 6, backgroundColor: c.surface2 }}>
    <Icon name={isTeam(r.login) ? "Users" : "User"} size={12} color={c.foregroundMuted} />
    <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12, lineHeight: 16, fontWeight: "500", maxWidth: 200 }}>{label}</Text>
    {label !== r.login && <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, lineHeight: 16, maxWidth: 160 }}>{r.login}</Text>}
    {onRemove && <Pressable {...hoverTitle(tr("common.remove", { name: label }))} accessibilityRole="button" accessibilityLabel={tr("common.remove", { name: label })} onPress={onRemove} hitSlop={compact ? 0 : 5}
      style={({ pressed }) => ({ width: compact ? 44 : 24, height: compact ? 44 : 24, borderRadius: 4, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? c.surface1 : "transparent" })}>
      <Icon name="X" size={12} color={c.foregroundMuted} />
    </Pressable>}
  </View>;
}

/**
 * "Add reviewer": free text (a login or org/team), with the repository's collaborators and teams as suggestions.
 * Suggestions load when the field is focused, once per repository (cached on the server too).
 */
function AddReviewer({ repo, theme, compact, taken, onAdd, kind = "reviewers" }: { kind?: AddKind; repo: string | null; theme: Theme; compact: boolean; taken: string[]; onAdd: (r: ReviewerEntry) => void }) {
  const c = theme.colors; const t = text(c);
  const suggestRead = useRpc(reviewerSuggestionsRpc); const tr = useText();
  const labels = kind === "labels", tags = kind !== "reviewers" && tr(`prs.add.${kind}`);
  const gitlab = !!repo && forgeOf(repo) === "gitlab";
  const [value, setValue] = useState("");
  const [focused, setFocused] = useState(false);
  // The list shows while the field has focus; blur closes it a beat later so a tap on a suggestion still lands. Focus
  // calls that close off: back in the field within the beat (a second label right after the first), the list stays open.
  const [open, setOpen] = useState(false); const closing = useRef<ReturnType<typeof setTimeout>>(undefined);
  const suggestions = useQuery({ queryKey: ["follow-up", "reviewer-suggestions", repo, labels], queryFn: () => suggestRead({ repo: repo!, ...(labels ? { labels } : {}) }), enabled: !!repo && isGithubRepo(repo) && focused, staleTime: 600_000, retry: false });
  // A login may be typed with its @; a label's own @ is part of its name.
  const q = labels ? value.trim() : value.trim().replace(/^@/, "");
  const offered = (suggestions.data?.suggestions ?? []).filter(s => (!tags || s.kind === (labels ? "label" : "user")) && !taken.some(l => sameLogin(l, s.login)));
  const fits = labels || valid(q, repo) && (!tags || !isTeam(q));
  // Until the names are read nothing typed is a row: Enter would pick half a name. A failed read leaves what is typed. A
  // label is never made here, so one that isn't in the repository's whole list is no row either.
  const free = !!q && !taken.some(l => sameLogin(l, q)), whole = labels && !!suggestions.data && !suggestions.data.error && suggestions.data.suggestions.length < LABELS_READ;
  const typed = free && fits && !suggestions.isLoading && !whole ? { login: q, name: null, kind: labels ? "label" as const : isTeam(q) ? "team" as const : "user" as const } : null;
  const fit = pickRows(offered, q, typed, labels ? 12 : 6), rows = open || q ? fit : [];
  // The row Enter picks: the best match while something is typed, else none until an arrow key.
  const [moved, setMoved] = useState(-1);
  const at = Math.min(q ? Math.max(0, moved) : moved, rows.length - 1);
  const add = (s: { login: string; name: string | null; kind: string }) => { onAdd({ login: s.login, name: s.kind === "team" ? s.name : null }); setValue(""); setMoved(-1); setOpen(false); };
  const onKey = (e: { nativeEvent: { key: string }; preventDefault?(): void }) => {
    const k = e.nativeEvent.key, down = k === "ArrowDown";
    if (k === "Escape") { setOpen(false); setValue(""); setMoved(-1); }
    else if (down || k === "ArrowUp") { e.preventDefault?.(); setOpen(true); if (fit.length) setMoved(down ? (at + 1) % fit.length : (at > 0 ? at : fit.length) - 1); }
  };
  return <View style={{ gap: 6 }}>
    <Field {...(q || at >= 0 ? OWN_ENTER : {})} accessibilityLabel={tags || (repo ? `Add a reviewer for ${repo}` : "Add a default reviewer")} value={value} placeholder={tags ? tr("prs.add.name") : "Login or org/team"} autoFocus={!!tags && !compact} placeholderTextColor={c.foregroundMuted}
      autoCapitalize="none" autoCorrect={false} onFocus={() => { clearTimeout(closing.current); setFocused(true); setOpen(true); }} onBlur={() => { closing.current = setTimeout(() => setOpen(false), 150); }}
      onKeyPress={onKey as never} onChangeText={v => { setValue(v); setMoved(-1); setOpen(true); }} blurOnSubmit={false} onSubmitEditing={() => { const s = rows[at]; if (s) add(s); }}
      style={{ minHeight: compact ? 44 : 32, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderColor: c.border, color: c.foreground, fontSize: 13, backgroundColor: c.surface0 }} />
    {!!q && !fits && <Text style={[t.small, { color: c.statusWarning }]}>{gitlab ? "Use a GitLab username like jane.doe." : "Use a GitHub login like octocat, or a team as org/team."}</Text>}
    {gitlab && focused && !q && <Text style={t.small}>Suggestions aren't on GitLab yet. Type a username.</Text>}
    {/* Invariant 819: the suggestions' rows in skeleton while they're read, never a static line. */}
    {free && whole && !rows.length && <Text accessibilityLiveRegion="polite" style={t.small}>{tr("prs.add.noLabel")}</Text>}
    {open && suggestions.isFetching && !suggestions.data && <AfterDelay><View accessible accessibilityLabel="Reading collaborators" style={{ borderRadius: 6, borderWidth: 1, borderColor: c.border, overflow: "hidden" }}>
      {(["38%", "52%", "30%"] as const).map((w, i) => <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: compact ? 44 : 30, paddingHorizontal: 10, borderTopWidth: i ? 1 : 0, borderTopColor: c.border }}>
        <Skeleton width={12} height={12} radius={6} color={skeletonColor(c)} /><Skeleton width={w} height={9} color={skeletonColor(c)} />
      </View>)}
    </View></AfterDelay>}
    {open && suggestions.data?.error && <Text style={t.small}>{suggestions.data.error}</Text>}
    {rows.length > 0 && <View style={{ borderRadius: 6, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface0, overflow: "hidden" }}>
      {rows.map((s, i) => <Pressable key={s.login} accessibilityRole="button" accessibilityState={{ selected: i === at }} aria-selected={i === at} accessibilityLabel={`Add ${s.name ?? s.login}`} onPress={() => add(s)}
        style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({ flexDirection: "row", alignItems: "center", gap: 8, minHeight: compact ? 44 : 30, paddingHorizontal: 10, borderTopWidth: i ? 1 : 0, borderTopColor: c.border, backgroundColor: pressed || i === at ? c.surface2 : hovered ? c.surface1 : "transparent" })}>
        <Icon name={s.kind === "label" ? "Tag" : s.kind === "team" ? "Users" : "User"} size={12} color={c.foregroundMuted} />
        <Text numberOfLines={1} style={[t.body, { flexShrink: 1 }]}>{s.login}</Text>
        {s.name && <Text numberOfLines={1} style={[t.small, { flexShrink: 1 }]}>{s.name}</Text>}
      </Pressable>)}
    </View>}
  </View>;
}

/** Everywhere's list or one repository's: its chips and Add reviewer, under its row. Saves on every change. */
function ReviewerList({ repo, list, theme, compact, fallback, startAdding = false, onEmptied }: { repo: string | null; list: ReviewerEntry[]; theme: Theme; compact: boolean; fallback: string; startAdding?: boolean; /** The last name is being taken out. */ onEmptied?: () => void }) {
  const c = theme.colors; const t = text(c);
  const save = useRpc(saveReviewersRpc); const cache = useQueryClient(); const toast = useToast();
  const [adding, setAdding] = useState(startAdding);
  const change = useMutation({ mutationFn: (next: ReviewerEntry[]) => save({ repo, reviewers: next }), onSuccess: data => { cache.setQueryData(reviewerSettingsKey, data); setReviewerConfig(data.config); }, onError: error => toast.error(errorText(error)) });
  const action = adding ? <Button theme={theme} compact={compact} kind="ghost" icon="Check" title="Done" accessibilityLabel={`Done adding to ${repo ?? "the default list"}`} onPress={() => setAdding(false)} />
    : list.length < MAX_REVIEWERS ? <Button theme={theme} compact={compact} kind="ghost" icon="UserPlus" title="Add reviewer" accessibilityLabel={`Add reviewer to ${repo ?? "the default list"}`} onPress={() => setAdding(true)} /> : null;
  return <SubBody theme={theme} compact={compact}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
      {list.length > 0 ? list.map((r, i) => <ReviewerChip key={r.login} r={r} theme={theme} compact={compact} onRemove={change.isPending ? undefined : () => { if (list.length === 1) onEmptied?.(); change.mutate(list.filter((_, j) => j !== i)); }} />)
        : <Text style={[t.meta, { flex: 1, minWidth: 0 }]}>{fallback}</Text>}
      <View style={{ flex: 1 }} />{action}
    </View>
    {adding && <AddReviewer repo={repo} theme={theme} compact={compact} taken={list.map(r => r.login)} onAdd={r => change.mutate([...list, r])} />}
  </SubBody>;
}

/**
 * Settings → Pull requests → Reviewers: who "Add reviewers" asks. Everywhere's list, then only the repositories with a
 * list of their own, each opening to its names, and a search that gives another one its own.
 */
export function ReviewerSettings({ theme, compact = false }: { theme: Theme; compact?: boolean }) {
  const look = { theme, compact };
  const query = useReviewerSettings();
  const data = query.data; const tr = useText();
  // A repository picked here, or one whose last reviewer was taken out, stays until the page closes.
  const [kept, setKept] = useState<readonly string[]>([]);
  const keep = (repo: string) => setKept(old => old.includes(repo) ? old : [...old, repo]);
  if (query.isPending) return <SettingsSkeleton rows={2} control="none" c={theme.colors} label={tr("settings.reviewers.loadingReviewers")} />;
  if (query.error || !data) return <SettingsCard><SettingsAction label="Couldn't load reviewers" hint={query.error ? errorText(query.error) : undefined} actionLabel="Retry" onPress={() => void query.refetch()} /></SettingsCard>;
  const { defaults, repos } = data.config;
  const all = [...new Set([...data.repos, ...Object.keys(repos), ...kept])];
  const own = all.filter(r => (repos[r] ?? []).length > 0 || kept.includes(r)).sort((a, b) => a.localeCompare(b));
  return <RowsCard theme={theme}>
    <OpenRow {...look} id="reviewers.everywhere" title={tr("settings.reviewers.everywhere")} line={defaults.length ? repoSummary(defaults, []) : tr("settings.reviewers.nobody")}>
      <ReviewerList {...look} repo={null} list={defaults} fallback={tr("settings.reviewers.nobody")} />
    </OpenRow>
    <PagedRows items={own} theme={theme} compact={compact} noun="repositories" row={repo => <OpenRow {...look} key={repo} id={`reviewers.repo.${repo}`} title={repo} line={repoSummary(repos[repo] ?? [], defaults)} startOpen={kept.includes(repo)}>
      <ReviewerList {...look} repo={repo} list={repos[repo] ?? []} fallback={tr("settings.reviewers.addFirst")} startAdding={!(repos[repo] ?? []).length} onEmptied={() => keep(repo)} />
    </OpenRow>} />
    <RepoAdd {...look} id="reviewers.add" label={tr("settings.reviewers.add")} repos={all.filter(r => !own.includes(r))} onPick={keep} />
  </RowsCard>;
}

/**
 * The picker in the PR sheet: check who to ask on this PR only; "Remember these reviewers for <repo>" also saves them as its list.
 * The author is listed but can't be picked. The + beside Labels and Assignees opens the same picker (`kind`).
 */
export function ReviewerPicker({ repo, author, theme, compact, busy, onCancel, onRequest, suggested, kind = "reviewers", taken = [] }: {
  /** What it picks: labels and assignees have no saved list, so nothing to remember (invariant 1468). */ kind?: AddKind; /** Already on the PR: not offered. */ taken?: readonly string[];
  repo: string; author: string | null; theme: Theme; compact: boolean; busy: boolean;
  /** Whom Follow-up suggests when the repository has no saved list (`askedFor`, the page's `reviewerPreset`): checked at the start. */
  suggested?: readonly ReviewerEntry[];
  onCancel: () => void; onRequest: (reviewers: ReviewerEntry[], remember: boolean) => void;
}) {
  const c = theme.colors; const t = text(c);
  const tr = useText(); const tags = kind !== "reviewers" && tr(`prs.add.${kind}`);
  const settings = useReviewerSettings();
  const config = settings.data?.config;
  const saved = useMemo(() => config && !tags ? resolveReviewers(config, repo).reviewers : [], [config, repo]);
  const [options, setOptions] = useState<ReviewerEntry[]>([]);
  const [checked, setChecked] = useState<string[]>([]);
  const [remember, setRemember] = useState(false);
  const [init, setInit] = useState(false);
  // Labels and assignees need no saved list, so they start at once: a list that came later would wipe what was picked.
  useEffect(() => { if ((config || tags) && !init) { const start = pickerStart(saved, suggested); setOptions(start); setChecked(start.filter(r => !isAuthor(r)).map(r => r.login.toLowerCase())); setRemember(!tags && !saved.length); setInit(true); } }, [config]);
  const isAuthor = (r: ReviewerEntry) => !!author && !isTeam(r.login) && sameLogin(r.login, author);
  const picked = options.filter(r => checked.includes(r.login.toLowerCase()) && !isAuthor(r));
  const toggle = (r: ReviewerEntry) => setChecked(v => v.includes(r.login.toLowerCase()) ? v.filter(x => x !== r.login.toLowerCase()) : [...v, r.login.toLowerCase()]);
  const sameAsSaved = picked.length === saved.length && picked.every((r, i) => sameLogin(r.login, saved[i].login));
  return <SubmitScope enabled={picked.length > 0 && !busy} onSubmit={() => onRequest(picked, remember && !sameAsSaved)} accessibilityRole="summary" accessibilityLabel={tags || "Pick reviewers for this PR"} style={{ gap: 8 }}>
    {!tags && !options.length && <Text style={t.meta}>{`No reviewers set for ${repo}. Add who to ask on this PR.`}</Text>}
    {options.map(r => {
      const on = checked.includes(r.login.toLowerCase()) && !isAuthor(r);
      return <Pressable key={r.login} accessibilityRole="checkbox" accessibilityState={{ checked: on, disabled: isAuthor(r) }} aria-checked={on} disabled={isAuthor(r)}
        accessibilityLabel={`${reviewerLabel(r)}${isAuthor(r) ? ", the PR author" : ""}`} onPress={() => toggle(r)}
        style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 10, minHeight: compact ? 44 : 30, paddingHorizontal: 4, borderRadius: 6, backgroundColor: pressed ? c.surface2 : "transparent", opacity: isAuthor(r) ? 0.5 : 1 })}>
        <View style={{ width: 16, height: 16, borderRadius: 4, borderWidth: 1, borderColor: on ? c.accent : c.border, backgroundColor: on ? c.accent : "transparent", alignItems: "center", justifyContent: "center" }}>
          {on && <Icon name="Check" size={11} color={c.accentForeground} />}
        </View>
        <Icon name={kind === "labels" ? "Tag" : isTeam(r.login) ? "Users" : "User"} size={12} color={c.foregroundMuted} />
        <Text numberOfLines={1} style={[t.body, { flexShrink: 1 }]}>{reviewerLabel(r)}</Text>
        {reviewerLabel(r) !== r.login && <Text numberOfLines={1} style={[t.small, { flexShrink: 1 }]}>{r.login}</Text>}
        {isAuthor(r) && <Text style={t.small}>author</Text>}
      </Pressable>;
    })}
    {options.length < MAX_REVIEWERS && <AddReviewer kind={kind} repo={repo} theme={theme} compact={compact} taken={[...taken, ...options.map(r => r.login), ...(author ? [author] : [])]}
      onAdd={r => { setOptions(v => [...v, r]); setChecked(v => [...v, r.login.toLowerCase()]); }} />}
    {!tags && picked.length > 0 && !sameAsSaved && <Switch theme={theme} compact={compact} label={`Remember these reviewers for ${repo}`} value={remember} onChange={setRemember}
      hint="Saves the checked reviewers as this repository's list." />}
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      <Button shortcut theme={theme} compact={compact} kind="primary" icon={kind === "labels" ? "Tag" : "UserPlus"} loading={busy} disabled={!picked.length || busy}
        title={tags || (picked.length ? `Request ${picked.length === 1 ? reviewerLabel(picked[0]) : `${picked.length} reviewers`}` : "Request reviewers")}
        accessibilityLabel={`${tags || "Request"} ${picked.map(reviewerLabel).join(", ") || "nobody"}`} onPress={() => onRequest(picked, remember && !sameAsSaved)} />
      <Button theme={theme} compact={compact} kind="ghost" title="Cancel" disabled={busy} onPress={onCancel} />
    </View>
  </SubmitScope>;
}

/** "Will ask Omar and Lena": the configured reviewers for a PR, minus its author. */
export function willAsk(list: ReviewerEntry[]): string {
  const names = list.map(reviewerLabel);
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] ?? "";
}
