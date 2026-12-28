import { useText } from "./i18n";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { View } from "react-native";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useRoutedRpc as useRpc } from "./fleet";
import { answerStillNeededRpc, hideStillNeededRpc } from "../shared/contracts";
import { ALERTS } from "../shared/optimistic-removals";
import { STILL_NEEDED_KEY, STILL_NEEDED_SOURCE, quietAge, type StillNeededAfter } from "../shared/still-needed-setting";
import { age } from "../shared/inbox";
import type { Alert, StillNeededAsk } from "../shared/alerts";
import { isOpen } from "../shared/questions";
import type { BriefDeps } from "./brief";
import { PagedRows } from "./paged-list";
import { RichText } from "./rich-text";
import { Pressable, Text } from "./text";
import { BarBtn } from "./action-row";
import { DISMISS_UNDO_MS, DismissX, RevealScope, useDismiss } from "./dismiss";
import { confirmRemoval, dropRemoval, hideNow, restoreNow } from "./pending-removals";
import { hasToastHost, pushToast, runAction } from "./toast-store";
import type { Theme } from "./kit";
import { withAlpha } from "./theme";
import { ClosedAsks } from "./closed-asks";
import { Line } from "./still-needed-line";
import { ItemReplyForm, ItemReplyLink, type ItemReplyOf } from "./item-reply";

/**
 * The Still needed? row (shared/still-needed.ts, one-row-for-old-tasks): every task nobody touched for the setting's
 * days, in one Needs-you row at the head of Home. Folded, it says how many; open, each task is a line with its title,
 * its workspace and how long it has been quiet, and Keep (quiet for another period) and Drop (waived with a note).
 * Old asks (old-asks-join-still-needed) are in it whole, answered where they stand, with the same Keep and Drop.
 * Its x hides the row, never a task (the-still-needed-row-can-be-hidden, tasks-are-never-dropped-silently): it opens a
 * line under the row with Hide for 2 weeks and Don't ask again, both on the click with Undo in the toast. Each press goes to the host that owns the task's workspace (fleet routing).
 */
const ROW = [ALERTS, `${STILL_NEEDED_SOURCE}/${STILL_NEEDED_KEY}`] as const;
/** What draws the row's asks: the stores that say which still stand, and the card (none in the narrow sidebar, where a press opens it). */
export type AskDeps = Pick<BriefDeps, "workspace" | "live" | "row"> & { draw?(a: StillNeededAsk): ReactNode; open?(a: StillNeededAsk): void };
const noLive = () => () => undefined, noVersion = () => 0;
export function StillNeededRow({ theme, compact, stacked, alert, index = 0, onAnswered, askDeps }: {
  askDeps?: AskDeps;
  theme: Theme; compact: boolean; stacked: boolean; alert: Alert;
  /** The row's place among Home's rows, for Undo. */
  index?: number;
  /** After an answer: Home's rows read again (the row's count, or the row gone). */
  onAnswered: () => void;
}) {
  const tr = useText();
  const c = theme.colors;
  const toast = useToast();
  const answer = useRpc(answerStillNeededRpc);
  const hideRow = useRpc(hideStillNeededRpc);
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [done, setDone] = useState<ReadonlySet<string>>(new Set());
  const undo = (after: StillNeededAfter) => void runAction({ label: tr("needsYou.dismiss.undo"), toast,
    optimistic: () => { restoreNow(...ROW, { need: alert as unknown as { key: string }, index }); return { confirm: () => confirmRemoval(...ROW), drop: () => dropRemoval(...ROW) }; },
    run: () => hideRow({ hide: "show", after }), onSuccess: onAnswered, failure: tr("app.stillNeeded.couldnTShowIt"),
    success: tr("needsYou.dismiss.isBackInNeedsYou", { subject: alert.title.charAt(0), detail: alert.title.slice(1) }) }, "still-needed:row");
  const hide = (choice: "2w" | "never") => void runAction({ label: choice === "2w" ? tr("app.stillNeeded.hideTwoWeeks") : tr("app.stillNeeded.dontAskAgain"), toast,
    optimistic: () => { hideNow(...ROW); return { confirm: () => confirmRemoval(...ROW), drop: () => dropRemoval(...ROW) }; },
    run: () => hideRow({ hide: choice }), onSuccess: onAnswered, failure: tr("app.stillNeeded.couldnTHideIt"),
    success: r => {
      const message = choice === "2w" ? tr("app.stillNeeded.hiddenTwoWeeks") : tr("app.stillNeeded.wontAskAgain");
      if (!hasToastHost()) return message;
      pushToast("success", message, [{ label: tr("needsYou.dismiss.undo"), onPress: () => undo(r.was) }], { durationMs: DISMISS_UNDO_MS, keep: true });
      return null;
    } }, "still-needed:row");
  const dismiss = useDismiss(onAnswered);
  const tasks = (alert.tasks ?? []).filter(t => !done.has(`${t.workspaceId}:${t.obligationId}`));
  useSyncExternalStore(askDeps?.live?.subscribe ?? noLive, askDeps?.live?.version ?? noVersion, askDeps?.live?.version ?? noVersion);
  // An answer or a Drop takes the ask out of the stores on its click, and a refusal or Undo puts it back.
  const stands = (a: StillNeededAsk) => {
    if (done.has(a.id)) return false;
    if (!a.questionId) return !a.agentId || !askDeps?.row || !!askDeps.row(a.agentId)?.needs;
    // The list carries every open question, so one it lacks is settled.
    const w = a.workspaceId ? askDeps?.workspace(a.workspaceId) : null, q = w?.questions.find(x => x.id === a.questionId);
    return !w || !!q && isOpen(q);
  };
  const asks = (alert.asks ?? []).filter(stands);
  const tone = c.statusWarning;
  const when = age(alert.since, Date.now());
  /** `it`: what the answer names, `id` its line. */
  const press = (id: string, it: { ask: string } | { workspaceId: string; obligationId: string; expectedRevision: number }, choice: "keep" | "drop") => void runAction({
    label: choice === "keep" ? tr("app.stillNeeded.keep") : tr("app.stillNeeded.drop"), toast,
    run: () => answer({ ...it, answer: choice }), success: r => r.text,
    // Off the row on the click, back if the server refuses (a-click-draws-in-its-frame).
    optimistic: () => {
      setDone(s => new Set([...s, id]));
      return { confirm() {}, drop: () => setDone(s => new Set([...s].filter(x => x !== id))) };
    },
    onSuccess: onAnswered,
    failure: choice === "keep" ? tr("app.stillNeeded.couldnTKeepIt") : tr("app.stillNeeded.couldnTDropIt"),
  }, `still-needed:${id}`);
  const drop = (a: StillNeededAsk) => dismiss(a.questionId ? { workspaceId: a.workspaceId!, key: `question:${a.questionId}` } : { agentId: a.agentId! });
  if (!tasks.length && !asks.length) return null;
  const buttons = (keep: () => void, no: () => void) => <>
    <BarBtn c={c} compact={compact} small primary={false} disabled={false} b={{ name: tr("app.stillNeeded.keep"), icon: "Check", key: null }} onPress={keep} />
    <BarBtn c={c} compact={compact} small primary={false} disabled={false} b={{ name: tr("app.stillNeeded.drop"), icon: "X", key: null }} onPress={no} />
  </>;
  const look = { c, compact, stacked };
  const askRow = (a: StillNeededAsk, i: number) => {
    const card = askDeps?.draw?.(a);
    // A card says its own title; a question's is said here. With no card to draw, a press opens the ask.
    return <Line key={a.id} {...look} first={!i} label={`${a.title}, ${a.where}`} meta={a.where} below={!!card}
      title={!card ? <Pressable accessibilityRole="button" onPress={() => askDeps?.open?.(a)}><Text numberOfLines={3} style={{ color: c.foreground, fontSize: 13 }}>{a.title}</Text></Pressable>
        : a.questionId && <RichText style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>{a.title}</RichText>}
      acts={buttons(() => press(a.id, { ask: a.id }, "keep"), () => drop(a))}>{card}</Line>;
  };
  const choice = (name: string, value: "2w" | "never") => <BarBtn c={c} compact={compact} small primary={false} disabled={false} b={{ name, icon: "", key: null }} onPress={() => hide(value)} />;
  const x = <DismissX theme={theme} compact={compact} label={tr("app.stillNeeded.hideRow", { alert: alert.title })} ask={{ open: asking, toggle: () => setAsking(a => !a) }} />;
  const inset = { paddingLeft: compact ? 42 : stacked ? 38 : 42, paddingRight: stacked && !compact ? 12 : 16 };
  const toggle = <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={open ? tr("app.stillNeeded.closeTasks") : asks.length ? alert.title : tr("app.stillNeeded.showTasks", { count: tasks.length })}
    onPress={() => setOpen(o => !o)} hitSlop={6}
    style={(s: { hovered?: boolean; pressed?: boolean }) => ({ flexDirection: "row", alignItems: "center", gap: 4, minHeight: compact ? 44 : 28, paddingHorizontal: 8, borderRadius: 6, backgroundColor: s.pressed ? c.surface2 : s.hovered ? c.surface1 : "transparent" })}>
    <Text style={{ color: c.foreground, fontSize: compact ? 14 : 12, fontWeight: "500" }}>{open ? tr("app.stillNeeded.close") : tr("app.stillNeeded.review")}</Text>
    <Icon name={open ? "ChevronUp" : "ChevronDown"} size={14} color={c.foregroundMuted} />
  </Pressable>;
  const glyph = <View style={{ width: compact ? 18 : 16, alignItems: "center", paddingTop: compact || stacked ? 2 : 0 }}><Icon name="ListChecks" size={compact ? 17 : 15} color={tone} /></View>;
  const head = stacked
    ? <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
          <Text numberOfLines={2} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: compact ? 15 : 13, lineHeight: compact ? 20 : 18, fontWeight: "500" }}>{alert.title}</Text>
          <Text style={{ color: c.foregroundMuted, fontSize: 12, paddingTop: 2, fontVariant: ["tabular-nums"] }}>{when}</Text>
        </View>
        {alert.detail && <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: compact ? 13 : 12, lineHeight: compact ? 18 : 16 }}>{alert.detail}</Text>}
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, marginTop: compact ? 4 : 2, marginLeft: -8 }}>{toggle}{x}</View>
      </View>
    : <>
        <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text numberOfLines={1} style={{ flexShrink: 0, maxWidth: "100%", color: c.foreground, fontSize: 13, fontWeight: "500" }}>{alert.title}</Text>
          {alert.detail && <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 12 }}>{alert.detail}</Text>}
        </View>
        {toggle}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Text style={{ color: c.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"] }}>{when}</Text>
          {x}
        </View>
      </>;
  return <RevealScope accessibilityLabel={tr("app.alertRows.needsYou", { alert: alert.title })}
    style={{ borderLeftWidth: 2, borderLeftColor: withAlpha(tone, 0.9), ...(compact ? { borderBottomWidth: 1, borderBottomColor: withAlpha(c.border, 0.6) } : {}) }}>
    <View style={{ flexDirection: "row", alignItems: stacked ? "flex-start" : "center", gap: 10, minHeight: compact ? 56 : 46, paddingLeft: compact ? 14 : stacked ? 12 : 16, paddingRight: stacked && !compact ? 12 : 16, paddingVertical: compact ? 12 : stacked ? 8 : 5 }}>
      {glyph}
      {head}
    </View>
    {/* A line of its own, so the x and the title never move, however narrow the row. */}
    {asking && <View style={{ ...inset, flexDirection: "row", flexWrap: "wrap", gap: 6, paddingBottom: compact ? 12 : 8 }}>
      {choice(tr("app.stillNeeded.hideTwoWeeks"), "2w")}{choice(tr("app.stillNeeded.dontAskAgain"), "never")}
    </View>}
    {open && <View accessibilityRole="list" style={{ ...inset, paddingBottom: compact ? 10 : 8, gap: compact ? 0 : 2 }}>
      {/* Whole asks are tall, so a page at a time. */}
      <PagedRows items={asks} theme={theme} compact={compact} noun={tr("app.alertRows.items")} row={askRow} />
      {tasks.map((t, i) => {
        const reply: ItemReplyOf = { target: { workspaceId: t.workspaceId, task: t.obligationId }, title: t.title, repliedAt: t.repliedAt };
        const id = `${t.workspaceId}:${t.obligationId}`, age = quietAge(t.quietDays), it = { workspaceId: t.workspaceId, obligationId: t.obligationId, expectedRevision: t.revision };
        const link = <ItemReplyLink reply={reply} theme={theme} compact={compact} />;
        return <Line key={id} {...look} first={!i && !asks.length} label={tr("app.stillNeeded.taskLabel", { title: t.title, workspace: t.workspaceTitle, age })} title={t.title}
          meta={tr("app.stillNeeded.whereAndAge", { workspace: t.workspaceTitle, age })}
          acts={<>{!stacked && link}{buttons(() => press(id, it, "keep"), () => press(id, it, "drop"))}{stacked && <View style={{ marginLeft: 6 }}>{link}</View>}</>}>
          <ItemReplyForm reply={reply} theme={theme} compact={compact} style={{ marginTop: 8 }} />
          {t.ask && stands(t.ask) && askDeps?.draw?.(t.ask)}
        </Line>; })}
      <ClosedAsks theme={theme} compact={compact} onUndone={onAnswered} />
    </View>}
  </RevealScope>;
}
