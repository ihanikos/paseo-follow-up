import { useText } from "./i18n";
import { type Tr } from "../shared/i18n";
import { useState, useSyncExternalStore } from "react";
import type { PluginClientContext, PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { RichText } from "./rich-text";
import { withAlpha } from "./theme";
import { TimelineCard } from "./timeline-card";
import { displayValues } from "./display-store";
import { useCardsOn, useNewView, subscribeDisplay } from "./display-store";
import { useContextStore } from "./more-context";
import { AnswerText } from "./your-questions";
import { unreadAnswer } from "../shared/your-questions";
import { View } from "react-native";
import { useLive, type LiveStore } from "./live";
import { timelineSupported } from "./created";
import { PrsCard } from "./card-prs";
import { PrPanelHost } from "./pr-panel";
import type { PrsBlock } from "../shared/cards";
import { MOMENT_KIND, MOMENT_VERSION, momentCardSchema, momentLabel, momentView, type MomentCard, type MomentLive } from "../shared/moments";

/** Where a moment card opens Follow-up: a shown card, a question to answer, or Your questions. */
export type MomentTarget = { kind: "card"; id: string } | { kind: "question"; id: string } | { kind: "questions" };

export type MomentDeps = {
  store: LiveStore;
  /**
   * The one way a moment card opens Follow-up (index.client.tsx): the workspace's view, docked beside the chat or its
   * tab, at the target; the new view's reader at its row, today's view scrolled to it.
   */
  open(workspaceId: string, target: MomentTarget, compact: boolean): void;
  /** The Pull requests page, at a PR (`item`) or whole: where a card of PRs opens its rows. */
  openPrs(params: Record<string, string>): void;
};

/** Questions you ask in chat, live: off only once a Display read said so (unknown is on, invariant 7). */
const useChatQuestionsOn = () => useSyncExternalStore(subscribeDisplay, () => displayValues()?.enable_chat_questions !== false, () => true);

const GLYPH: Record<MomentCard["kind"], string> = { card: "LayoutList", question: "MessageCircleQuestion", "chat-question": "MessageSquareReply" };
const hints = (tr: Tr) => ({ card: tr("app.moments.opensTheCardInFollowUp"), question: tr("app.moments.opensTheQuestionInFollowUpTo"), questions: tr("app.moments.openYourQuestions"), answer: tr("app.moments.showsTheWholeAnswerHere") } as const);

/**
 * Follow-up's moments in an agent's chat (shared/moments.ts): a card shown, a question asked, a question the developer
 * asked in chat. Live from the stores the client already keeps (the live list, Your questions), so a card makes no
 * request of its own. A Display switch turned off after the call draws nothing (#457).
 */
function MomentCardView({ item, theme, layout, deps }: PluginTimelineItemProps<MomentCard> & { deps: MomentDeps }) {
  const tr = useText();
  const c = theme.colors;
  const card = item.data;
  const cardsOn = useCardsOn();
  const chatOn = useChatQuestionsOn();
  const newView = useNewView();
  const { requests, source } = useContextStore();
  // A kept answer opens in place: no host API scrolls a chat to the message that answered (Paseo 0.19).
  const [expanded, setExpanded] = useState(false);
  const workspaceId = card.kind === "chat-question" ? null : card.workspaceId;
  const workspace = useLive(deps.store, () => workspaceId ? deps.store.get(workspaceId) ?? null : null);
  // a-list-carries-live-work: a question that has left the list is in its settledQuestions link form, which says how it
  // ended, so the card reads nothing (momentView).
  if ((card.kind === "card" && !cardsOn) || (card.kind === "chat-question" && !chatOn)) return null;
  // A card of Follow-up objects draws in place, live (docs/assistant-cards.md), instead of a link to the workspace view.
  if (card.kind === "card" && card.prs?.length) return <><PrPanelHost theme={theme} /><PrsCard title={card.title} blocks={card.prs as PrsBlock[]} theme={theme} compact={layout.compact} deps={{ openPrs: deps.openPrs }} {...(card.workspaceId ? {} : { card: card.id })} /></>;
  const request = card.kind === "chat-question" ? requests.find(r => r.id === card.requestId) ?? null : null;
  const live: MomentLive = card.kind === "chat-question" ? { request, newView } : { workspace: workspace as MomentLive["workspace"], newView };
  const view = momentView(card, live);
  const tone = view.tone === "warning" ? c.statusWarning : view.tone === "success" ? c.statusSuccess : c.foregroundMuted;
  const workspaceOf = card.kind === "chat-question" ? request?.workspaceId : card.workspaceId;
  const target: MomentTarget | null = view.opens === "card" && card.kind === "card" ? { kind: "card", id: card.id }
    : view.opens === "question" && card.kind === "question" ? { kind: "question", id: card.id }
    : view.opens === "questions" ? { kind: "questions" } : null;
  // Opening the answer reads it (`seen`, invariant 259): it settles in the workspace view and Home's Needs you.
  const toggle = () => {
    setExpanded(v => !v);
    if (request && unreadAnswer(request) && source?.questionAction) void source.questionAction({ id: request.id, action: "seen" }).catch(() => undefined);
  };
  const open = view.opens === "answer" ? toggle : target && workspaceOf ? () => deps.open(workspaceOf, target, layout.compact) : null;
  const answerStyle = { color: c.foreground, fontSize: layout.compact ? 14 : 13, lineHeight: layout.compact ? 21 : 19 };
  return <><PrPanelHost theme={theme} /><TimelineCard theme={theme} compact={layout.compact} glyph={<Icon name={GLYPH[card.kind]} size={15} color={view.tone === "warning" ? c.statusWarning : c.foregroundMuted} />}
    title={view.title} titleRich strong={!!open} edge={view.tone === "warning" ? withAlpha(c.statusWarning, 0.55) : null} word={view.word} wordColor={tone} meta={view.meta} onPress={open} label={momentLabel(view)} hint={view.opens ? hints(tr)[view.opens] : undefined}
    expanded={view.opens === "answer" ? expanded : undefined}
    after={view.opens === "answer" && expanded && request?.answer ? <View style={{ borderLeftWidth: 2, borderLeftColor: withAlpha(c.foregroundMuted, 0.4), paddingLeft: 10 }}><AnswerText theme={theme} style={answerStyle}>{request.answer}</AnswerText></View> : null}>
    {!!view.answer && !expanded && <RichText plain numberOfLines={2} style={{ color: c.foreground, fontSize: 12, lineHeight: 17, marginTop: 4 }}>{view.answer}</RichText>}
  </TimelineCard></>;
}

/** The renderer; the transform is client/chat.tsx's one tool_call transformer (`followChatItem`). */
export function contributeMoments(client: PluginClientContext, deps: MomentDeps): () => void {
  if (!timelineSupported(client)) return () => {};
  const remove = client.addTimelineRenderer({ kind: MOMENT_KIND, version: MOMENT_VERSION, schema: momentCardSchema, Component: props => <MomentCardView {...props} deps={deps} /> });
  return () => { void remove(); };
}
