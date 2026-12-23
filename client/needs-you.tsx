import { linkablePrs } from "../shared/lite-list";
import { useText, textNow } from "./i18n";
import { allQuestions } from "../shared/outside-run";
import { PagedRows } from "./paged-list";
import { LinkWorkspaceProvider, openLinkQuietly } from "./open-link";
import { SendButton } from "./send-control";
import { onlyFailingPr, RerunChecksButton } from "./check-actions";
import { FINISH_ASK } from "../shared/status";
import { sendOutcome } from "../shared/sending";
import { View, type StyleProp, type ViewStyle } from "react-native";
import { Pressable, Text } from "./text";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { Spinner } from "./motion";
import { useRoutedRpc as useRpc } from "./fleet";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { resyncLists } from "./live-copies";
import { AlertAction } from "./alert-press";
import { ItemReplyForm, ItemReplyLink, type ItemReplyOf } from "./item-reply";
import { takesReply } from "../shared/item-reply";
import { CardAlert } from "./card-alert";
import { alertFailed } from "../shared/alerts";
import { answerQuestionRpc, checkPrActionRpc, controlRpc, queueActionRpc, sendRpc } from "../shared/contracts";
import { agentName, groupedNeeds, runningItems, ungroupedNeeds, waitingOnOthers, workspaceSnoozed, type NeedItem } from "../shared/attention";
import { memberItems, waitingLine } from "../shared/needs-group";
import { laterLabel } from "./inbox";
import { sameText } from "../shared/home";
import type { ListWorkspace as Workspace } from "../shared/list";
import { ASSISTANT_KEY } from "../shared/model";
import { PrHover, pressLink } from "./pr-link";
import { Button, Card, CardRow, PrLinkButton, errorText, text, type Theme } from "./kit";
import type { Colors } from "./theme";
import { QuestionBody, QuestionDismissX, StateLine, blockState, meanwhile } from "./questions";
import { useQuestionTarget } from "./card-data";
import { QuestionTitle } from "./question-title";
import { AskRefs } from "./ask-refs";
import { questionSpoken } from "../shared/question-title";
import { needsYouBlock, type AskCard } from "../shared/needs-block";
import { cardHolds, cardRows, ownNeed, placeSettled, questionRank, settledQuestions, settledRows, type SettledItem } from "../shared/card-items";
import { shortPrLinks } from "../shared/links";
import { age } from "../shared/inbox";
import { cameBack, isDoneOnly, questionState, runsNow } from "../shared/questions";
import type { Brief } from "../shared/brief";
import { useRef, useState, type ReactNode } from "react";
import { usePendingAnswer } from "./pending-answers";
import { useReviewerSettings } from "./reviewers";
import { NoReviewLink } from "./review-mode";
import { DismissX, RevealScope, useDismiss } from "./dismiss";

import { overviewKey, workspaceKey } from "./keys";
import { PrLinksProvider, RichText } from "./rich-text";
import { useMergeButtons } from "./merge-button";
import { reviewerClick, useHeldNeeds, useReviewerButtons } from "./reviewers-button";
import { mergeScope } from "../shared/merge-click";
import { prLinksByNumber } from "../shared/presentation";
import { deliveryStatus } from "../shared/queue";
import { repoOfKey, refOf } from "../shared/forge";
export { overviewKey, workspaceKey };

function glyph(item: NeedItem, colors: Colors): { name: string; color: string } {
  switch (item.kind) {
    case "hold": return { name: "CirclePause", color: colors.statusWarning };
    case "retry": return { name: "OctagonAlert", color: colors.statusDanger };
    case "capped": return { name: "CircleAlert", color: colors.statusWarning };
    case "person": return { name: "UserRound", color: colors.statusWarning };
    case "check": return { name: "CircleHelp", color: colors.statusWarning };
    case "message": return { name: "MessageSquareWarning", color: colors.statusWarning };
    case "stuck": return { name: "OctagonAlert", color: colors.statusWarning };
    case "alert": return item.severity === "critical" ? { name: "OctagonAlert", color: colors.statusDanger } : { name: "TriangleAlert", color: colors.statusWarning };
    case "question": return { name: item.state === "stopped" ? "CirclePause" : "MessageCircleQuestion", color: colors.statusWarning };
    case "answer": return { name: "TriangleAlert", color: colors.statusWarning };
    case "finish": return { name: "ListChecks", color: colors.statusWarning };
    case "send": return { name: "Send", color: colors.statusWarning };
    case "merge": return { name: "GitMerge", color: colors.statusSuccess };
    case "reviewers": return { name: "UserPlus", color: colors.foregroundMuted };
    case "group": return glyph(item.members[0]!, colors);
  }
}

export type NeedActions = {
  openAgent?: (agentId: string) => void;
  openPr?: (prKey: string, intent: "merge" | "reviewers") => void;
  openQuestion?: (questionId: string) => void;
  after?: () => void;
};

/** The developer's queue: one row per decision, each with its single action inline. `rows`: the block's rows (no questions); default every item. */
export function NeedsYouList({ workspace: w, theme, compact, actions, now = Date.now(), flush = false, rows, untitled, settled }: { workspace: Workspace; theme: Theme; compact: boolean; actions: NeedActions; now?: number; flush?: boolean; rows?: readonly NeedItem[]; /** say-it-once: rows whose title the headline above already says; they keep their controls. */ untitled?: ReadonlySet<string>; /** Rows of a chat's card that are settled: each is its one line, in its place. */ settled?: ReadonlyMap<NeedItem, SettledItem> }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  useReviewerSettings();
  const toast = useToast();
  const cache = useQueryClient();
  const control = useRpc(controlRpc); const send = useRpc(sendRpc); const check = useRpc(checkPrActionRpc); const answer = useRpc(answerQuestionRpc); const queueAction = useRpc(queueActionRpc);
  const refresh = () => { void cache.invalidateQueries({ queryKey: workspaceKey(w.id) }); void cache.invalidateQueries({ queryKey: overviewKey }); };
  const fail = (error: Error) => { toast.error(errorText(error)); refresh(); };
  const resume = useMutation({ mutationFn: () => control({ workspaceId: w.id, clearHold: true }), onSuccess: () => { toast.show(tr("needsYou.needsYou.followUpResumed"), { variant: "success" }); refresh(); actions.after?.(); }, onError: fail });
  const retry = useMutation({ mutationFn: (batchId: string) => control({ workspaceId: w.id, retryBatchId: batchId }), onSuccess: () => { toast.show(tr("needsYou.needsYou.queuedAgain")); refresh(); actions.after?.(); }, onError: fail });
  const retryTask = useMutation({ mutationFn: (taskKey: string) => control({ workspaceId: w.id, retryTask: taskKey }), onSuccess: () => { toast.show(tr("needsYou.needsYou.queuedForTheNextMessage")); refresh(); actions.after?.(); }, onError: fail });
  // Say what actually happened to the batch: delivery can be deferred or unconfirmed without an error.
  const deliver = useMutation({ mutationFn: (batchId: string) => send({ workspaceId: w.id, batchId }), onSuccess: (result, batchId) => {
    const o = sendOutcome(result, batchId);
    if (o.tone === "error") toast.error(o.text); else toast.show(o.text, { variant: o.tone });
    refresh(); actions.after?.();
  }, onError: fail });
  // Retry on a failed answer: the developer checked the chat, so the queue resends it now (shared/queue.ts).
  const resendAnswer = useMutation({ mutationFn: (questionId: string) => {
    const a = allQuestions(w).find(q => q.id === questionId)?.answer;
    if (!a) throw new Error(textNow()("needsYou.needsYou.hasNoRecordedAnswer", { subject: questionId }));
    return answer({ workspaceId: w.id, questionId, choice: a.choice, words: a.words ?? undefined, action: "resend" });
  }, onSuccess: (_result, questionId) => { toast.show(tr("needsYou.needsYou.sendingYourAnswerAgain", { questionId: questionId }), { variant: "info" }); refresh(); actions.after?.(); }, onError: fail });
  // A forward or report that didn't go out (Workspace.undelivered): Retry or Cancel its queue item, the queue tools' path.
  const queueAct = useMutation({ mutationFn: (input: { itemId: string; action: "retry" | "cancel" }) => queueAction(input),
    onSuccess: (_r, input) => { toast.show(input.action === "retry" ? textNow()("needsYou.needsYou.sendingItAgain") : textNow()("needsYou.needsYou.cancelledItWonTBeSent"), { variant: "info" }); refresh(); actions.after?.(); }, onError: fail });
  // Another plugin's button: runs its action on that plugin (follow.alert-act). The row stays until the plugin clears it.
  // A row already gone (the plugin cleared it; this screen was behind): the lists read whole and the toast says so (invariant 290).
  const inspect = useMutation({ mutationFn: (actionId: string) => check({ workspaceId: w.id, actionId }), onSuccess: reply => { toast.show(reply.result, { variant: reply.state === "failed" ? "warning" : "info" }); refresh(); }, onError: fail });
  const reviewerControl = useReviewerButtons(w);
  // a-clicked-row-holds-its-place: a row clicked here keeps its spot (with its outcome) after the next read drops it,
  // so a run of clicks down the list lands on the rows aimed at. A surface passing `rows` held them itself (the block).
  // Held before grouping (alike-asks-are-one-row), so a group keeps a clicked member's row while its request runs.
  const held = groupedNeeds(w, useHeldNeeds(w.id, rows ? [] : ungroupedNeeds(w, now)));
  const items = rows ?? held;
  const mergeControl = useMergeButtons(w);
  const dismiss = useDismiss();
  if (!items.length) return null;
  const busy = resume.isPending || retry.isPending || retryTask.isPending || deliver.isPending || resendAnswer.isPending || queueAct.isPending || inspect.isPending;
  const openMain = actions.openAgent ? () => actions.openAgent!(w.mainAgentId) : undefined;
  const action = (item: NeedItem) => {
    switch (item.kind) {
      case "hold": return <Button theme={theme} compact={compact} kind="primary" icon="Play" title={tr("needsYou.needsYou.resumeFollowUp")} loading={resume.isPending} disabled={busy} onPress={() => resume.mutate()} />;
      case "retry": return item.exhausted
        ? openMain && <Button theme={theme} compact={compact} icon="MessageSquare" title={tr("needsYou.needsYou.openMainAgent")} onPress={openMain} />
        : <>
          <Button theme={theme} compact={compact} icon="RotateCcw" title={tr("needsYou.needsYou.retry")} accessibilityLabel={tr("needsYou.needsYou.queueTheMessageAgain")} loading={retry.isPending} disabled={busy} onPress={() => retry.mutate(item.batchId)} />
          {openMain && <Button theme={theme} compact={compact} kind="ghost" icon="MessageSquare" title={tr("needsYou.needsYou.openAgent")} accessibilityLabel={tr("needsYou.needsYou.openMainAgent")} onPress={openMain} />}
        </>;
      case "capped": return <>
          <Button theme={theme} compact={compact} kind="primary" icon="RotateCcw" title={tr("needsYou.needsYou.retry")} accessibilityLabel={tr("needsYou.needsYou.retry2", { title: item.title })} loading={retryTask.isPending} disabled={busy} onPress={() => retryTask.mutate(item.taskKey)} />
          {openMain && <Button theme={theme} compact={compact} icon="MessageSquare" title={tr("needsYou.needsYou.openAgent")} accessibilityLabel={tr("needsYou.needsYou.openMainAgent")} onPress={openMain} />}
        </>;
      // The agent said only a person can move it: ask the reviewer again (the PR sheet's reviewers), or hand it back.
      // Only a part of it (one thread waits on the reviewer's call): the developer's first move is to read that part on the PR.
      case "person": if (item.part) return item.pr
        ? <PrHover url={item.pr.url} browser={() => openLinkQuietly(item.pr!.url, { workspaceId: w.id })}><Button theme={theme} compact={compact} icon="ExternalLink" title={tr("needsYou.needsYou.open", { ref: item.pr.ref })} accessibilityLabel={tr("needsYou.needsYou.openToSee", { ref: item.pr.ref, context: item.detail || item.title })} onPress={(e?: unknown) => pressLink(item.pr!.url, () => openLinkQuietly(item.pr!.url, { workspaceId: w.id }), e)} /></PrHover>
        : null;
      return item.review && item.prKey && actions.openPr
        ? <Button theme={theme} compact={compact} icon="UserPlus" title={tr("needsYou.needsYou.askForReReview")} accessibilityLabel={tr("needsYou.needsYou.askForAReReview", { title: item.title })} onPress={() => actions.openPr!(item.prKey!, "reviewers")} />
        : null;
      case "check": return <Button theme={theme} compact={compact} icon="RefreshCw" title={tr("needsYou.needsYou.checkState")} loading={inspect.isPending} disabled={busy} onPress={() => inspect.mutate(item.actionId)} />;
      case "message": return <>
        <Button theme={theme} compact={compact} kind="primary" icon="RotateCcw" title={tr(item.stopped ? "needsYou.needsYou.resend" : "needsYou.needsYou.retry")} accessibilityLabel={tr("needsYou.needsYou.sendItAgain", { title: item.title })} loading={queueAct.isPending && queueAct.variables?.action === "retry"} disabled={busy} onPress={() => queueAct.mutate({ itemId: item.itemId, action: "retry" })} />
        {/* Nothing sends a stopped message by itself, so the x is its one way to close; Cancel ends the others' retries. */}
        {!item.stopped && <Button theme={theme} compact={compact} kind="ghost" icon="X" title={tr("needsYou.needsYou.cancel")} accessibilityLabel={tr("needsYou.needsYou.donTSendIt", { title: item.title })} loading={queueAct.isPending && queueAct.variables?.action === "cancel"} disabled={busy} onPress={() => queueAct.mutate({ itemId: item.itemId, action: "cancel" })} />}
      </>;
      // The run's own agent (who keeps it moving), named for screen readers when several rows are stuck.
      case "stuck": { const to = w.outsideRun?.agentId ?? w.mainAgentId;
        return actions.openAgent && <Button theme={theme} compact={compact} icon="MessageSquare" title={tr("needsYou.needsYou.openChat")} accessibilityLabel={tr("needsYou.needsYou.openTheAgentSChat", { title: item.title })} onPress={() => actions.openAgent!(to)} />; }
      // Another plugin's button, with its link and its one input (client/alert-press.tsx).
      case "alert": return item.label
        ? <AlertAction theme={theme} compact={compact} id={item.key.slice("alert:".length)} action={{ label: item.label!, opens: item.opens, field: item.field }} workspaceId={w.id}
            after={reply => { if (reply.gone) resyncLists(); refresh(); actions.after?.(); }}
            button={(press, pressing, shape) => <Button theme={theme} compact={compact} kind={item.severity === "critical" ? "primary" : "secondary"} icon={shape.link ? "ExternalLink" : undefined} title={shape.label} accessibilityLabel={`${shape.label}: ${item.title}`} loading={pressing} disabled={busy || pressing} onPress={press} />} />
        : item.agentId && actions.openAgent ? <Button theme={theme} compact={compact} icon="MessageSquare" title={tr("needsYou.needsYou.openChat")} onPress={() => actions.openAgent!(item.agentId!)} /> : null;
      // one-request-one-item: a card carrying other plugins' items draws their buttons first (the card's own, CardAlert), then Answer.
      case "question": return <>
          {!!item.alerts && <CardAlert workspace={w} questionId={item.questionId} theme={theme} compact={compact} now={now} part="buttons" disabled={busy} after={() => { refresh(); actions.after?.(); }} />}
          {actions.openQuestion && <Button theme={theme} compact={compact} icon="MessageCircleReply" title={tr("needsYou.needsYou.answer")} accessibilityLabel={tr("needsYou.needsYou.answer2", { detail: questionSpoken({ id: item.questionId, title: item.title }) })} onPress={() => actions.openQuestion!(item.questionId)} />}
        </>;
      case "answer": return <>
          <Button theme={theme} compact={compact} kind="primary" icon="RotateCcw" title={tr("needsYou.needsYou.retry")} accessibilityLabel={tr("needsYou.needsYou.sendYourAnswerAgain", { questionId: item.questionId })} loading={resendAnswer.isPending} disabled={busy} onPress={() => resendAnswer.mutate(item.questionId)} />
          {actions.openAgent && <Button theme={theme} compact={compact} kind="ghost" icon="MessageSquare" title={tr("needsYou.needsYou.openAgent")} accessibilityLabel={tr("needsYou.needsYou.openTheAgentSChatToCheck", { questionId: item.questionId })} onPress={() => { const q = allQuestions(w).find(x => x.id === item.questionId); actions.openAgent!(q?.askedBy ?? w.mainAgentId); }} />}
        </>;
      case "finish": return <Button theme={theme} compact={compact} kind="primary" icon="Send" title={tr("needsYou.needsYou.askToFinish")} accessibilityLabel={tr("needsYou.needsYou.askToFinish2", { FINISH_ASK: FINISH_ASK })} accessibilityHint={item.blocker ?? undefined} loading={deliver.isPending} disabled={busy || !!item.blocker} onPress={() => deliver.mutate(item.batchId)} />;
      case "send": return <SendButton w={w} item={item} theme={theme} compact={compact} busy={busy} after={() => { refresh(); actions.after?.(); }} />;
      // One click merges what the button names (a-click-on-merge-merges); the sheet's confirm only when the scope can't be known.
      case "merge": return mergeControl(item.prKey, { theme, compact, fallback: actions.openPr ? () => actions.openPr!(item.prKey, "merge") : undefined }).button;
      // One click asks the people the row names (a-click-on-add-reviewers-asks); the sheet's picker only when nobody is set.
      case "reviewers": return reviewerControl(item.prKey, { theme, compact, after: actions.after, fallback: actions.openPr ? () => actions.openPr!(item.prKey, "reviewers") : undefined })?.button ?? null;
      // alike-asks-are-one-row: one click does what each member's own button does, on every member not asked yet.
      case "group": return groupAction(item);
    }
  };
  const groupAction = (item: Extract<NeedItem, { kind: "group" }>) => {
    if (item.of !== "reviewers") return null;
    const views = item.members.flatMap(m => { const v = m.kind === "reviewers" ? reviewerControl.view(m.prKey) : null; return v ? [v] : []; });
    const left = views.filter(v => !v.done && !v.running);
    const running = views.some(v => v.running);
    return <Button theme={theme} compact={compact} icon={left.length || running ? "UserPlus" : "Check"} title={left.length || running ? tr("needsYou.needsYou.addToPRs", { length: item.members.length }) : tr("needsYou.needsYou.asked")}
      accessibilityLabel={item.title} loading={running} disabled={busy || running || !left.length} onPress={() => { for (const v of left) v.run(); actions.after?.(); }} />;
  };
  // A second, quieter action after the primary and its PR link, so the link never wraps onto a line of its own.
  // A repair for failing checks: Rerun failed checks beside Send (invariant 476), when one PR's checks fail.
  const failing = onlyFailingPr(w.prs);
  const secondary = (item: NeedItem) => item.kind === "person"
    ? <Button theme={theme} compact={compact} kind="ghost" icon="RotateCcw" title={compact ? tr("needsYou.needsYou.handBack") : tr("needsYou.needsYou.handBackToAgent")} accessibilityLabel={tr("needsYou.needsYou.handItBackTo", { detail: agentName(w), title: item.title })} loading={retryTask.isPending} disabled={busy} onPress={() => retryTask.mutate(item.taskKey)} />
    : item.kind === "send" && failing ? (compact
      // Phones: Send and Rerun don't fit one line at 390, so Rerun takes its own line, pulled left by the ghost
      // button's padding so its icon lines up with Send's edge. Desktop keeps it beside Send.
      ? <View style={{ flexBasis: "100%", flexDirection: "row" }}><View style={{ marginLeft: -14 }}><RerunChecksButton workspaceId={w.id} pr={failing} theme={theme} compact={compact} /></View></View>
      : <RerunChecksButton workspaceId={w.id} pr={failing} theme={theme} compact={compact} />)
    : null;
  return <LinkWorkspaceProvider workspaceId={w.id}><PrLinksProvider prs={prLinksByNumber(linkablePrs(w))}><View>
    <PagedRows items={items} theme={theme} compact={compact} noun="items" row={(item, index) => {
      const over = settled?.get(item);
      if (over) return <SettledLine key={over.id} {...over} right={age(over.at, now)} theme={theme} compact={compact} />;
      const g = glyph(item, c);
      // A row about one PR opens it in one click, beside its action and never instead of it.
      // A person part's own action is Open #N, so it doesn't draw the link a second time.
      let link = item.pr ? <PrLinkButton link={item.pr} theme={theme} compact={compact} /> : null;
      if (item.kind === "person" && item.part && item.pr) link = null;
      const act = action(item);
      // A stack's Merge names its scope on the row ("Merges #41, #42, then #43"); a click-time blocker shows here too.
      const merging = item.kind === "merge" ? mergeControl(item.prKey, { theme, compact }) : null;
      const scopeLine = item.kind === "merge" ? mergeScope(w, item.prKey)?.detail ?? null : null;
      const notice = merging?.notice ?? null;
      // A reviewers row's why-not sits in its own text column on phones too, so the row never changes layout under the next tap.
      const asked = item.kind === "reviewers" ? reviewerControl(item.prKey, { theme, compact })?.notice ?? null : null;
      // The action and its link are one group, so the link never wraps under the button (a long "Add reviewers").
      const pair = act && link ? <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>{act}{link}</View> : null;
      const more = secondary(item);
      // everything-in-needs-you-takes-a-reply: every kind but a question, whose own answer takes words.
      const reply = replyOf(w, item);
      const say = reply && <ItemReplyLink reply={reply} theme={theme} compact={compact} disabled={busy} />;
      const button = act || link || more ? <>{pair ?? <>{act}{link}</>}{more}</> : null;
      const said = !!untitled?.has(item.key);
      // A reviewers row whose request went out reads as a receipt: muted title, nothing left to remove.
      const receipt = item.kind === "reviewers" && reviewerClick(w.id, item.prKey)?.outcome?.state === "submitted";
      const titleStyle = (base: object) => receipt ? [base, { color: c.foregroundMuted }] : base;
      // The small x, top right, on every kind (dismissing-anything-in-needs-you-sends-the-agent-nothing).
      const x = receipt ? null : <DismissX theme={theme} compact={compact} label={tr("needsYou.needsYou.remove", { detail: item.kind === "question" ? item.questionId : item.title })}
        onPress={() => dismiss({ workspaceId: w.id, key: item.key }, { onDismissed: actions.after })} />;
      // Phones: the action sits at the row's right edge so rows never grow a second line of controls. A send batch
      // (the primary, with its task list) and Retry's pair keep their buttons full width under the row.
      // A stack's scope line and a blocker need the row's full width, so those rows put their button under the text.
      // So does a row with a field (a masked input and its button): inline, they'd squeeze the title to nothing.
      // So does a reviewers row: its one click asks the people its title names, so the title shows them in full. Reviewers
      // and merge rows also carry "Let the agent merge in <repo>" under the text (NoReviewLink).
      // So does a row with two buttons (a failed answer's or message's Retry and Open agent, a capped task's Retry and
      // Open agent): beside two buttons a phone's title was a few letters a line ("Fail / ing... / Sen...", 2026-12-18).
      const twoButtons = item.kind === "answer" || item.kind === "message" || item.kind === "capped";
      const inline = compact && button && !twoButtons && item.kind !== "group" && item.kind !== "send" && item.kind !== "finish" && !(item.kind === "retry" && !item.exhausted) && item.kind !== "person" && item.kind !== "reviewers" && item.kind !== "merge" && item.kind !== "stuck" && !(item.kind === "alert" && (item.failed || item.field)) && !scopeLine && !notice;
      if (inline) return <CardRow key={item.key} theme={theme} compact first={index === 0 && flush} style={flush ? { paddingHorizontal: 0 } : undefined}>
        <RevealScope style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <View><Icon name={g.name} size={16} color={g.color} /></View>
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            {!said && (item.kind === "question" ? <QuestionTitle question={{ id: item.questionId, title: item.title }} colors={c} numberOfLines={2} style={titleStyle(t.label)} /> : <RichText textRole="ui" numberOfLines={2} style={titleStyle(t.label)}>{item.title}</RichText>)}
            {"detail" in item && !!item.detail && !sameText(item.detail, item.title) && <RichText linkColor={c.foreground} numberOfLines={1} style={t.meta}>{item.detail}</RichText>}
            {say}
          </View>
          <View>{pair ?? button}</View>
          {/* Top right, a step away from the action so a thumb aimed at it doesn't land here. */}
          {/* Flush (Catch up's bordered card): no pull to the edge, so the armed Dismiss pill keeps clear of the border. */}
          <View style={{ alignSelf: "flex-start", marginTop: -4, marginRight: flush ? 0 : -6, marginLeft: 2 }}>{x}</View>
        </RevealScope>
        {reply && <ItemReplyForm reply={reply} theme={theme} compact={compact} style={{ marginTop: 8 }} />}
      </CardRow>;
      return <CardRow key={item.key} theme={theme} compact={compact} first={index === 0 && flush} style={flush ? { paddingHorizontal: 0 } : undefined}>
        <RevealScope style={{ flexDirection: "row", gap: 9 }}>
          <View style={{ paddingTop: 2 }}><Icon name={g.name} size={14} color={g.color} /></View>
          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            {!said && (item.kind === "question" ? <QuestionTitle question={{ id: item.questionId, title: item.title }} colors={c} style={titleStyle(compact ? t.label : t.body)} /> : <RichText textRole="ui" style={titleStyle(compact ? t.label : t.body)}>{item.title}</RichText>)}
            {"detail" in item && !!item.detail && !sameText(item.detail, item.title) && <RichText linkColor={c.foreground} numberOfLines={item.kind === "question" ? 2 : item.kind === "alert" && item.field?.secret ? undefined : 3} style={t.meta}>{item.detail}</RichText>}
            {scopeLine && <RichText textRole="ui" style={t.meta}>{scopeLine}</RichText>}
            {item.kind === "alert" && item.failed && <Text style={[t.small, { color: c.statusDanger }]}>{item.failed}</Text>}
            {item.kind === "question" && item.alerts?.map(a => a.failed && <Text key={`failed:${a.key}`} style={[t.small, { color: c.statusDanger }]}>{alertFailed(a)}</Text>)}
            {item.kind === "question" && <QuestionState workspace={w} questionId={item.questionId} theme={theme} />}
            {(item.kind === "reviewers" || item.kind === "merge") && <NoReviewLink repo={repoOfKey(item.prKey)} theme={theme} compact={compact} />}
            {(button || say || ((item.kind === "send" || item.kind === "finish") && item.blocker)) && <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 5 }}>
              {button}
              {say}
              {(item.kind === "send" || item.kind === "finish") && item.blocker && <Text style={[t.small, { flexShrink: 1 }]}>{item.blocker}</Text>}
            </View>}
            {notice ?? asked}
            {/* Clear of the buttons above it: the focused field draws its ring outside its own edge. */}
            {reply && <ItemReplyForm reply={reply} theme={theme} compact={compact} style={{ marginTop: 8 }} />}
            {/* The group's one action stays under its title; the expand lists each PR below it, each still its own row. */}
            {item.kind === "group" && <Fold theme={theme} compact={compact} show={tr("needsYou.needsYou.showThePRs", { length: item.members.length })} hide={tr("needsYou.needsYou.hideThePRs")}>
              <NeedsYouList workspace={w} theme={theme} compact={compact} actions={actions} now={now} rows={item.members} />
            </Fold>}
          </View>
          <View style={{ marginTop: -3, marginRight: flush ? 2 : -5 }}>{x}</View>
        </RevealScope>
      </CardRow>;
    }} />
  </View></PrLinksProvider></LinkWorkspaceProvider>;
}

/** What the shared Reply needs to know about a workspace's row; null for a question, which its own answer replies to. */
export function replyOf(w: Pick<Workspace, "id">, item: NeedItem): ItemReplyOf | null {
  if (!takesReply(item.kind)) return null;
  return { target: { workspaceId: w.id, key: item.key }, title: item.title, repliedAt: item.replied ?? null,
    secret: item.kind === "alert" && item.field?.secret ? { id: item.key.slice("alert:".length), name: item.field.label } : null };
}

function QuestionState({ workspace: w, questionId, theme }: { workspace: Workspace; questionId: string; theme: Theme }) {
  const c = theme.colors;
  const pending = usePendingAnswer(w.id, questionId);
  const q = allQuestions(w).find(x => x.id === questionId);
  if (!q) return null;
  const state = meanwhile(w, q, pending);
  return <View style={{ flexDirection: "row", gap: 5 }}>
    <View style={{ paddingTop: 2 }}>{state.icon === "LoaderCircle" ? <Spinner size={11} color={state.color(c)} label={state.text} /> : <Icon name={state.icon} size={11} color={state.color(c)} />}</View>
    <Text numberOfLines={4} style={[text(c).small, { flex: 1, color: state.color(c) }]}>{state.text}</Text>
  </View>;
}

/**
 * a-card-stays-until-its-last-item-is-settled: a settled item of a chat's card, one short line where it stood. A PR it
 * names by URL is its short link ("#123"). `end` and `children`: the agent's own ask adds its way back to the original.
 */
export function SettledLine({ line, done, right, theme, compact, icon, color, end, open, children }: { line: string; done?: boolean; right?: string; theme: Theme; compact: boolean; icon?: string; color?: string; end?: ReactNode; open?: boolean; children?: ReactNode }) {
  const c = theme.colors; const { meta } = text(c, compact);
  return <CardRow theme={theme} compact={compact} style={{ gap: 6, paddingVertical: 8 }}>
    <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", gap: 9 }}>
      <View style={{ paddingTop: 2 }}><Icon name={icon ?? (done ? "CircleCheck" : "CircleMinus")} size={14} color={color ?? (done ? c.statusSuccess : c.foregroundMuted)} /></View>
      <RichText linkColor={c.foreground} numberOfLines={open ? undefined : 1} style={[meta, { flex: 1, minWidth: 0 }]}>{shortPrLinks(line)}</RichText>
      {!!right && <Text style={meta}>{right}</Text>}
      {end}
    </View>
    {children}
  </CardRow>;
}

/** A chat's card: the agent's ask with every item beside it (shared/card-items.ts). */
export type ChatCard = {
  brief: Brief;
  /** The keys it holds once the ask closed; null while the ask is open (every item). */ keys: readonly string[] | null;
  /** The ask is being answered here (Done's Undo window, a send on its way): its line shows and it isn't counted. */ settling: boolean;
  /** The one line the whole card becomes once nothing on it is open. */ past: ReactNode;
};

/**
 * The surface's one Needs you block (the panel, the larger view, Home's detail pane): a "Needs you · N" frame whose
 * first sections are the asks, then a row per other decision. Every open question renders exactly once
 * (shared/needs-block.ts, invariant an-open-question-renders-once-per-surface): the agent's open brief that points at
 * a question becomes that question's section, which shows only the question; a brief that points at none keeps its own
 * card (`briefCard`, drawn bare inside the frame). Questions answer in place through follow.answer-question.
 */
export function NeedsYouBlock({ workspace: w, theme, compact, actions, now, brief = null, briefCard = null, style, fold = false, permissions = null, agentId = null, card = null }: {
  workspace: Workspace; theme: Theme; compact: boolean; actions: NeedActions; now: number;
  /** The agent's open brief this surface shows, or null. */ brief?: Pick<Brief, "questionIds" | "context" | "kind" | "moves" | "source" | "factsPr" | "ask"> | null;
  /** That brief's own card, drawn when it points at no open question. */ briefCard?: ReactNode; style?: StyleProp<ViewStyle>;
  /** The workspace panel's section: it folds (client/fold.tsx), and folded its header names the first ask. */ fold?: boolean;
  /** The agents' pending permissions with Allow and Deny (client/agent-card.tsx), first in the block and in its count. */
  permissions?: { count: number; node: ReactNode } | null;
  /** A contributor's chat: only that agent's own items (the main agent's chat shows the panel's whole block). */
  agentId?: string | null;
  /** A chat's card: settled items keep a line in place, and it collapses only once all of them are settled. */
  card?: ChatCard | null;
}) {
  const tr = useText();
  useReviewerSettings(); // re-renders on a No review change, so the block's rows and count drop the asks at once
  // Held before grouping: a clicked reviewers row keeps its place (in its group too), and the brief it folds stays folded.
  const mine = ownNeed(w, agentId);
  const here = (i: NeedItem) => mine(i) && (!card || cardHolds(card.keys, i.key));
  const live = ungroupedNeeds(w, now).filter(here);
  const flat = useHeldNeeds(w.id, live);
  const all = groupedNeeds(w, flat);
  // The open row's copy may be the lite list form: its link forms say which questions ended (askEnded).
  // The brief is the main agent's on the panel and Home, the chat's own agent's in a chat.
  const asking = brief && briefCard ? { ...brief, agentId: agentId ?? w.mainAgentId } : null;
  // A running command's card is drawn from the copy, so the copy holds only this surface's own.
  const elsewhere = new Set(runningItems(w).filter(i => !here(i)).map(i => i.key));
  const copy = { ...w, questions: allQuestions(w).filter(q => !elsewhere.has(`question:${q.id}`)) };
  const closed = !!card && card.brief.state !== "open";
  const block = needsYouBlock(all, closed ? null : asking, copy);
  // The count is the rows still open or still in flight; a row whose every member is held with its request done is
  // drawn as a receipt, not counted. Mid-run the number matches the rows on screen; once every held row is done the card says so.
  const liveKeys = new Set(live.map(i => i.key));
  const spent = (i: NeedItem) => memberItems([i]).every(m => !liveKeys.has(m.key) && !(m.kind === "reviewers" && reviewerClick(w.id, m.prKey)?.running));
  const held = flat.filter(i => !liveKeys.has(i.key));
  const asks = permissions?.count ?? 0;
  const count = block.count - block.rows.filter(spent).length + asks - (card?.settling && block.cards.some(x => x.kind === "brief") ? 1 : 0);
  const asked = !count && held.length > 0 && held.every(i => i.kind === "reviewers");
  // An accordion: one question open at a time (the block's first by default); its header closes it again.
  const [openId, setOpenId] = useState<string | null | undefined>(undefined);
  const waiting = waitingOnOthers(w, now).filter(mine);
  // a-card-stays-until-its-last-item-is-settled: the settled items, each back in its place among the open ones.
  const drawn = useRef<NeedItem[]>([]);
  let gone: Map<NeedItem, SettledItem> | undefined;
  let cards: Drawn[] = block.cards; let rows = block.rows;
  if (card) {
    const { questionIds } = card.brief, scope = { at: card.brief.at, questionIds, keys: card.keys };
    const list = drawn.current = cardRows(drawn.current, w, scope, flat, mine, now);
    gone = settledRows(w, scope, list.filter(i => !flat.some(f => f.key === i.key)));
    rows = placeSettled(rows, [...gone.keys()], i => Math.min(...memberItems([i]).map(m => list.findIndex(x => x.key === m.key))));
    // The ask's own line, unless its questions stand for it or it rode on a row (a secret's).
    const own = closed && ![...w.questions, ...w.settledQuestions ?? []].some(q => questionIds.includes(q.id)) && !needsYouBlock(rows, asking, null).foldedInto;
    cards = placeSettled(own ? [{ kind: "brief" }, ...cards] : cards, settledQuestions(w, agentId, scope).map(item => ({ kind: "settled", item })), x => x.kind === "brief" ? -Infinity : questionRank(card.brief, x.kind === "settled" ? x.item.id : x.questionId));
  }
  if (closed && !count) return <>{card!.past}</>;
  if (!cards.length && !rows.length && !asks) return waiting.length ? <WaitingOnOthers workspace={w} items={waiting} theme={theme} compact={compact} actions={actions} now={now} style={style} /> : null; // held rows keep the block drawn after its last ask is done
  // a-running-command-needs-nobody: with only a running command left, its card stays, with its terminal and Stop.
  const runs = !count && block.cards.some(x => x.runs);
  // In Later the block stays (its moves still work) but reads Later, without the attention border.
  const later = workspaceSnoozed(w, all, now) && w.snooze ? laterLabel(w.snooze.until, now) : null;
  return <Card theme={theme} compact={compact} icon={later ? "AlarmClock" : runs ? "SquareTerminal" : asked ? "Check" : "CircleAlert"} title={later ? tr("needsYou.needsYou.later", { later: later }) : runs ? tr("needsYou.command.runs") : asked ? tr("needsYou.needsYou.reviewersRequested") : tr(w.id === ASSISTANT_KEY ? "needsYou.needsYou.asksYou" : "needsYou.needsYou.needsYou")} tone={later || !count ? "plain" : "attention"} count={count || undefined} style={style}
    fold={fold ? { id: "needs", summary: asks ? tr("needsYou.needsYou.wantsYourOK") : firstAsk(block, w), label: tr("needsYou.needsYou.open2", { detail: count || block.count }) } : undefined}>
    {!!asks && permissions!.node}
    <PagedRows items={cards} theme={theme} compact={compact} noun="questions" row={card => card.kind === "settled" ? <SettledLine key={card.item.id} {...card.item} right={age(card.item.at, now)} theme={theme} compact={compact} />
      : card.kind === "brief" ? <View key="brief" style={{ borderTopWidth: 1, borderTopColor: theme.colors.border }}>{briefCard}</View>
      : <QuestionAsk key={card.questionId} workspace={w} questionId={card.questionId} theme={theme} compact={compact} now={now} openAgent={actions.openAgent}
        open={openId === undefined ? card.expanded : openId === card.questionId} onToggle={() => setOpenId(id => (id === undefined ? (card.expanded ? card.questionId : null) : id) === card.questionId ? null : card.questionId)} />} />
    <NeedsYouList workspace={w} theme={theme} compact={compact} actions={actions} now={now} rows={rows} settled={gone} />
    {!!waiting.length && <WaitingOnOthers workspace={w} items={waiting} theme={theme} compact={compact} actions={actions} now={now} inside />}
  </Card>;
}

/** What a card's first list draws: its asks, and a settled question's line. */
type Drawn = AskCard | { kind: "settled"; item: SettledItem };

/** A quiet "Show …" / "Hide …" link that opens its children in place (a group's members, the waiting line's rows). */
function Fold({ theme, compact, show, hide, children, lead }: { theme: Theme; compact: boolean; show: string; hide: string; children: ReactNode; lead?: ReactNode }) {
  const c = theme.colors; const t = text(c, compact);
  const [open, setOpen] = useState(false);
  return <View style={{ gap: 4 }}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={open ? hide : show} onPress={() => setOpen(o => !o)}
      style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: compact ? 44 : 24, alignSelf: "flex-start" }}>
      {lead}
      <Text style={[t.meta, { color: c.foregroundMuted }]}>{open ? hide : show}</Text>
      <Icon name={open ? "ChevronUp" : "ChevronDown"} size={13} color={c.foregroundMuted} />
    </Pressable>
    {open && children}
  </View>;
}

/**
 * alike-asks-are-one-row: what waits on someone else (a reviewer, another person) is one quiet line at the end of Needs
 * you, never counted: "3 waiting on others", which opens to the rows (each keeps Ask for re-review and Hand back).
 * Without other asks it stands alone, outside the attention card.
 */
function WaitingOnOthers({ workspace: w, items, theme, compact, actions, now, inside = false, style }: { workspace: Workspace; items: readonly NeedItem[]; theme: Theme; compact: boolean; actions: NeedActions; now: number; inside?: boolean; style?: StyleProp<ViewStyle> }) {
  const c = theme.colors;
  const line = waitingLine(items.length)!;
  return <View style={[{ paddingHorizontal: compact ? 16 : 14, paddingVertical: 6 }, inside ? { borderTopWidth: 1, borderTopColor: c.border } : null, style]}>
    <Fold theme={theme} compact={compact} lead={<Icon name="Clock" size={13} color={c.foregroundMuted} />} show={line} hide={line}>
      <NeedsYouList workspace={w} theme={theme} compact={compact} actions={actions} now={now} rows={items} flush />
    </Fold>
  </View>;
}

/** Folded, the header names what is first in the block: its first question or row, in the rows' own words. */
function firstAsk(block: ReturnType<typeof needsYouBlock>, w: Workspace): string | null {
  const first = block.cards[0];
  if (first?.kind === "question") return allQuestions(w).find(q => q.id === first.questionId)?.title ?? null;
  if (first) return null; // the brief's card: the count says it
  return block.rows[0]?.title ?? null;
}

/**
 * One open question as a section of the block. Open: title, Q chip and asked age; what the agent does meanwhile; then
 * the options with Send. Only the question's own fields, never a brief's words (one-needs-you-item-per-ask). Collapsed: the
 * header alone, which opens it in place.
 */
/** Below this card width a question's age moves under its title (one-age-per-ask, P2-5). */
export const NARROW_ASK_PX = 400;

function QuestionAsk({ workspace: w, questionId, theme, compact, now, open, onToggle, openAgent }: { workspace: Workspace; questionId: string; theme: Theme; compact: boolean; now: number; open: boolean; onToggle: () => void; openAgent?: (agentId: string) => void }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const pending = usePendingAnswer(w.id, questionId);
  const dismiss = useDismiss();
  const [width, setWidth] = useState(0);
  // A chat's question card scrolls here (client/moments.tsx, invariant 195).
  const target = useQuestionTarget(w.id, questionId);
  const q = allQuestions(w).find(x => x.id === questionId);
  if (!q) return null;
  // The open card's body says a failed send itself (Not sent · Retry, by the answer): the line above it stays on what
  // the agent does, so the failure is said once (answering-is-optimistic renders).
  // one-question-block: only a failed or sending answer, or an agent that stopped (or builds, or a big question), says
  // anything here; the usual "holds what this affects and keeps working on the rest" says nothing.
  // An agent stopped for this question is said by the view's header ("Main agent stopped until you answer Q1"), so the
  // block doesn't say it again; only a big question's reason stays.
  const state = pending && !pending.error ? meanwhile(w, q, pending) : blockState(q, { stoppedSaid: true });
  // The title leads; its number is reference, muted after it, or opening the meta line where the card has one (invariant
  // 274, a-question-number-stays-quiet). The age stays on the right, except where
  // the card is narrow (a phone, the 320 panel): there it moves to a meta line under the title, so the title keeps the
  // width instead of squeezing to 2-3 lines beside chip, age, chevron and x (2026-11-29 polish audit P2-5).
  const narrow = compact || (width > 0 && width < NARROW_ASK_PX);
  const ageText = age(q.askedAt, now);
  const header = <AskRefs workspace={w} links={q.links}><View ref={target} onLayout={e => setWidth(e.nativeEvent.layout.width)} style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
    <View style={{ paddingTop: 2 }}><Icon name={questionState(q) === "stopped" ? "CirclePause" : q.need === "action" ? "Hand" : "MessageCircleQuestion"} size={compact ? 16 : 14} color={runsNow(q) ? c.foregroundMuted : c.statusWarning} /></View>
    {/* An action card carries no number (one-done-button): there is nothing to cite, only something to do. */}
    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
      {isDoneOnly(q) || narrow ? <RichText accessibilityRole="header" numberOfLines={open ? undefined : narrow ? 2 : 1} style={open ? t.ask : t.label}>{q.title}</RichText>
        : <QuestionTitle accessibilityRole="header" numberOfLines={open ? undefined : 1} question={q} colors={c} style={open ? t.ask : t.label} />}
      {!open && !!cameBack(q) && <Text numberOfLines={1} style={[t.meta, { color: c.foregroundMuted }]}>{cameBack(q)}</Text>}
      {narrow && (!!ageText || !isDoneOnly(q)) && <Text style={t.meta}>{[isDoneOnly(q) ? "" : q.id, ageText ? textNow()("needsYou.needsYou.asked2", { subject: ageText === "now" ? textNow()("needsYou.needsYou.justNow") : `${ageText} ago` }) : ""].filter(Boolean).join(" · ")}</Text>}
    </View>
    {!narrow && <Text style={[t.meta, { paddingTop: 1 }]}>{ageText}</Text>}
    <View style={{ paddingTop: 1 }}><Icon name={open ? "ChevronUp" : "ChevronDown"} size={14} color={c.foregroundMuted} /></View>
  </View></AskRefs>;
  // The x sits beside the header, outside its toggle, so dismissing never also opens or closes the section.
  const x = <View style={{ marginTop: compact ? -4 : -3, marginRight: compact ? -8 : -6 }}><QuestionDismissX workspaceId={w.id} questionId={q.id} theme={theme} compact={compact} dismiss={dismiss} /></View>;
  if (!open) return <CardRow theme={theme} compact={compact} style={{ minHeight: compact ? 48 : undefined, justifyContent: "center" }}>
    <RevealScope style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={tr("needsYou.needsYou.show", { detail: questionSpoken(q) })} onPress={onToggle} style={{ flex: 1, minWidth: 0, minHeight: compact ? 44 : undefined, justifyContent: "center" }}>{header}</Pressable>
      {x}
    </RevealScope>
  </CardRow>;
  return <CardRow theme={theme} compact={compact} style={{ paddingVertical: compact ? 14 : 12 }}>
    <RevealScope style={{ gap: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
        <Pressable accessibilityRole="button" aria-expanded accessibilityState={{ expanded: true }} accessibilityLabel={tr("needsYou.needsYou.hide", { detail: questionSpoken(q) })} onPress={onToggle} style={{ flex: 1, minWidth: 0, minHeight: compact ? 44 : undefined }}>{header}</Pressable>
        {x}
      </View>
      {/* The ask first (as in the chat's card), then what the agent does meanwhile under it; under the buttons goes
          what they do. Only the question's own fields: a needs_you that pointed here adds nothing (one-needs-you-item-per-ask). */}
      <QuestionBody workspace={w} question={q} theme={theme} compact={compact} now={now} openAgent={openAgent} inline afterAsk={<>
        {state && <StateLine state={state} theme={theme} />}
      </>} />
    </RevealScope>
  </CardRow>;
}
