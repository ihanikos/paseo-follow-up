import { english, type Tr } from "../shared/i18n";
import { useText, textNow } from "./i18n";
import { useEffect, useRef, useState } from "react";
import { useKept } from "./kept";
import { openLink } from "./open-link";
import { Platform, View } from "react-native";
import { Pressable, Text } from "./text";
import { type PluginHostProps } from "@getpaseo/plugin/client";
import { useRoutedRpc as useRpc } from "./fleet";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Modal } from "./modal";
import { reportDestinationRpc, reportLinkRpc, reportOutcomesRpc, reportPlaceRpc, reportSendRpc } from "../shared/contracts";
import { SHEET_BODY, aboutLine, deliveredToast, placeLine, reportSubject, sentLine } from "../shared/report-send";
import type { DockState } from "./dock";
import { pushToast } from "./toast-store";
import { errorText } from "../shared/errors";
import { bottomInset, Button, SubmitScope, text } from "./kit";
import { DialogFrame } from "./dialog-frame";
import { Spinner } from "./motion";
import { tint, type Theme } from "./theme";
import { createHostSlot } from "./host-slot";
import { Field } from "./field";
import { DictatedField } from "./dictation";
import { hoverTitle } from "./hover-title";
import { dateText } from "../shared/kept-intl";

/**
 * Report an issue: the small sheet behind Settings → General → Report an issue, ⌘K, /report-issue, the row menu and
 * every error toast's Report this (docs/report-issue.md). It files nothing itself: Send opens a workspace for the report
 * whose agent asks the developer in Needs you, dry-runs follow_report_issue, files after their yes and archives its
 * workspace. The sheet has one size whatever it holds (2026-12-05: it grew and shrank, and its Send to list popped out
 * past its edge), and no Send to: nobody needs to pick an agent for a report.
 */
export type ReportKind = "bug" | "feature" | "feedback";
export type ReportRequest = { kind?: ReportKind; error?: string | null; at?: number; workspaceId?: string; /** Words to start with (/report-issue's). */ text?: string;
  /** The workspace the report is about (the row menu's Report an issue…) and its title, for the About line. */
  about?: string; aboutTitle?: string };

const slot = createHostSlot<ReportRequest>();
/**
 * Opens the sheet on the surface on screen (new-opens-where-you-are); with none on screen it waits and asks the plugin
 * to open one that has a host (Home), whose host shows it.
 */
export function openReportSheet(request: ReportRequest = {}): void { slot.open(request); }
/** index.client.tsx: how to reach a host when none is on screen (open Home, which mounts one and shows the request). */
export function setReportFallback(open: ((r: ReportRequest) => void) | null) { slot.setFallback(open); }
/** Test seam. */
export const reportRequestNow = () => slot.now();
const close = () => slot.close();

const kinds = (tr: Tr): { id: ReportKind; label: string; icon: string; placeholder: string }[] => [
  { id: "bug", label: tr("app.reportIssue.bug"), icon: "Bug", placeholder: tr("app.reportIssue.whatWentWrongAndWhatDidYou") },
  { id: "feature", label: tr("app.reportIssue.idea"), icon: "Lightbulb", placeholder: tr("app.reportIssue.whatWouldYouLikeFollowUpTo") },
  { id: "feedback", label: tr("app.reportIssue.feedback"), icon: "MessageCircle", placeholder: tr("app.reportIssue.whatSWorkingWhatIsnT") },
];

function Segmented({ value, onChange, theme, compact }: { value: ReportKind; onChange: (k: ReportKind) => void; theme: Theme; compact: boolean }) {
  const tr = useText();
  const c = theme.colors;
  return <View accessibilityRole="radiogroup" accessibilityLabel={tr("app.reportIssue.kind")} style={{ flexDirection: "row", backgroundColor: c.surface2, borderRadius: 8, padding: 2, gap: 2 }}>
    {kinds(tr).map(k => {
      const on = k.id === value;
      return <Pressable key={k.id} accessibilityRole="radio" accessibilityState={{ checked: on }} onPress={() => onChange(k.id)}
        style={state => ({ flex: 1, minHeight: compact ? 40 : 28, borderRadius: 6, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
          backgroundColor: on ? c.surface0 : (state as { hovered?: boolean }).hovered ? tint(c.foreground, c) : "transparent", ...(on ? { boxShadow: "0px 0px 0px 1px rgba(127,127,127,0.18)" } : {}) })}>
        <Icon name={k.icon} size={14} color={on ? c.foreground : c.foregroundMuted} />
        <Text style={{ color: on ? c.foreground : c.foregroundMuted, fontSize: compact ? 14 : 13, fontWeight: "500" }}>{k.label}</Text>
      </Pressable>;
    })}
  </View>;
}

/** The workspace reports go to (invariant 470), by title, or null for GitHub issues; null until read or if the read fails. */
function useReportTo(): string | null {
  const read = useRpc(reportDestinationRpc);
  const [to, setTo] = useState<string | null>(null);
  useEffect(() => { let live = true; read({}).then(v => { if (live) setTo(v.workspaceId && v.available ? v.title : null); }, () => {}); return () => { live = false; }; }, []);
  return to;
}

type Phase = { kind: "edit" } | { kind: "sending" } | { kind: "sent"; agentId: string; title: string; project: string } | { kind: "failed"; message: string };
type Place = { fromWorkspaceId: string | null; project: { projectId: string; title: string } | null; subject: { id: string; title: string } | null };

export function ReportSheet({ request, theme, layout, openAgent, onClose }: { request: ReportRequest; theme: Theme; layout: PluginHostProps["layout"]; openAgent?: (agentId: string) => void; onClose: () => void }) {
  const tr = useText();
  const c = theme.colors; const compact = layout.compact; const t = text(c, compact);
  const [kind, setKind] = useState<ReportKind>(request.kind ?? "bug");
  const [words, setWords] = useKept("report:words", "");
  useEffect(() => { if (request.text) setWords(request.text); }, [request.text]);
  const [error, setError] = useState<string | null>(request.error ?? null);
  const [phase, setPhase] = useState<Phase>({ kind: "edit" });
  const [place, setPlace] = useState<Place | null>(null);
  const [aboutRemoved, setAboutRemoved] = useState(false);
  const subject = reportSubject(request, kind, aboutRemoved);
  const subjectAvailable = !!(request.about ?? request.workspaceId) && kind === "bug";
  const aboutName = request.aboutTitle || place?.subject?.title || tr("app.reportIssue.thisWorkspace");
  const to = useReportTo();
  const readPlace = useRpc(reportPlaceRpc); const send = useRpc(reportSendRpc); const link = useRpc(reportLinkRpc);
  const opened = request.about ?? request.workspaceId;
  useEffect(() => {
    let live = true;
    readPlace(opened ? { workspaceId: opened } : {}).then(r => { if (live) setPlace(r); }).catch(() => { if (live) setPlace({ fromWorkspaceId: null, project: null, subject: null }); });
    return () => { live = false; };
  }, [opened]);
  const nowhere = !!place && !place.project;
  const empty = !words.trim() && !error;
  const placeholder = error ? tr("app.reportIssue.anythingElseWhatWereYouDoingWhen") : kinds(tr).find(k => k.id === kind)!.placeholder;
  const submit = async () => {
    if (empty || phase.kind === "sending" || !place?.project) return;
    setPhase({ kind: "sending" });
    try {
      const r = await send({ kind, text: words, error, fromWorkspaceId: place.fromWorkspaceId, ...(subject ? { workspaceId: subject } : {}) });
      watchReports();
      setPhase({ kind: "sent", agentId: r.agentId, title: r.title, project: place.project.title }); setWords("");
    } catch (e) { setPhase({ kind: "failed", message: errorText(e) }); }
  };
  const openGithub = async () => { try { const { url } = await link({ kind, text: [words, error ? `Error: ${error}` : ""].filter(Boolean).join("\n\n") }); await openLink(url); onClose(); } catch (e) { setPhase({ kind: "failed", message: errorText(e) }); } };
  const pad = 16;
  // Steady at SHEET_BODY; it grows (and the sheet scrolls) only when its content needs more, as while dictating.
  const body = { padding: pad, gap: 12, minHeight: SHEET_BODY(compact) } as const;

  if (phase.kind === "sent") return <SheetFrame compact={compact} footer={<Footer compact={compact} theme={theme}>
      <Button title={tr("app.reportIssue.close")} kind="ghost" theme={theme} compact={compact} grow={compact} onPress={onClose} />
      {openAgent && <Button title={tr("app.reportIssue.openTheChat")} kind="primary" theme={theme} compact={compact} grow={compact} onPress={() => { openAgent(phase.agentId); onClose(); }} />}
    </Footer>}>
    <View style={body}>
      <View accessibilityRole="alert" style={{ flexDirection: "row", gap: 10, padding: 12, borderRadius: 8, backgroundColor: tint(c.statusSuccess, c) }}>
        <Icon name="CircleCheck" size={16} color={c.statusSuccess} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={t.label}>{tr("app.reportIssue.started", { workspace: phase.title })}</Text>
          <Text style={t.body}>{sentLine(to)}</Text>
        </View>
      </View>
    </View>
  </SheetFrame>;

  // While typing on a phone the dock is Start report alone (invariant 43): Cancel took a second full-width row, and with
  // the keyboard up the sheet's scroll was ~165 px, too short to keep the field in view (2026-12-15 renders). The
  // host's back and the sheet's own close still cancel.
  const footer = (s: DockState) => <Footer compact={compact} theme={theme}>
    {!(compact && s.yields) && <Button title={tr("app.reportIssue.cancel")} kind="ghost" theme={theme} compact={compact} grow={compact} onPress={onClose} />}
    {nowhere ? <Button title={tr("app.reportIssue.openOnGitHub")} icon="ExternalLink" kind="primary" theme={theme} compact={compact} grow={compact} disabled={empty} onPress={() => void openGithub()} />
      : <Button title={tr("app.reportIssue.startReport")} kind="primary" theme={theme} compact={compact} grow={compact} shortcut disabled={empty || !place} loading={phase.kind === "sending"} onPress={() => void submit()} />}
  </Footer>;
  return <SheetFrame compact={compact} footer={footer} submit={{ enabled: !empty && !!place?.project && phase.kind !== "sending", onSubmit: () => void submit() }}>
    <View style={[body, { opacity: phase.kind === "sending" ? 0.7 : 1 }]}>
      <Segmented value={kind} onChange={setKind} theme={theme} compact={compact} />
      {error && <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-start", backgroundColor: c.surface2, borderRadius: 8, padding: 10 }}>
        <Icon name="CircleAlert" size={16} color={c.statusDanger} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={t.meta}>{tr("app.reportIssue.fromTheErrorYouSaw")}{request.at ? ` · ${dateText(new Date(request.at), [], { hour: "2-digit", minute: "2-digit" })}` : ""}</Text>
          <Text selectable numberOfLines={3} style={{ color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: Platform.select({ ios: "Menlo", android: "monospace", default: "ui-monospace, SFMono-Regular, Menlo, monospace" }) }}>{error}</Text>
        </View>
        <Pressable {...hoverTitle(tr("app.reportIssue.removeTheError"))} accessibilityRole="button" accessibilityLabel={tr("app.reportIssue.removeTheError")} hitSlop={8} onPress={() => setError(null)}><Icon name="X" size={14} color={c.foregroundMuted} /></Pressable>
      </View>}
      {subject ? <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-start", backgroundColor: c.surface2, borderRadius: 8, padding: 10 }}>
        <Icon name="Folder" size={14} color={c.foregroundMuted} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={t.body}>{tr("app.reportIssue.about", { workspace: aboutName })}</Text>
          <Text numberOfLines={compact ? 2 : 1} style={t.meta}>{aboutLine(to)}</Text>
        </View>
        <Pressable {...hoverTitle(tr("app.reportIssue.donTInclude", { aboutName: aboutName }))} accessibilityRole="button" accessibilityLabel={tr("app.reportIssue.donTInclude", { aboutName: aboutName })} hitSlop={compact ? 14 : 8} onPress={() => setAboutRemoved(true)}
          style={{ minWidth: compact ? 28 : 16, minHeight: compact ? 28 : 16, alignItems: "center", justifyContent: "center" }}><Icon name="X" size={14} color={c.foregroundMuted} /></Pressable>
      </View> : subjectAvailable && aboutRemoved ? <Pressable accessibilityRole="button" onPress={() => setAboutRemoved(false)} hitSlop={8}
        style={{ flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", minHeight: compact ? 44 : 0 }}>
        <Icon name="Plus" size={14} color={c.foregroundMuted} /><Text style={t.meta}>{tr("app.reportIssue.include", { workspace: aboutName })}</Text>
      </Pressable> : null}
      <DictatedField theme={theme} compact={compact} value={words} onChangeText={setWords} multiline autoFocus={!compact} placeholder={placeholder} accessibilityLabel={tr("app.reportIssue.describeIt")}
        style={{ flex: 1, minHeight: 72, borderWidth: 1, borderColor: c.border, borderRadius: 8, backgroundColor: c.surface0, paddingHorizontal: 12, paddingVertical: 10, color: c.foreground, fontSize: compact ? 14 : 13, lineHeight: compact ? 20 : 18, textAlignVertical: "top" }} />
      {phase.kind === "failed" ? <Text accessibilityRole="alert" numberOfLines={3} style={{ color: c.statusDanger, fontSize: 12, lineHeight: 17 }}>{tr("app.reportIssue.notSent", { error: phase.message })}</Text>
        : <View style={{ flexDirection: "row", gap: 8 }}>
          <Icon name={nowhere ? "Info" : "ShieldCheck"} size={14} color={c.foregroundMuted} />
          <Text numberOfLines={3} style={[t.meta, { flex: 1 }]}>{!place ? " " : nowhere ? tr("app.reportIssue.noProjectToOpenAReportWorkspace") : placeLine(place.project!.title, to)}</Text>
        </View>}
    </View>
  </SheetFrame>;
}

/**
 * The outcome of each report the developer started (filed, not filed, couldn't be filed), as one toast with the
 * issue's link, wherever they are. One watcher per app however many surfaces mount a host: it reads once when the app
 * opens, then every `WATCH_MS` only while a report is still open, and marks what it showed so no other device shows it
 * again. Nothing polls while no report is open.
 */
export const WATCH_MS = 30_000;
let watchers = 0;
let poke: (() => void) | null = null;
/** After a Send: look again soon, and keep looking while the report is open. */
export function watchReports() { poke?.(); }
function useReportOutcomes() {
  const read = useRpc(reportOutcomesRpc);
  const owner = useRef(false);
  useEffect(() => {
    if (watchers++ > 0) return () => { watchers--; };
    owner.current = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const tick = async (shown: string[] = []) => {
      timer = null;
      const r = await read(shown.length ? { seen: shown } : {}).catch(() => null);
      if (stopped || !r) return;
      for (const o of r.outcomes) showOutcome(o);
      if (r.outcomes.length) { void tick(r.outcomes.map(o => o.id)); return; }
      if (r.open > 0) timer = setTimeout(() => void tick(), WATCH_MS);
    };
    poke = () => { if (timer) clearTimeout(timer); timer = setTimeout(() => void tick(), WATCH_MS); };
    void tick();
    return () => { stopped = true; watchers--; poke = null; if (timer) clearTimeout(timer); };
  }, []);
}
type Outcome = { state: "filed" | "link" | "delivered" | "cancelled" | "failed"; title: string; issueTitle: string | null; url: string | null; reason: string | null; where?: string | null };
/** One toast per outcome, in plain words; the link opens the issue. */
export function outcomeToast(o: Outcome, tr: Tr = english): { tone: "success" | "info" | "warning"; message: string; action: string | null } {
  const name = o.issueTitle || o.title;
  if (o.state === "filed") return { tone: "success", message: tr("app.reportIssue.issueFiled", { name: name }), action: o.url ? tr("app.reportIssue.openIssue") : null };
  if (o.state === "link") return { tone: "info", message: tr("app.reportIssue.readyToFileOnGitHubNoGitHub", { name: name }), action: o.url ? tr("app.reportIssue.openOnGitHub") : null };
  // Reports to a workspace on this host (invariant 470): it became a private task there; nothing went to GitHub.
  if (o.state === "delivered") return { tone: "success", message: deliveredToast(o.where ?? null, name), action: null };
  if (o.state === "cancelled") return { tone: "info", message: tr("app.reportIssue.notFiled", { name: name }), action: null };
  return { tone: "warning", message: tr("app.reportIssue.couldnTFile", { name: name, reason: o.reason ? `: ${o.reason}` : "" }), action: null };
}
function showOutcome(o: Outcome) {
  const t = outcomeToast(o, textNow());
  pushToast(t.tone, t.message, t.action && o.url ? [{ label: t.action, onPress: () => void openLink(o.url!) }] : [], { durationMs: 12_000 });
}

/**
 * The sheet's body and its moves, through DialogFrame (invariant 43): on a phone the moves are pinned under the scroll
 * (P2-6: they sat below the fold, so a long Send to list hid Send) through DockedPane, with the bottom inset; on desktop
 * the body scrolls inside the window's height and the moves stay under it, so a short window never hides Send.
 */
function SheetFrame({ compact, footer, submit, children }: { compact: boolean; footer: React.ReactNode | ((s: DockState) => React.ReactNode); submit?: { enabled: boolean; onSubmit: () => void }; children: React.ReactNode }) {
  const scope = submit ? (inner: React.ReactNode) => <SubmitScope enabled={submit.enabled} onSubmit={submit.onSubmit} style={compact ? { flex: 1 } : undefined}>{inner}</SubmitScope> : undefined;
  return <DialogFrame compact={compact} pinOnPhone footer={footer} scope={scope}>{children}</DialogFrame>;
}

function Footer({ children, compact, theme }: { children: React.ReactNode; compact: boolean; theme: Theme }) {
  return <View style={compact
    ? [{ flexDirection: "column-reverse", gap: 8, paddingHorizontal: 16, paddingTop: 8, borderTopWidth: 1, borderTopColor: theme.colors.border, backgroundColor: theme.colors.surface0 }, bottomInset(true)]
    : { flexDirection: "row", justifyContent: "flex-end", gap: 8, paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: 1, borderTopColor: theme.colors.border }}>{children}</View>;
}

/** Mount once per surface (Home, the panel, Settings): the one on screen shows the sheet while a request is open. */
export function ReportSheetHost({ theme, layout, openAgent }: { theme: Theme; layout: PluginHostProps["layout"]; openAgent?: (agentId: string) => void }) {
  const tr = useText();
  useReportOutcomes();
  const { request, probe } = slot.useHost();
  if (!request) return probe;
  return <><Modal title={tr("app.reportIssue.reportAnIssue")} open onOpenChange={next => { if (!next) close(); }}>
    <ReportSheet key={request.token} request={request} theme={theme} layout={layout} openAgent={openAgent} onClose={close} />
  </Modal>{probe}</>;
}
