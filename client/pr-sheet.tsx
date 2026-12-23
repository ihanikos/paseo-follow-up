import { checksState } from "../shared/pr-status";
import { prGlyph } from "../shared/pr-glyph";
import { LinkWorkspaceProvider, openLinkQuietly } from "./open-link";
import { PrLinksProvider } from "./rich-text";
import { View, useWindowDimensions } from "react-native";
import { Text } from "./text";
import { useText } from "./i18n";
import { Icon, Modal, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import type { Pr, Workspace } from "../shared/model";
import { useRoutedRpc as useRpc } from "./fleet";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { browserStatusRpc, controlRpc } from "../shared/contracts";
import { compactPrStatus, graphitePrUrl, prLink, prLinksByNumber, staleHint } from "../shared/presentation";
import { viaGraphite } from "../shared/pr-actions";
import { changeNoun, forgeOf, refOf } from "../shared/forge";
import { ago, stackOrder } from "../shared/attention";
import { prTone } from "../shared/pr-tone";
import { Button, Chip, IconButton, errorText, text, useNow, type Theme } from "./kit";
import { PrControls } from "./pr-controls";
import { AddCheckToRepairs, RerunChecksButton } from "./check-actions";
import { DialogFrame, WideDialog } from "./dialog-frame";
import { prSheetFacts, prSheetWidth } from "../shared/dialog-fit";
import { usePanelSlot, closePanel, openPanel, prOpen } from "./pr-panel";
import { STABLE_GUTTER } from "./scroll-gutter";
import { toneColor } from "./theme";
import { useFeatureOn } from "./features";
import { prsBesideNow, usePrsBeside } from "./display-store";
import { usePreviewTheme } from "./pr-link-seam";
import { detailFailure } from "./live-copies";
import { useDetailGate, useWorkspace, type WorkspaceSource } from "./workspace-data";
import { browserKey } from "./keys";
import { AfterDelay, Skeleton, skeletonColor } from "./motion";
import { useEffect, useState, useSyncExternalStore } from "react";
import { openPrPage } from "./pr-link";
import { BRAND_ICONS } from "./brand-icons";
import { DetailFacts, Disc, PrDetailBody, useDescription } from "./pr-detail";
import { sheetReviewers, type PrDetail as PrDetailRead } from "../shared/pr-inbox";
import { linkablePrs } from "../shared/lite-list";
import { sheetEdit, sheetReads, subjectOfWorkspacePr } from "../shared/pr-subject";

function Fact({ icon, color, children, theme }: { icon: string; color?: string; children: React.ReactNode; theme: Theme }) {
  const c = theme.colors;
  return <View style={{ flexDirection: "row", gap: 9 }}>
    <View style={{ paddingTop: 2 }}><Icon name={icon} size={14} color={color ?? c.foregroundMuted} /></View>
    <Text selectable style={[text(c).meta, { flex: 1, color: color ?? c.foregroundMuted }]}>{children}</Text>
  </View>;
}

/**
 * A tracked workspace's PR facts with its merge and reviewer controls: the sheet's facts slot in the PR detail and the
 * new view's reader (`PrDetail`). Required checks, each failing optional check with Add to repairs (invariant 222),
 * threads, reviewers, the deploy and how fresh the read is, then the controls.
 */
function WorkspacePrFacts({ workspace: w, pr, intent, theme, compact, browserReady, detail }: { workspace: Workspace; pr: Pr; intent: "merge" | "reviewers" | null; theme: Theme; compact: boolean; browserReady: boolean; detail?: PrDetailRead }) {
  const c = theme.colors;
  const s = pr.snapshot;
  const parent = pr.parent ? w.prs.find(p => p.key === pr.parent) : null;
  // Each reviewer as the page draws them (invariant 393): their face, a name where the detail read knows one, their state.
  const reviewers = sheetReviewers(s?.reviewers, detail);
  return <View style={{ gap: compact ? 16 : 14 }}>
    <View style={{ gap: 8 }}>
      {/* A known status stays; a failed read after it only makes the Checked line say how old it is. */}
      {pr.error && !s?.complete && <Fact theme={theme} icon="TriangleAlert" color={c.statusWarning}>{pr.error}</Fact>}
      {parent && <Fact theme={theme} icon="CornerLeftDown">Stacked on {refOf(parent.repo, parent.number)} · {parent.snapshot?.title ?? parent.stack}</Fact>}
      {s?.conflict && <Fact theme={theme} icon="TriangleAlert" color={c.statusDanger}>Conflicts with its base branch</Fact>}
      {/* Rerun failed checks (invariant 476) sits beside the red line it reruns: the required one, else under the optional
          ones, its icon on the facts' icon column (a ghost button's own padding pulled back). */}
      {!!s?.failedChecks.length && <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View style={{ flex: 1, minWidth: 0 }}><Fact theme={theme} icon="CircleX" color={c.statusDanger}>Required checks failed: {s.failedChecks.join(", ")}</Fact></View>
        <View style={{ flexShrink: 0 }}><RerunChecksButton workspaceId={w.id} pr={pr} theme={theme} compact={compact} /></View>
      </View>}
      {/* Each failing optional check with Add to repairs (invariant 222): a required one is repaired already. */}
      {s?.state === "OPEN" && (s.otherFailedChecks ?? []).map(check => <View key={check} style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <View style={{ flex: 1, minWidth: 180 }}><Fact theme={theme} icon="CircleX" color={c.statusWarning}>Optional check failed (not required to merge): {check}</Fact></View>
        <AddToRepairs workspace={w} pr={pr} check={check} theme={theme} compact={compact} />
      </View>)}
      {s?.state === "OPEN" && !s.failedChecks.length && !!s.otherFailedChecks?.length && <View style={{ alignSelf: "flex-start", marginLeft: compact ? -14 : -11 }}><RerunChecksButton workspaceId={w.id} pr={pr} theme={theme} compact={compact} /></View>}
      {s?.state === "OPEN" && checksState(s) === "running" && <Fact theme={theme} icon="LoaderCircle">Required checks are still running</Fact>}
      {s?.state === "OPEN" && checksState(s) === "not-started" && <Fact theme={theme} icon="CircleDashed">Required checks haven't started on this PR</Fact>}
      {/* A required check cancelled with nothing newer (invariant 855): not failed, Rerun beside it. */}
      {s?.state === "OPEN" && !s.failedChecks.length && !s.otherFailedChecks?.length && !!s.cancelledChecks?.length && <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View style={{ flex: 1, minWidth: 0 }}><Fact theme={theme} icon="CircleSlash" color={c.statusWarning}>Required check{s.cancelledChecks.length === 1 ? "" : "s"} cancelled: {s.cancelledChecks.join(", ")}</Fact></View>
        <View style={{ flexShrink: 0 }}><RerunChecksButton workspaceId={w.id} pr={pr} theme={theme} compact={compact} /></View>
      </View>}
      {!!s?.threads.length && <Fact theme={theme} icon="MessageSquare" color={c.statusWarning}>{s.threads.length} unresolved review thread{s.threads.length === 1 ? "" : "s"}</Fact>}
      {s?.reviewDecision === "CHANGES_REQUESTED" && <Fact theme={theme} icon="MessageSquareWarning" color={c.statusWarning}>Changes requested</Fact>}
      {reviewers.length > 0 && <View accessibilityLabel={`Reviewers: ${reviewers.map(r => `${r.name} ${r.state}`).join(", ")}`} style={{ flexDirection: "row", gap: 9 }}>
        <View style={{ paddingTop: 3 }}><Icon name="Users" size={14} color={c.foregroundMuted} /></View>
        <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", columnGap: 12, rowGap: 6 }}>
          {reviewers.map(r => <View key={`${r.team ? "team/" : ""}${r.login}`} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Disc theme={theme} name={r.name} login={r.login} repo={pr.repo} size={18} team={r.team} />
            <Text style={[text(c).meta, { color: c.foreground }]}>{r.name}</Text>
            <Text style={text(c).meta}>{r.state === "reviewed" ? "Reviewed" : "Requested"}</Text>
          </View>)}
        </View>
      </View>}
      {s?.deployment?.environment && <Fact theme={theme} icon="Rocket">{s.deployment.evidence}</Fact>}
      {s?.observedAt && <Fact theme={theme} icon="Clock">{staleHint(pr, ago) ?? `Checked ${ago(s.observedAt)}`}</Fact>}
    </View>
    {s?.state === "OPEN" && <View style={{ paddingTop: 12, borderTopWidth: 1, borderTopColor: c.border }}>
      <PrControls key={`${pr.key}:${intent ?? ""}`} pr={pr} workspace={w} theme={theme} compact={compact} browserReady={browserReady} intent={intent} />
    </View>}
  </View>;
}

/** The PR's title, its status chip and where it sits: the sheet's and the reader's first lines. */
function PrTitle({ workspace: w, pr, theme, compact }: { workspace: Workspace; pr: Pr; theme: Theme; compact: boolean }) {
  const c = theme.colors; const t = text(c, compact);
  const s = pr.snapshot;
  const status = compactPrStatus(pr);
  const tone = prTone(pr);
  const stack = stackOrder(w.prs.filter(p => p.stack === pr.stack));
  const branch = s?.headBranch && s.base ? ` · ${s.headBranch} → ${s.base}` : "";
  return <View style={{ gap: 6 }}>
    <Text selectable style={compact ? t.title : [t.title, { fontSize: 16, lineHeight: 22 }]}>{s?.title ?? `${pr.repo} pull request`}</Text>
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
      {status && <Chip theme={theme} label={status.label} color={toneColor(c, tone === "pending" || tone === "draft" ? "unknown" : tone)} />}
      <Text style={[t.meta, { flexShrink: 1 }]}>{pr.repo} · {pr.stack}{stack.length > 1 ? ` · ${stack.indexOf(pr) + 1} of ${stack.length}` : ""}{branch}</Text>
    </View>
  </View>;
}

/** The links to the PR on its forge (and Graphite when it ships there). */
function PrLinks({ workspace: w, pr, theme, compact, onLeave }: { workspace: Workspace; pr: Pr; theme: Theme; compact: boolean; onLeave?: () => void }) {
  const s = pr.snapshot;
  const open = (url: string) => openLinkQuietly(url, { workspaceId: w.id });
  // The same PR on the Pull requests tab (invariant 462): its whole page, Back returns here.
  const prsOn = useFeatureOn("prs");
  const page = prLink(pr).url;
  return <>
    {prsOn && <View style={compact ? { flex: 1 } : undefined}><Button theme={theme} compact={compact} grow={compact} icon="PanelRightOpen" title="Open in Pull requests" accessibilityLabel={`Open ${pr.repo} ${refOf(pr.repo, pr.number)} in Pull requests`} onPress={() => { const told = prOpen(); closePanel(undefined, () => { if (!openPrPage(page)) open(page); else if (!told) onLeave?.(); }); }} /></View>}
    {viaGraphite(pr) && <View style={compact ? { flex: 1 } : undefined}><Button theme={theme} compact={compact} grow={compact} icon="ExternalLink" title="Open in Graphite" accessibilityLabel={`Open ${pr.repo} pull request ${pr.number} in Graphite`} onPress={() => open(graphitePrUrl(pr))} /></View>}
    {s?.url && s.prWorkflow === "github" && <View style={compact ? { flex: 1 } : undefined}><Button theme={theme} compact={compact} grow={compact} icon="ExternalLink" title="Open on GitHub" accessibilityLabel={`Open ${pr.repo} pull request ${pr.number} on GitHub`} onPress={() => open(s.url)} /></View>}
    {forgeOf(pr.repo) === "gitlab" && <View style={compact ? { flex: 1 } : undefined}><Button theme={theme} compact={compact} grow={compact} icon="ExternalLink" title="Open on GitLab" accessibilityLabel={`Open ${pr.repo} merge request ${pr.number} on GitLab`} onPress={() => open(prLink(pr).url)} /></View>}
    {s?.url && viaGraphite(pr) && <View style={compact ? { flex: 1 } : undefined}><Button theme={theme} compact={compact} grow={compact} kind={compact ? "secondary" : "ghost"} icon={BRAND_ICONS.github} title="GitHub" accessibilityLabel={`Open ${pr.repo} pull request ${pr.number} on GitHub`} onPress={() => open(s.url)} /></View>}
  </>;
}

/**
 * Everything about one PR of a workspace, with its merge and reviewer controls. A sheet on phones, a dialog on desktop, or
 * there the panel beside the view when the developer chose it (`a-pr-opens-beside-its-context`, client/pr-panel.tsx). Its body is the Pull requests page's PR
 * detail (invariant 377, `one-pr-detail`): the workspace's facts and controls in the facts slot, then the description,
 * conversation and files, read only while it is open and the Pull requests feature is on.
 */
export function PrSheet({ workspace: w, prKey, intent, press, theme, compact, browserReady, onClose }: { workspace: Workspace; prKey: string | null; intent: "merge" | "reviewers" | null; /** The owner's state, new for each press on the PR. */ press?: unknown; theme: Theme; compact: boolean; browserReady: boolean; onClose: () => void }) {
  const pr = w.prs.find(p => p.key === prKey) ?? null;
  const view = { workspace: w, pr, title: titleOf(pr), intent, theme, browserReady };
  const slot = usePanelSlot(usePrsBeside() ? pr?.key ?? null : null, press, view.title, ({ onClose: close }) => pr && <LinkWorkspaceProvider workspaceId={w.id}><BesideView {...view} of={pr} onClose={close} /></LinkWorkspaceProvider>, onClose);
  // A large screen draws the sheet wider than the host's dialog, so its facts stand beside the reading (prSheetWidth).
  const win = useWindowDimensions();
  if (slot.beside) return null;
  // One that opened in a small window keeps that dialog when the window gets wider.
  const wide = compact || slot.own ? null : prSheetWidth(win.width);
  if (wide) return <WideDialog theme={theme} title={view.title} icon={<PrIcon theme={theme} pr={pr} />} open={!!pr} onClose={onClose} width={wide} contentContainerStyle={{ padding: 20, gap: 14 }}
    footer={pr && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingTop: 12, borderTopWidth: 1, borderTopColor: theme.colors.border, marginHorizontal: 20, paddingBottom: 20 }}>
      <PrLinks workspace={w} pr={pr} theme={theme} compact={false} onLeave={onClose} />
    </View>}>
    {pr && <SheetBody key={pr.key} workspace={w} pr={pr} intent={intent} theme={theme} compact={false} browserReady={browserReady} factsWidth={prSheetFacts(wide)} />}
  </WideDialog>;
  return <SheetDialog {...view} open={!!pr} compact={compact} onClose={slot.close} onLeave={onClose} />;
}

const titleOf = (pr: Pick<Pr, "repo" | "number"> | null) => pr ? `${changeNoun([pr.repo]).One} ${refOf(pr.repo, pr.number)}` : "Pull request";
const PrIcon = ({ theme, pr }: { theme: Theme; pr: Pr | null }) => <Icon name={prGlyph(pr?.snapshot)} size={18} color={toneColor(theme.colors, pr ? prTone(pr) : "unknown")} />;
/** `workspace` and `pr`: null while the workspace is read. */
type SheetView = { workspace: Workspace | null; pr: Pr | null; title: string; intent: "merge" | "reviewers" | null; theme: Theme; browserReady: boolean };

/** The sheet's body in the panel beside a view: its head stays over the scroll, its links under it. */
function BesideView({ workspace: w, pr, of, title, intent, theme, browserReady, onClose }: SheetView & { of: Pick<Pr, "repo" | "number">; onClose: () => void }) {
  const c = theme.colors; const tr = useText();
  return <View style={{ flex: 1, minHeight: 0 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 16, paddingRight: 10, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: c.border }}>
      <PrIcon theme={theme} pr={pr} />
      <Text role="heading" numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 14, fontWeight: "600" }}>{title}</Text>
      <IconButton theme={theme} icon="X" label={tr("prs.beside.close", { noun: changeNoun([of.repo]).one, ref: refOf(of.repo, of.number) })} onPress={onClose} />
    </View>
    <ScrollView testID="follow-up-pr-panel-body" style={[STABLE_GUTTER, { flex: 1, minHeight: 0 }]} contentContainerStyle={{ padding: 16, gap: 14 }}>
      {w && pr ? <SheetBody key={pr.key} workspace={w} pr={pr} intent={intent} theme={theme} compact={false} browserReady={browserReady} /> : <Reading theme={theme} title={title} />}
    </ScrollView>
    {w && pr && <View testID="dialog-footer" style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: 1, borderTopColor: c.border }}>
      <PrLinks workspace={w} pr={pr} theme={theme} compact={false} onLeave={onClose} />
    </View>}
  </View>;
}

function SheetDialog({ workspace: w, pr, title, intent, theme, browserReady, open, compact, onClose, onLeave }: SheetView & { open: boolean; compact: boolean; onClose: () => void; onLeave: () => void }) {
  return <Modal title={title} icon={<PrIcon theme={theme} pr={pr} />} open={open} onOpenChange={next => { if (!next) onClose(); }}>
    {/* The links stay under the body in a short window (invariant 43, DialogFrame). */}
    <DialogFrame compact={compact} contentContainerStyle={{ padding: compact ? 16 : 20, gap: compact ? 16 : 14 }} footer={w && pr && <>
        {/* Phones: the links split the row evenly. GitHub-mode repositories have no Graphite link; GitHub is the link. */}
        <View style={{ flexDirection: "row", flexWrap: compact ? "nowrap" : "wrap", gap: 8, paddingTop: 12, borderTopWidth: 1, borderTopColor: theme.colors.border, marginHorizontal: compact ? 16 : 20, paddingBottom: compact ? 24 : 20 }}>
          <PrLinks workspace={w} pr={pr} theme={theme} compact={compact} onLeave={onLeave} />
        </View>
      </>}>
      {w && pr ? <SheetBody key={pr.key} workspace={w} pr={pr} intent={intent} theme={theme} compact={compact} browserReady={browserReady} /> : open && <Reading theme={theme} title={title} />}
    </DialogFrame>
  </Modal>;
}

const Reading = ({ theme, title }: { theme: Theme; title: string }) => <View accessible accessibilityLabel={`Reading ${title}`} style={{ height: 22, justifyContent: "center" }}><AfterDelay><Skeleton width="62%" height={16} color={skeletonColor(theme.colors)} /></AfterDelay></View>;

/**
 * A workspace's PR opened from a brief, beside it (`a-pr-opens-beside-its-context`): it reads its workspace itself and the
 * panel alone knows it is open, as with a link's. A brief is a chat's row, which Paseo drops and draws again as the chat
 * scrolls, so what the row knew would be old, or open the PR again. False while the developer hasn't chosen the panel, or
 * with no surface to draw it: the brief draws its own sheet.
 */
export function openWorkspacePr(o: { workspaceId: string; pr: Pick<Pr, "key" | "repo" | "number">; intent: "merge" | "reviewers"; live: WorkspaceSource }): boolean {
  if (!prsBesideNow()) return false;
  const title = titleOf(o.pr);
  return openPanel({ label: title, draw: p => <WorkspacePr key={o.pr.key} {...o} title={title} sheet={p.sheet} onClose={p.onClose} /> });
}
function WorkspacePr({ workspaceId, pr: of, intent, live, title, sheet, onClose }: Parameters<typeof openWorkspacePr>[0] & { title: string; sheet: boolean; onClose: () => void }) {
  const theme = usePreviewTheme(), browserRead = useRpc(browserStatusRpc);
  const { workspace, refetch } = useWorkspace(live, workspaceId), tr = useText();
  const listed = useSyncExternalStore(live.subscribe, () => !!live.get(workspaceId), () => true);
  const browser = useQuery({ queryKey: browserKey, queryFn: () => browserRead({}), staleTime: 0, refetchOnMount: "always" });
  const pr = workspace?.prs.find(p => p.key === of.key) ?? null;
  // What another surface read before can be older than the PR, and no revision tells of a workspace that left the list:
  // only a read made now says that it is gone.
  const [gone, setGone] = useState<string | null>(null);
  useEffect(() => {
    if (pr && listed) return;
    let here = true;
    void refetch().then(({ error, data }) => {
      const now = error ? null : data?.workspace ?? null;
      if (here) setGone(detailFailure({ enabled: true, workspace: now, error, reply: data }) ?? (now?.prs.some(p => p.key === of.key) ? null : tr("prs.beside.gone")));
    });
    return () => { here = false; };
  }, [!pr, listed]); // eslint-disable-line react-hooks/exhaustive-deps
  useDetailGate(gone, true, onClose, tr("prs.beside.cant", { ref: refOf(of.repo, of.number) }));
  if (!theme) return null;
  const view = { workspace, pr, title, intent, theme, browserReady: browser.data?.ready ?? false, onClose };
  // The panel is drawn outside the brief, whose links open in its workspace and whose "#43" is a PR it tracks.
  return <LinkWorkspaceProvider workspaceId={workspaceId}><PrLinksProvider prs={workspace ? prLinksByNumber(linkablePrs(workspace)) : undefined}>
    {sheet ? <SheetDialog {...view} open compact onLeave={onClose} /> : <BesideView {...view} of={of} />}
  </PrLinksProvider></LinkWorkspaceProvider>;
}

/** The open sheet's body: mounted only while the sheet shows a PR, so its read happens only then (invariant 328). */
function SheetBody({ workspace: w, pr, intent, theme, compact, browserReady, factsWidth }: { workspace: Workspace; pr: Pr; intent: "merge" | "reviewers" | null; theme: Theme; compact: boolean; browserReady: boolean; factsWidth?: number }) {
  const now = useNow();
  const subject = subjectOfWorkspacePr(pr);
  const reads = sheetReads(pr, useFeatureOn("prs"));
  const fallback = { key: pr.key, repo: pr.repo, number: pr.number, url: "", headSha: "", updatedAt: 0 };
  const description = useDescription(subject ?? fallback, reads);
  const ctx = { theme, compact, now, openLink: (url: string) => openLinkQuietly(url, { workspaceId: w.id }) };
  return <>
    <PrTitle workspace={w} pr={pr} theme={theme} compact={compact} />
    {/* One place per fact (invariant 377): the sheet's own status already says the checks and reviewers, so from the
        detail's facts it adds only what the detail read alone knows (Linked, Assignees). */}
    <PrDetailBody ctx={ctx} s={subject ?? fallback} description={description} edit={sheetEdit(pr, description.detail)} factsWidth={factsWidth}
      facts={() => <View style={{ gap: compact ? 16 : 14 }}>
        <WorkspacePrFacts workspace={w} pr={pr} intent={intent} theme={theme} compact={compact} browserReady={browserReady} detail={description.detail} />
        <DetailFacts ctx={ctx} detail={description.detail} />
      </View>} />
  </>;
}

/**
 * One PR inline (the new view's reader, client/view-r.tsx): the same title, facts, controls and links as the sheet,
 * drawn in the flow.
 */
export function PrDetail({ workspace: w, prKey, intent, theme, compact, browserReady }: { workspace: Workspace; prKey: string; intent: "merge" | "reviewers" | null; theme: Theme; compact: boolean; browserReady: boolean }) {
  const pr = w.prs.find(p => p.key === prKey) ?? null;
  if (!pr) return null;
  return <View style={{ gap: compact ? 16 : 14 }}>
    <PrTitle workspace={w} pr={pr} theme={theme} compact={compact} />
    <WorkspacePrFacts workspace={w} pr={pr} intent={intent} theme={theme} compact={compact} browserReady={browserReady} />
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}><PrLinks workspace={w} pr={pr} theme={theme} compact={compact} /></View>
  </View>;
}

/**
 * Add to repairs beside a failing optional check (invariant 222): the same follow.control the add_repair tool runs. A
 * required check is repaired already, so only optional ones carry it; one already added says so.
 */
export function AddToRepairs({ workspace: w, pr, check, theme, compact }: { workspace: Workspace; pr: Pr; check: string; theme: Theme; compact: boolean }) {
  return <AddCheckToRepairs workspaceId={w.id} prKey={pr.key} prRef={refOf(pr.repo, pr.number)} check={check} added={!!pr.repairChecks?.includes(check)} theme={theme} compact={compact} />;
}

