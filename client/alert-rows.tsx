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
import { Text } from "./text";
import { BarBtn } from "./action-row";
import { useStartSetup } from "./source-setup";
import { INVITE_KEY } from "../shared/source-setup";
import { isDeployCheckRow } from "../shared/deploy-wait";
import { DismissX, RevealScope, useDismiss } from "./dismiss";
import { runAction } from "./toast-store";
import type { Theme } from "./kit";
import { withAlpha } from "./theme";
import { isStillNeeded } from "../shared/still-needed-setting";
import { StillNeededRow, type AskDeps } from "./still-needed";
import { ArchiveReviewCard } from "./archive-review";
import { ItemReplyForm, ItemReplyLink, type ItemReplyOf } from "./item-reply";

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
    const invite = a.source === "follow-up" && a.key === INVITE_KEY;
    // A secret an agent asked for (shared/secret-requests.ts): the masked field and Write, with a key glyph.
    const secret = a.source === "follow-up" && isSecretRowKey(a.key);
    // What is missing reads whole: a cut line ends right before the names.
    const whole = secret || isDeployCheckRow(a);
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
      : a.action && invite
      ? <BarBtn c={c} compact={compact} small primary disabled={false} b={{ name: a.action.label, icon: "Plug", key: null }} onPress={run} />
      // Another plugin's button: a link it opens, one input before it (client/alert-press.tsx).
      : a.action
      ? <AlertAction theme={theme} compact={compact} id={id} action={a.action} workspaceId={a.workspaceId}
          after={r => onDismissed(!!r.gone)}
          button={(press, busy, shape) => <BarBtn c={c} compact={compact} small primary={critical} disabled={busy} b={{ name: shape.label, icon: secret ? "KeyRound" : shape.link ? "ExternalLink" : shape.submits ? "Check" : critical ? "Zap" : "Wrench", key: null }} onPress={press} />} />
      : openShipping && isDeployCheckRow(a)
      ? <BarBtn c={c} compact={compact} small primary={false} disabled={false} b={{ name: tr("app.alertRows.openSettings"), icon: "Settings", key: null }} onPress={openShipping} />
      : a.agentId && openAgent ? <BarBtn c={c} compact={compact} small primary={false} disabled={false} b={{ name: tr("app.alertRows.openChat"), icon: "MessageSquare", key: null }} onPress={() => openAgent(a.agentId!)} /> : null;
    const x = approval ? null : <DismissX theme={theme} compact={compact} label={tr("app.alertRows.remove", { alert: a.title })} onArmed={invite ? setInviteArmed : undefined} onPress={() => dismiss({ alert: id }, { restore: { need: a as unknown as { key: string }, index: items.indexOf(a) } })} />;
    const glyph = <View style={{ width: compact ? 18 : 16, alignItems: "center", paddingTop: compact ? 2 : 0 }}><Icon name={approval ? "ShieldQuestion" : invite ? "Plug" : secret ? "KeyRound" : critical ? "OctagonAlert" : "TriangleAlert"} size={compact ? 17 : 15} color={tone} /></View>;
    // Reply (everything-in-needs-you-takes-a-reply): beside the row's own button, its field under the row.
    const reply: ItemReplyOf | null = a.canReply ? { target: { alert: id }, title: a.title, repliedAt: a.repliedAt,
      secret: a.action?.field?.secret ? { id, name: a.action.field.label } : null } : null;
    const replyLink = reply && <ItemReplyLink reply={reply} theme={theme} compact={compact} />;
    const failed = words.failed ? <Text numberOfLines={2} style={{ color: c.statusDanger, fontSize: compact ? 13 : 12, lineHeight: compact ? 18 : 16 }}>{words.failed}</Text> : null;
    return <RevealScope key={id} accessibilityLabel={tr("app.alertRows.needsYou", { alert: words.label })}
      onLayout={e => { const w = Math.round(e.nativeEvent.layout.width); if (w > 0) setWidth(w); }}
      style={{ paddingLeft: compact ? 14 : stackedList ? 12 : 16, paddingRight: stackedList && !compact ? 12 : 16, paddingVertical: compact ? 12 : stacked ? 8 : 5,
        borderLeftWidth: 2, borderLeftColor: withAlpha(tone, 0.9), ...(compact ? { borderBottomWidth: 1, borderBottomColor: withAlpha(c.border, 0.6) } : {}) }}>
     <View style={{ flexDirection: "row", alignItems: stacked ? "flex-start" : "center", gap: 10, minHeight: compact ? 32 : 36 }}>
      {glyph}
      {stacked ? <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
          <Text numberOfLines={2} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: compact ? 15 : 13, lineHeight: compact ? 20 : 18, fontWeight: "500" }}>{words.title}</Text>
          <Text style={{ color: c.foregroundMuted, fontSize: 12, paddingTop: 2, fontVariant: ["tabular-nums"] }}>{when}</Text>
        </View>
        {words.line && <Text numberOfLines={whole ? undefined : 2} style={{ color: c.foregroundMuted, fontSize: compact ? 13 : 12, lineHeight: compact ? 18 : 16 }}>{words.line}</Text>}
        {failed}
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: button || replyLink ? "space-between" : "flex-end", gap: 8, marginTop: compact ? 6 : 4 }}>
          <View style={{ flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 6 }}>{button}{replyLink}</View>
          {x}
        </View>
      </View> : <>
        {/* A row with a field keeps room for its title before the field takes the rest. */}
        <View style={{ flex: 1, minWidth: a.action?.field ? 200 : 0, gap: 1 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0 }}>
            <Text numberOfLines={1} style={{ flexShrink: 0, maxWidth: replyLink ? "85%" : "60%", color: c.foreground, fontSize: 13, fontWeight: "500" }}>{words.title}</Text>
            {!whole && words.line && <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 12 }}>{words.line}</Text>}
          </View>
          {/* Why an agent wants a secret reads whole: the developer decides on it (never cut, wide or narrow). */}
          {whole && words.line && <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{words.line}</Text>}
          {failed}
        </View>
        {replyLink}
        {button}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Text style={{ color: c.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"] }}>{when}</Text>
          {x}
        </View>
      </>}
     </View>
     {reply && <View style={{ paddingLeft: compact ? 28 : 26 }}><ItemReplyForm reply={reply} theme={theme} compact={compact} style={{ marginTop: 10, marginBottom: 4 }} /></View>}
    </RevealScope>;
  }} />;
}
