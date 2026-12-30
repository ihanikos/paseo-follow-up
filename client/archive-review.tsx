import { useState } from "react";
import { View } from "react-native";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { archiveReviewActRpc, archiveReviewPickRpc } from "../shared/contracts";
import { VERDICTS, reviewCounts, rowOpen, type ReviewRow, type ReviewView, type Verdict } from "../shared/archive-review";
import { BarBtn } from "./action-row";
import { ArchiveConfirm } from "./archive-all";
import { DISMISS_UNDO_MS, DismissX, RevealScope } from "./dismiss";
import { useRoutedRpc as useRpc } from "./fleet";
import { useText } from "./i18n";
import { ItemReplyForm, ItemReplyLink, type ItemReplyOf } from "./item-reply";
import { Button, type Theme } from "./kit";
import { Spinner } from "./motion";
import { NeedsRow } from "./needs-row";
import { RichText } from "./rich-text";
import { useSteadyWidth } from "./steady-width";
import { Pressable, Text } from "./text";
import { withAlpha } from "./theme";
import { hasToastHost, pushToast, runAction } from "./toast-store";
import { useViewChoice } from "./view-choice";

/**
 * The weekly archive review in Needs you (shared/archive-review.ts): one row that says how many there are, closed until
 * a press opens it (`nothing-opens-itself-in-needs-you`); it stays open or closed for that week's review. Open: Proven
 * safe, Loose ends and Can't prove, each workspace with the reviewer's one line, Archive and Keep; its title opens its
 * chat. Archive N proven opens a confirm with every one of them in view, and sends exactly those; a row's own Archive
 * sends that one; a loose end's says what is open and asks once more (`review-archives-only-picks`). What stayed says why
 * on its row. The reviewer read other people's words, so its line is plain text: nothing in it is a link to press.
 */
const FIRST = 3;
/** Each group's glyph; and the order of its rows: one that needs a look is never under the fold, what is settled goes last. */
const GLYPH = { proven: "Check", loose_ends: "CircleAlert", cant_prove: "CircleHelp" };
const ORDER = { stayed: 0, archiving: 1, open: 2, archived: 3 };
/** Narrower than this, a row puts its words and buttons under its title: beside three buttons they need the rest. */
const BESIDE = 560;
export function ArchiveReviewCard({ theme, compact, stacked: narrow, view, reply = null, openAgent, onChanged }: {
  theme: Theme; compact: boolean; stacked: boolean; view: ReviewView;
  /** Its Reply, while somebody can answer it: the words go to the Assistant (everything-in-needs-you-takes-a-reply). */
  reply?: ItemReplyOf | null; openAgent?: (agentId: string) => void; onChanged: () => void;
}) {
  const tr = useText();
  const c = theme.colors;
  // By the card's own width: Home's column is as narrow as the sidebar beside an open pane.
  const [width, setWidth] = useSteadyWidth(0);
  const stacked = narrow || width > 0 && width < BESIDE;
  const toast = useToast();
  const pick = useRpc(archiveReviewPickRpc);
  const act = useRpc(archiveReviewActRpc);
  const [kept, keepOpen] = useViewChoice<string | null>("archive_review_open", null);
  const open = kept === view.id;
  const [whole, setWhole] = useState<readonly Verdict[]>([]);
  /** What asks before it archives: every Proven row (`proven`), or one loose end by its id. */
  const [asking, setAsking] = useState<string | null>(null);
  // Drawn in the click's frame, by what was clicked: a kept row (or the closed card) is gone, and a picked one reads
  // Archiving while the worker's copy is still the one it was picked from.
  const [clicked, setClicked] = useState<readonly string[]>([]);
  const gone = (id: string) => `${view.id}:${id}`, sent = (r: ReviewRow) => `${gone(r.workspaceId)}:${r.state}:${r.note}`;
  const rows = view.rows.filter(r => !clicked.includes(gone(r.workspaceId))).map(r => clicked.includes(sent(r)) ? { ...r, state: "archiving" as const, note: null } : r);
  const run = (label: string, work: () => Promise<unknown>, draws: readonly string[] = [], success: string | (() => string | null) | null = null) => {
    const drop = () => setClicked(k => k.filter(x => !draws.includes(x)));
    void runAction({ label, toast, run: work, success, failure: tr("app.archiveReview.failedToSave"), onSuccess: onChanged,
      optimistic: () => { setClicked(k => [...k, ...draws]); return { confirm() {}, drop }; } }, `archive-review:${label}:${draws.join()}`);
    return drop;
  };
  const archive = (picked: readonly ReviewRow[], anyway = false) => {
    setAsking(null);
    // The worker's answer shows long before this; it only frees a retry that came back with the same words.
    setTimeout(run(tr("app.archiveReview.archive"), () => pick({ review: view.id, workspaceIds: picked.map(r => r.workspaceId), ...(anyway ? { anyway } : {}) }), picked.map(sent)), 15_000);
  };
  const pad = compact ? 14 : stacked ? 12 : 16;
  const muted = { color: c.foregroundMuted, fontSize: compact ? 13 : 12, lineHeight: compact ? 18 : 16 } as const;
  const strong = { color: c.foreground, fontSize: compact ? 15 : 13, lineHeight: compact ? 20 : 18, fontWeight: "600" } as const;
  const part = { paddingHorizontal: pad, paddingVertical: 6, borderTopWidth: 1, borderTopColor: withAlpha(c.border, 0.6) };
  const button = (name: string, onPress: () => void) => <BarBtn key={name} c={c} compact={compact} small primary={false} disabled={false} b={{ name, icon: "", key: null }} onPress={onPress} />;

  const line = (r: ReviewRow) => {
    const waits = rowOpen(r), loose = r.verdict === "loose_ends", said = r.note ?? r.line;
    const words = [waits ? said : r.state === "archived" ? tr("app.archiveReview.archived") : tr("app.archiveReview.archiving"), !waits && r.note, r.suggested && tr("app.archiveReview.suggested")].filter(Boolean).join(" · ");
    const why = <Text style={{ ...muted, ...(stacked ? {} : { flex: 1 }), ...(r.state === "stayed" || (waits && loose) ? { color: c.statusWarning } : {}) }}>{words}</Text>;
    const chat = r.agentId && openAgent ? () => openAgent(r.agentId!) : undefined;
    return <View key={r.workspaceId} testID={`archive-review-${r.state}`} style={{ paddingVertical: compact ? 6 : 4, borderTopWidth: 1, borderTopColor: withAlpha(c.border, 0.5) }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: compact ? 44 : 32 }}>
        <Pressable accessibilityRole={chat ? "button" : undefined} accessibilityLabel={chat && `${tr("app.archiveReview.open")}: ${r.title}`} disabled={!chat} onPress={chat} style={stacked ? { flex: 1, minWidth: 0 } : { flexShrink: 0, maxWidth: "45%" }}>
          <RichText plain numberOfLines={2} style={{ ...strong, lineHeight: compact ? 19 : 16, fontWeight: "500", ...(waits ? {} : { color: c.foregroundMuted }) }}>{r.title}</RichText>
        </Pressable>
        {!stacked && why}
        {r.state === "archiving" ? <Spinner color={c.foregroundMuted} label={words} /> : waits && asking !== r.workspaceId && <View style={{ flexDirection: "row", gap: 6 }}>
          {button(tr("app.archiveReview.archive"), () => loose ? setAsking(r.workspaceId) : archive([r]))}
          {button(tr("app.archiveReview.keep"), () => run(tr("app.archiveReview.keep"), () => act({ action: "keep", workspaceIds: [r.workspaceId] }), [gone(r.workspaceId)]))}
        </View>}
      </View>
      {stacked && why}
      {waits && asking === r.workspaceId && <ArchiveConfirm testID="archive-review-loose" theme={theme} big={compact} count={1} question={`${r.line.replace(/\.$/, "")}. ${tr("app.archiveReview.anyway")}`}
        lines={[tr("needsYou.rowMenu.itsAgentsStopItsTerminalsCloseAndIt"), ...(r.folderStays ? [tr("needsYou.rowMenu.itsFolderStaysAndPaseoCanRestore")] : [tr("app.archiveReview.deletes"), tr("app.archiveReview.without")])]} title={tr("app.archiveReview.archive")} style={{ marginTop: 6 }} onGo={() => archive([r], true)} onCancel={() => setAsking(null)} />}
    </View>;
  };

  const group = (verdict: Verdict) => {
    const all = rows.filter(r => r.verdict === verdict).sort((a, b) => ORDER[a.state] - ORDER[b.state]);
    if (!all.length) return null;
    const ready = verdict === "proven" ? all.filter(r => r.state === "open") : [], count = ready.length;
    // The confirm shows every workspace it archives.
    const confirming = asking === "proven" && count > 0;
    const shown = confirming || whole.includes(verdict) ? all : all.filter((r, i) => i < FIRST || r.state === "stayed");
    const title = tr("app.archiveReview.archiveProven", { count });
    return <View key={verdict} style={part}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: compact ? 44 : 34 }}>
        <Icon name={GLYPH[verdict]} size={14} color={verdict === "proven" ? c.statusSuccess : verdict === "loose_ends" ? c.statusWarning : c.foregroundMuted} />
        <Text style={{ ...strong, fontSize: 13 }}>{verdict === "proven" ? tr("app.archiveReview.proven") : verdict === "loose_ends" ? tr("app.archiveReview.loose_ends") : tr("app.archiveReview.cant_prove")}</Text>
        <Text style={{ ...muted, flex: 1 }}>{all.length}</Text>
        {count > 0 && !confirming && <Button testID="archive-review-archive" theme={theme} compact={compact} kind="primary" title={title} onPress={() => setAsking("proven")} />}
      </View>
      {confirming && <ArchiveConfirm testID="archive-review" theme={theme} big={compact} count={count} title={title} onGo={() => archive(ready)} onCancel={() => setAsking(null)} />}
      {shown.map(line)}
      {shown.length < all.length && <Pressable accessibilityRole="button" onPress={() => setWhole(o => [...o, verdict])} style={{ minHeight: compact ? 44 : 28, justifyContent: "center", alignSelf: "flex-start" }}>
        <Text style={muted}>{tr("app.archiveReview.more", { count: all.length - shown.length })}</Text>
      </Pressable>}
    </View>;
  };

  const failed = view.state === "failed", dismissed = tr("app.archiveReview.dismissed", { when: view.when ?? "" });
  if (clicked.includes(view.id) || !(failed || rows.length)) return null;
  const { proven, loose_ends, cant_prove } = reviewCounts(rows);
  const about = failed ? tr("app.archiveReview.failed") : [proven && tr("app.archiveReview.ready", { count: proven }), loose_ends && tr("app.archiveReview.loose", { count: loose_ends }), cant_prove && tr("app.archiveReview.unclear", { count: cant_prove })].filter(Boolean).join(", ") || tr("app.archiveReview.archiving");
  const again = tr("app.archiveReview.again"), hide = tr("app.archiveReview.hide");
  const back = () => run(tr("needsYou.dismiss.undo"), () => act({ action: "open" }), [], () => { setClicked(k => k.filter(x => x !== view.id)); return null; });
  // The x: where the review went, and Undo while it can still be this one.
  const said = () => { if (!hasToastHost()) return dismissed; pushToast("success", dismissed, [{ label: tr("needsYou.dismiss.undo"), onPress: back }], { durationMs: DISMISS_UNDO_MS, keep: true }); return null; };
  return <RevealScope accessibilityLabel={`${tr("app.archiveReview.title")}. ${about}`} onLayout={e => setWidth(e.nativeEvent.layout.width)} style={{ borderLeftWidth: 2, borderLeftColor: "transparent", ...(compact || open ? { borderBottomWidth: 1, borderBottomColor: withAlpha(c.border, 0.6) } : {}) }}>
    <NeedsRow testID="archive-review" theme={theme} compact={compact} stacked={narrow} icon="Archive" color={failed ? c.statusWarning : c.foregroundMuted} title={tr("app.archiveReview.title")} line={about} open={open} onPress={() => keepOpen(open ? null : view.id)}>
      {failed && button(again, () => run(again, () => act({ action: "start" }), [view.id], tr("app.archiveReview.started")))}
      <DismissX theme={theme} compact={compact} label={hide} onPress={() => run(hide, () => act({ action: "close" }), [view.id], said)} />
    </NeedsRow>
    {open && <>
      {VERDICTS.map(group)}
      <View style={{ ...part, gap: 6 }}>
        <Text style={muted}>{failed ? tr("app.archiveReview.why", { reason: view.reason ?? "" }) : [tr("app.archiveReview.checked", { count: view.count }), view.when && tr("app.archiveReview.foot", { when: view.when }), view.later > 0 && tr("app.archiveReview.later", { count: view.later })].filter(Boolean).join(" · ")}</Text>
        {reply && <><ItemReplyLink reply={reply} theme={theme} compact={compact} /><ItemReplyForm reply={reply} theme={theme} compact={compact} /></>}
      </View>
    </>}
  </RevealScope>;
}
