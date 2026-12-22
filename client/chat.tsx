import { useState } from "react";
import { chatCardsOn } from "./display-store";
import { Platform, View } from "react-native";
import { Pressable, Text } from "./text";
import { TextRole } from "./type-scale";
import type { PluginClientContext, PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { FOLLOW_TOOL_ICON, answerCardSchema, answerCardWhose, batchCardSchema, createMomentLedger, parseBatchPrompt, toolRowSchema, type AnswerCard, type BatchCard, type ToolRow } from "../shared/chat";
import { parseAnswerMessage, parseAnswersMessage } from "../shared/questions";
import { envelopeParts } from "../shared/queue";
import { CREATED_KIND, CREATED_VERSION, createdCard } from "../shared/created";
import { timelineSupported } from "./created";
import { displayValues } from "./display-store";
import { MOMENT_KIND, MOMENT_VERSION, followChatItem } from "../shared/moments";
import { unconfirmedNote, unconfirmedRefs } from "../shared/status";
import { Reveal } from "./motion";
import { tint, withAlpha, type Colors } from "./theme";
import { RichText } from "./rich-text";
import { CopyButton } from "./copy-text";
import { STABLE_GUTTER } from "./scroll-gutter";

const mono = () => (Platform.OS === "ios" ? "Menlo" : "monospace");
const TOOL_KIND = "tool-row";
const BATCH_KIND = "batch-card";
const ANSWER_KIND = "answer-card";
const TOOL_ICON = FOLLOW_TOOL_ICON;

/** Copy under a text shown in monospace: all of it, however far it is scrolled. */
const CopyRow = ({ text, c }: { text: string; c: Colors }) => <View style={{ flexDirection: "row", justifyContent: "flex-end" }}><CopyButton text={text} colors={c} /></View>;

/** Expandable full text below a row, scrolling on its own so long output never moves the chat. */
function Expanded({ text, c, color, border }: { text: string; c: Colors; color: string; border: string }) {
  return <View style={{ borderWidth: 1, borderTopWidth: 0, borderColor: border, borderBottomLeftRadius: 8, borderBottomRightRadius: 8, overflow: "hidden" }}>
    <ScrollView style={[STABLE_GUTTER, [{ maxHeight: 300 }, Platform.OS === "web" ? ({ overscrollBehavior: "contain" } as object) : null]]} contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 8 }}>
      <TextRole role="code"><Text selectable style={{ color, fontFamily: mono(), fontSize: 12, lineHeight: 18 }}>{text}</Text></TextRole>
    </ScrollView>
    <CopyRow text={text} c={c} />
  </View>;
}

/** Follow-up's own tool calls as one quiet line, sized like Paseo's tool rows; press to read the result. */
function ToolRowView({ item, theme }: PluginTimelineItemProps<ToolRow>) {
  const c = theme.colors;
  const row = item.data;
  const [expanded, setExpanded] = useState(false);
  const [hovered, setHovered] = useState(false);
  if (row.done) return <DoneCard summary={row.done.summary} unconfirmed={row.done.unconfirmed ?? []} theme={theme} />;
  const color = row.tone === "danger" ? c.statusDanger : row.tone === "warning" ? c.statusWarning : row.tone === "success" ? c.statusSuccess : c.foregroundMuted;
  const openable = row.more !== null;
  const active = openable && (hovered || expanded);
  const open = expanded && openable;
  return <View style={{ marginHorizontal: -13 }}>
    <Pressable disabled={!openable} onPress={() => setExpanded(v => !v)} onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
      accessibilityRole={openable ? "button" : undefined} aria-expanded={openable ? expanded : undefined} aria-busy={row.state === "running"}
      style={{ flexDirection: "row", alignItems: "center", borderRadius: 8, borderWidth: 1, borderColor: open ? c.border : "transparent", borderBottomLeftRadius: open ? 0 : 8, borderBottomRightRadius: open ? 0 : 8, backgroundColor: open ? c.surface1 : "transparent", paddingHorizontal: 8, paddingVertical: 4 }}>
      <View style={{ width: 22, height: 22, marginRight: 4, alignItems: "center", justifyContent: "center" }}>
        {active ? <View style={{ transform: [{ rotate: expanded ? "90deg" : "0deg" }] }}><Icon name="ChevronRight" size={14} color={c.foreground} /></View>
          : <Icon name={row.state === "failed" ? "TriangleAlert" : TOOL_ICON[row.tool] ?? (row.tone === "warning" ? "CircleAlert" : "GitPullRequest")} size={12} color={row.tone === "muted" ? c.foregroundMuted : color} />}
      </View>
      <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 14, color: row.tone === "muted" ? (active || row.state === "running" ? c.foreground : c.foregroundMuted) : color, opacity: row.state === "running" ? 0.72 : 1 }}>{row.line}</Text>
    </Pressable>
    {open && <Expanded c={c} text={row.more!} color={row.state === "failed" ? c.statusDanger : c.foreground} border={c.border} />}
  </View>;
}

/** The agent declared the workspace done: the one row in the chat that is allowed to be a little proud. */
function DoneCard({ summary, unconfirmed, theme }: { summary: string; unconfirmed: string[]; theme: PluginTimelineItemProps["theme"] }) {
  const c = theme.colors;
  return <Reveal>
    <View accessibilityRole="summary" accessibilityLabel={`Workspace done${unconfirmed.length ? `, deploy not confirmed for ${unconfirmedRefs(unconfirmed)}` : ""}`} style={{ flexDirection: "row", gap: 12, padding: 12, borderRadius: 10, backgroundColor: tint(c.statusSuccess, c), borderWidth: 1, borderColor: withAlpha(c.statusSuccess, 0.35), marginVertical: 4 }}>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: c.statusSuccess }}><Icon name="Check" size={16} color={c.surface0} /></View>
      <View style={{ flex: 1, gap: 3 }}>
        <Text style={{ color: c.foreground, fontSize: 14, lineHeight: 19, fontWeight: "600" }}>Workspace done</Text>
        {!!summary && <Text selectable style={{ color: c.foreground, fontSize: 13, lineHeight: 19 }}>{summary}</Text>}
        {unconfirmed.length > 0 && <View style={{ flexDirection: "row", gap: 6, alignItems: "flex-start" }}>
          <View style={{ paddingTop: 2 }}><Icon name="CircleAlert" size={13} color={c.statusWarning} /></View>
          <Text style={{ flex: 1, color: c.foreground, fontSize: 12, lineHeight: 17 }}>{unconfirmedNote(unconfirmed)}</Text>
        </View>}
        <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17 }}>{unconfirmed.length ? "Archive the workspace when you're ready." : "Follow-up checked every PR and task. Archive the workspace when you're ready."}</Text>
      </View>
    </View>
  </Reveal>;
}

/** A repair batch Follow-up sent, as a card instead of a raw prompt bubble. */
function BatchCardView({ item, theme }: PluginTimelineItemProps<BatchCard>) {
  const c = theme.colors;
  const card = item.data;
  const [expanded, setExpanded] = useState(false);
  const recovery = card.kind === "recovery";
  return <View style={{ alignSelf: "flex-end", width: "100%", maxWidth: 560, marginVertical: 4 }}>
    <View style={{ borderRadius: 10, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1, overflow: "hidden" }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingTop: 10, paddingBottom: recovery ? 10 : 6 }}>
        <Icon name={recovery ? "History" : "Send"} size={14} color={c.foregroundMuted} />
        <Text style={{ flex: 1, color: c.foreground, fontSize: 13, lineHeight: 18, fontWeight: "600" }}>{recovery ? "Follow-up recovery brief" : "Follow-up sent a message"}</Text>
        <Pressable accessibilityRole="button" aria-expanded={expanded} accessibilityLabel={expanded ? "Hide the full message" : "Show the full message"} onPress={() => setExpanded(v => !v)} hitSlop={6}
          style={state => ({ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, backgroundColor: state.pressed ? c.surface2 : "transparent" })}>
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{expanded ? "Hide" : "Full message"}</Text>
        </Pressable>
      </View>
      {!recovery && <View style={{ paddingHorizontal: 12, paddingBottom: 10, gap: 3 }}>
        {card.tasks.map((task, i) => <View key={i} style={{ flexDirection: "row", gap: 6 }}>
          <Text style={{ width: 18, color: c.foregroundMuted, fontSize: 13, lineHeight: 19, fontVariant: ["tabular-nums"] }}>{i + 1}.</Text>
          <Text selectable style={{ flex: 1, color: c.foreground, fontSize: 13, lineHeight: 19 }}>{task}</Text>
        </View>)}
      </View>}
      {expanded && <View style={{ borderTopWidth: 1, borderTopColor: c.border }}>
        <ScrollView style={[STABLE_GUTTER, [{ maxHeight: 300 }, Platform.OS === "web" ? ({ overscrollBehavior: "contain" } as object) : null]]} contentContainerStyle={{ padding: 12 }}>
          <Text selectable style={{ color: c.foregroundMuted, fontFamily: mono(), fontSize: 12, lineHeight: 18 }}>{card.text}</Text>
        </ScrollView>
        <CopyRow text={card.text} c={c} />
      </View>}
    </View>
  </View>;
}

/** The developer's answer, sent from Follow-up: the question, the choice and their note. */
function AnswerCardView({ item, theme }: PluginTimelineItemProps<AnswerCard>) {
  const c = theme.colors;
  const card = item.data;
  const whose = answerCardWhose(card);
  const [expanded, setExpanded] = useState(false);
  return <View style={{ alignSelf: "flex-end", width: "100%", maxWidth: 560, marginVertical: 4 }}>
    <View style={{ borderRadius: 10, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1, overflow: "hidden" }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 6 }}>
        <Icon name="MessageCircleReply" size={14} color={c.statusSuccess} />
        <Text numberOfLines={card.answers ? 2 : 1} style={{ flex: 1, color: c.foreground, fontSize: 13, lineHeight: 18, fontWeight: "600" }}>{card.answers ? <>{whose} · <RichText plain>{card.title}</RichText></> : <>{whose}{/^D\d+$/.test(card.id) ? "" : ` to ${card.id}`} · <RichText plain>{card.title}</RichText></>}</Text>
        <Pressable accessibilityRole="button" aria-expanded={expanded} accessibilityLabel={expanded ? "Hide the full message" : "Show the full message"} onPress={() => setExpanded(v => !v)} hitSlop={6}
          style={state => ({ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, backgroundColor: state.pressed ? c.surface2 : "transparent" })}>
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{expanded ? "Hide" : "Full message"}</Text>
        </Pressable>
      </View>
      {card.answers ? <View style={{ paddingHorizontal: 12, paddingBottom: 10, gap: 8 }}>
        {/* Each answer sits under the question it answers, so the chat says what was decided without scrolling back. */}
        {card.answers.map((a, i) => <View key={a.id} style={{ gap: 1 }}>
          {!!a.question && <RichText linkColor={c.foreground} style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{`${i + 1}. ${a.question}`}</RichText>}
          <Text selectable style={{ color: a.choice ? c.foreground : c.foregroundMuted, fontSize: 13, lineHeight: 19 }}>{a.choice ? <><Text style={{ fontWeight: "600" }}>{a.choice}</Text>{a.label ? ` · ${a.label}` : ""}</> : "Skipped · still open"}</Text>
          {!!a.words && <RichText selectable linkColor={c.foreground} style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 19 }}>{a.words}</RichText>}
        </View>)}
      </View> : <View style={{ paddingHorizontal: 12, paddingBottom: 10, gap: 3 }}>
        <Text selectable style={{ color: c.foreground, fontSize: 13, lineHeight: 19 }}><Text style={{ fontWeight: "600", fontVariant: ["tabular-nums"] }}>{card.choice}</Text>{card.label ? ` · ${card.label}` : ""}</Text>
        {!!card.words && <RichText selectable linkColor={c.foreground} style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 19 }}>{card.words}</RichText>}
      </View>}
      {expanded && <View style={{ borderTopWidth: 1, borderTopColor: c.border }}>
        <ScrollView style={[STABLE_GUTTER, [{ maxHeight: 300 }, Platform.OS === "web" ? ({ overscrollBehavior: "contain" } as object) : null]]} contentContainerStyle={{ padding: 12 }}>
          <Text selectable style={{ color: c.foregroundMuted, fontFamily: mono(), fontSize: 12, lineHeight: 18 }}>{card.text}</Text>
        </ScrollView>
        <CopyRow text={card.text} c={c} />
      </View>}
    </View>
  </View>;
}

/** One Follow-up part of a user message as its chat card: an answer (one or several decisions) or a repair batch. */
function promptCard(text: string) {
  const several = parseAnswersMessage(text);
  if (several) return { type: "plugin" as const, kind: ANSWER_KIND, version: 1, data: { id: several.answers.map(a => a.id).join(", "), title: several.title, choice: "", label: null, words: null, text, answers: several.answers } as Record<string, unknown> };
  const answer = parseAnswerMessage(text);
  if (answer) return { type: "plugin" as const, kind: ANSWER_KIND, version: 1, data: { ...answer, text } as Record<string, unknown> };
  const card = parseBatchPrompt(text);
  return card ? { type: "plugin" as const, kind: BATCH_KIND, version: 1, data: card as Record<string, unknown> } : null;
}

export function contributeChat(client: PluginClientContext) {
  // A host whose client API has no timeline transformers or renderers keeps every plain row.
  if (!timelineSupported(client)) return () => {};
  const moments = createMomentLedger();
  const removers = [
    // Routine bookkeeping stays Paseo's own tool call so it groups with the turn's other calls (a plugin item always
    // seals Paseo's group); only the Done card and the moment cards (shared/moments.ts) leave the group. See TOOL_PRESENTATION.
    client.addTimelineTransformer({
      id: "follow-tool-calls", query: { itemType: "tool_call" },
      transform({ item }) {
        // Cards in chats off (off-means-fully-off): Paseo's own rows, moment cards, the Done card and the created card included.
        if (!chatCardsOn()) return undefined;
        // Follow-up's own: a moment card (a card shown, a question asked; client/moments.tsx) or the Done card's row.
        const own = followChatItem(item, moments, displayValues());
        // A follow-on call its moment's card already shows (a re-show, a remove, the reply to a noted question) drops out:
        // an empty list takes it out of Paseo's stream, so its group neither shows nor counts it.
        if (own?.kind === "fold") return { items: [] };
        if (own?.kind === "moment") return { items: [{ type: "plugin" as const, kind: MOMENT_KIND, version: MOMENT_VERSION, data: own.data }] };
        if (own) return { items: [{ type: "plugin" as const, kind: TOOL_KIND, version: 1, data: own.data }] };
        // Paseo's create_agent / create_workspace: the created card (client/created.tsx). A call whose result has no id
        // keeps Paseo's row.
        const card = createdCard(item);
        return card ? { items: [{ type: "plugin" as const, kind: CREATED_KIND, version: CREATED_VERSION, data: card }] } : undefined;
      },
    }),
    client.addTimelineTransformer({
      id: "follow-batch-prompts", query: { itemType: "user_message" },
      transform({ item }) {
        if (!chatCardsOn()) return undefined;
        // One message can carry several parts (an answer and the repairs that rode along, shared/queue.ts): a card each,
        // in order. A part no card recognises keeps the whole message as Paseo's plain row.
        const cards = envelopeParts(item.text).map(promptCard);
        return cards.every(Boolean) ? { items: cards as never } : undefined;
      },
    }),
    client.addTimelineRenderer({ kind: TOOL_KIND, version: 1, schema: toolRowSchema, Component: ToolRowView }),
    client.addTimelineRenderer({ kind: BATCH_KIND, version: 1, schema: batchCardSchema, Component: BatchCardView }),
    client.addTimelineRenderer({ kind: ANSWER_KIND, version: 1, schema: answerCardSchema, Component: AnswerCardView }),
  ];
  return () => { for (const remove of removers) void remove(); };
}
