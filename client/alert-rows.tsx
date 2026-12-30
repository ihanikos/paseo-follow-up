import { useText } from "./i18n";
import { useMemo, useState } from "react";
import { View } from "react-native";
import { useRoutedRpc as useRpc } from "./fleet";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { approvalActRpc } from "../shared/contracts";
import { AlertAction } from "./alert-press";
import { approvalIdOf } from "../shared/approvals";
import { resyncLists } from "./live-copies";
import { alertId, alertRowWords, type Alert } from "../shared/alerts";
import { isSecretRowKey } from "../shared/secret-requests";
import { age } from "../shared/inbox";
import { PagedRows } from "./paged-list";
import { Pressable, Text } from "./text";
import { BarBtn } from "./action-row";
import { useStartSetup } from "./source-setup";
import { INVITE_KEY, isInvite } from "../shared/source-setup";
import { isDeployCheckRow } from "../shared/deploy-wait";
import { DismissX, useDismiss } from "./dismiss";
import { runAction } from "./toast-store";
import type { Theme } from "./kit";
import { isStillNeeded } from "../shared/still-needed-setting";
import { StillNeededRow, type AskDeps } from "./still-needed";
import { ArchiveReviewCard } from "./archive-review";
import type { ItemReplyOf } from "./item-reply";
import { NeedsAsk } from "./needs-row";

/** Under this, a row's title, line and button don't fit beside each other. */
const NARROW_ROW = 600;
/**
 * Other plugins' Home-level rows (shared/alerts.ts, invariant 262): what a plugin needs the developer for with no
 * workspace Follow-up tracks. They head Needs you, critical first, shaped like Home's rows: the glyph (red for
 * critical, amber for a warning), the plugin's own title, its detail, at most one button that runs the plugin's own
 * action, the age, and the two-click Remove of every Needs-you item (follow.dismiss `alert`). A failed button says why
 * on the row until the plugin sends the item again or clears it. Words are the plugin's; Follow-up adds none.
 */
export function AlertRows({ theme, compact, stacked: stackedList = compact, alerts, titleOf, onDismissed, openAgent, openShipping, askDeps }: {
  /** What the Still needed? row draws its old asks with. */
  askDeps?: AskDeps;
  theme: Theme; compact: boolean;
  /** Title, line and button on their own lines (phones, the narrow sidebar view, and any list under NARROW_ROW). */
  stacked?: boolean;
  alerts: readonly Alert[];
  /** A workspace's title, for an item about a workspace Follow-up doesn't track ("In acme-web"). */
  titleOf?: (workspaceId: string) => string | null;
  /** After a press or a Remove; `force`: the row was already gone, so Home's rows read again even with the feed up. */
  onDismissed: (force?: boolean) => void;
  /** Opens the item's agent when it names one and has no button of its own. */
  openAgent?: (agentId: string) => void;
  /** Opens Settings where the deploy check shows (Pull requests, its repositories). */
  openShipping?: () => void;
}) {
  const tr = useText();
  const c = theme.colors;
  const dismiss = useDismiss(onDismissed);
  const decide = useRpc(approvalActRpc);
  const toast = useToast();
  // The sources invite's Set up starts setup with the Overseer and opens its panel (client/source-setup.tsx).
  const { start: startSetup } = useStartSetup();
  const now = Date.now();
  const items = useMemo(() => [...alerts], [alerts]);
  // The invite's Remove armed: its Set up steps aside, so the Keep/Remove pair never slides over the green button.
  const [inviteArmed, setInviteArmed] = useState(false);
  // Home's list narrows beside the sidebar view and the Assistant: one line there cuts the title to a word.
  const [width, setWidth] = useState(0);
  const [opened, setOpened] = useState<readonly string[]>([]);
  const stacked = stackedList || (width > 0 && width < NARROW_ROW);
  if (!items.length) return null;
  return <PagedRows items={items} theme={theme} compact={compact} noun={tr("app.alertRows.items")} row={a => {
    const id = alertId(a);
    // Old tasks (shared/still-needed.ts, one-row-for-old-tasks): one row, opened to Keep or Drop each task.
    if (isStillNeeded(a)) return <StillNeededRow key={id} theme={theme} compact={compact} stacked={stackedList} alert={a} index={items.indexOf(a)} askDeps={askDeps} onAnswered={() => onDismissed(true)} />;
    if (a.review) return <ArchiveReviewCard key={id} theme={theme} compact={compact} stacked={stackedList} view={a.review} openAgent={openAgent}
      reply={a.canReply ? { target: { alert: id }, title: a.title, repliedAt: a.repliedAt } : null} onChanged={() => onDismissed(true)} />;
    const words = alertRowWords(a, a.workspaceId ? titleOf?.(a.workspaceId) ?? null : null);
    const critical = a.severity === "critical";
    const tone = critical ? c.statusDanger : c.statusWarning;
    const when = age(a.since, now);
    // A row already gone (its plugin cleared it; this screen was behind): every list reads whole and the toast says so (invariant 290).
    const invite = isInvite(a);
    // A secret an agent asked for (shared/secret-requests.ts): the masked field and Write, with a key glyph.
    const secret = a.source === "follow-up" && isSecretRowKey(a.key);
    // What is missing, and why an agent wants a secret, read whole: the developer decides on it. A long one on a press, with its mark.
    const whole = secret || isDeployCheckRow(a);
    // Closed, no row is over two workspace rows (nothing-opens-itself-in-needs-you); one that failed gives its room to why.
    const most = words.failed ? 1 : whole && stacked === stackedList ? 3 : 2, letters = Math.max(200, (width || 300) - (stacked ? 60 : 440)) / 6.2;
    const cut = (whole || stacked) && (words.line ?? "").split("\n").reduce((n, l) => n + Math.ceil(l.length / letters || 1), 0) > most, read = opened.includes(id);
    const said = <Text numberOfLines={read ? undefined : most} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: compact ? 13 : 12, lineHeight: compact ? 18 : 16 }}>{words.line}</Text>;
    const line = !words.line ? null : !cut ? said : <Pressable accessibilityRole="button" aria-expanded={read} accessibilityLabel={words.line} hitSlop={6} onPress={() => setOpened(o => read ? o.filter(x => x !== id) : [...o, id])}
      style={{ flexDirection: "row", alignItems: "flex-end", gap: 6 }}>{said}<Icon name={read ? "ChevronUp" : "ChevronDown"} size={14} color={c.foregroundMuted} /></Pressable>;
    const run = () => void startSetup();
    // An agent's request to install or start outside code (shared/approvals.ts, invariant 310): Approve runs it, Decline
    // drops it; both are the developer's only, and the row has no Remove of its own (Decline is its Remove).
    const approval = approvalIdOf(a);
    const choose = (decision: "approve" | "decline") => void runAction({ label: decision === "approve" ? tr("app.alertRows.approve") : tr("app.alertRows.decline"), toast, run: () => decide({ id: approval!, decision }), success: r => r.ok ? r.text : null,
      onSuccess: r => { if (r.gone) resyncLists(); if (!r.ok) toast.show(r.text, { variant: r.gone ? "info" : "warning" }); onDismissed(true); }, failure: decision === "approve" ? tr("app.alertRows.couldnTApproveIt") : tr("app.alertRows.couldnTDeclineIt") }, `approval:${approval}:${decision}`);
    const button = approval
      ? <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <BarBtn c={c} compact={compact} small primary disabled={false} b={{ name: tr("app.alertRows.approve"), icon: "Check", key: null }} onPress={() => choose("approve")} />
          <BarBtn c={c} compact={compact} small primary={false} disabled={false} b={{ name: tr("app.alertRows.decline"), icon: "X", key: null }} onPress={() => choose("decline")} />
        </View>
      : invite && inviteArmed ? null
      : a.action && invite && a.key === INVITE_KEY
      ? <BarBtn c={c} compact={compact} small primary disabled={false} b={{ name: a.action.label, icon: "Plug", key: null }} onPress={run} />
      // Another plugin's button: a link it opens, one input before it (client/alert-press.tsx).
      : a.action
      ? <AlertAction theme={theme} compact={compact} id={id} action={a.action} workspaceId={a.workspaceId}
          after={r => onDismissed(!!r.gone)}
          button={(press, busy, shape) => <BarBtn c={c} compact={compact} small primary={critical || invite} disabled={busy} b={{ name: shape.label, icon: invite ? "Plug" : secret ? "KeyRound" : shape.link ? "ExternalLink" : shape.submits ? "Check" : critical ? "Zap" : "Wrench", key: null }} onPress={press} />} />
      : openShipping && isDeployCheckRow(a)
      ? <BarBtn c={c} compact={compact} small primary={false} disabled={false} b={{ name: tr("app.alertRows.openSettings"), icon: "Settings", key: null }} onPress={openShipping} />
      : a.agentId && openAgent ? <BarBtn c={c} compact={compact} small primary={false} disabled={false} b={{ name: tr("app.alertRows.openChat"), icon: "MessageSquare", key: null }} onPress={() => openAgent(a.agentId!)} /> : null;
    const x = approval ? null : <DismissX theme={theme} compact={compact} label={tr("app.alertRows.remove", { alert: a.title })} onArmed={invite ? setInviteArmed : undefined} onPress={() => dismiss({ alert: id }, { restore: { need: a as unknown as { key: string }, index: items.indexOf(a) } })} />;
    // Reply (everything-in-needs-you-takes-a-reply): beside the row's own button, its field under the row.
    const reply: ItemReplyOf | null = a.canReply ? { target: { alert: id }, title: a.title, repliedAt: a.repliedAt,
      secret: a.action?.field?.secret ? { id, name: a.action.field.label } : null } : null;
    const failed = words.failed ? <Text numberOfLines={2} style={{ color: c.statusDanger, fontSize: compact ? 13 : 12, lineHeight: compact ? 18 : 16 }}>{words.failed}</Text> : null;
    return <NeedsAsk key={id} theme={theme} compact={compact} stacked={stacked} narrow={stackedList} tone={tone} title={words.title} titleLines={a.action?.field && !stackedList ? 1 : 2} when={when} x={x} button={button} reply={reply}
      icon={approval ? "ShieldQuestion" : invite ? "Plug" : secret ? "KeyRound" : critical ? "OctagonAlert" : "TriangleAlert"} label={tr("app.alertRows.needsYou", { alert: words.label })}
      onLayout={e => { const w = Math.round(e.nativeEvent.layout.width); if (w > 0) setWidth(w); }}
      // A row with a field keeps room for its title before the field takes the rest.
      wide={<View style={{ flex: 1, minWidth: a.action?.field ? 200 : 0, gap: 1 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ flexShrink: 0, maxWidth: reply ? "85%" : "60%", color: c.foreground, fontSize: 13, fontWeight: "500" }}>{words.title}</Text>
          {!whole && words.line && <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 12 }}>{words.line}</Text>}
        </View>
        {whole && line}
        {failed}
      </View>}>
      {line}
      {failed}
    </NeedsAsk>;
  }} />;
}
