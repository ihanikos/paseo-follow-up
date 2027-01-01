import { english, type Tr } from "../shared/i18n";
import { useText, textNow } from "./i18n";
// Your questions (docs/needs-you.md#your-questions): what the developer asked an agent, and what came of it. One card,
// the same component in the workspace panel and Home's detail pane, under Needs you: the ask field, unread answers in
// full with Done · Reply · Make a task · ⋯, questions still asking, and the history. It reads the client's one store of
// questions (Home's extras, kept current by the home feed; client/more-context.tsx), so nothing polls, and every act is
// one request (`follow.question-action`, which the agent tool `question_action` also makes).
import { PagedRows } from "./paged-list";
import { LayoutNotice } from "./layout-notice";
import { usePhysicalQuery } from "./layout-capture";
import { useKept } from "./kept";
import { useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Platform, View, type StyleProp, type TextStyle } from "react-native";
import { Pressable, Text } from "./text";
import { TextRole } from "./type-scale";
import { Icon, copyText } from "@getpaseo/plugin/client/ui";
import { Modal } from "./modal";
import type { ContextRequest } from "../shared/catch-up";
import { ANSWER_LINES, HISTORY_FILTERS, askingLine, clampsAnswer, askingNow, questionCounts, questionHistory, questionOutcome, searchQuestionHistory, questionSource, unreadAnswer, unreadAnswers, type HistoryFilter, type QuestionAction } from "../shared/your-questions";
import { ago } from "../shared/attention";
import { errorText } from "../shared/errors";
import { Button, IconButton, SubmitScope, text, useNow, type Theme } from "./kit";
import { raised, tint, withAlpha } from "./theme";
import { FoldButton, PANEL_FOLDS, useFold } from "./fold";
import { RichText } from "./rich-text";
import { Spinner } from "./motion";
import { PRIMARY_FORM } from "./dock";
import { DictationField, useCaret, type FieldPad } from "./dictation";
import { AttachImageButton, ImageField, PICKER_ON, sendable, sentImages, wordsToSend, useImageAttachments } from "./image-attach";
import { HintBubble, HintIcon, useHint } from "./hint";
import type { ImageTarget, ImageUpload } from "../shared/images";
import { useContextStore } from "./more-context";
import { notice, pushToast } from "./toast-store";
import { READ_FAILED, READ_HINT, READ_WORD } from "../shared/read";
import type { PaseoWorkspaces } from "./home-data";
import { Field } from "./field";

/** Behind the ? beside the card's title (client/hint.tsx), never a line under the field. */
export const ASK_HINT = textNow()("needsYou.yourQuestions.theAnswerLandsHereQuestionsYouAskIn");
const filterLabels = (): Record<HistoryFilter, string> => ( { all: textNow()("needsYou.yourQuestions.all"), open: textNow()("needsYou.yourQuestions.open"), tasks: textNow()("needsYou.yourQuestions.tasks") });

/** This workspace's questions from the one store: unread answers and asking ones newest first, and the whole history. */
export function useWorkspaceQuestions(workspaceId: string) {
  const { source, requests } = useContextStore();
  return useMemo(() => {
    const mine = requests.filter(r => r.workspaceId === workspaceId);
    const newest = [...mine].reverse();
    return { source, all: mine, unread: unreadAnswers(mine), asking: newest.filter(askingNow) };
  }, [source, requests, workspaceId]);
}

/** One act on a question through the store; the store shows its result at once. Throws the server's refusal. */
export function useQuestionActs() {
  const { source } = useContextStore();
  return {
    ready: !!source?.questionAction,
    act: async (id: string, action: QuestionAction, extra: { text?: string; images?: ImageUpload[] } = {}) => {
      if (!source?.questionAction) throw new Error(textNow()("needsYou.yourQuestions.followUpIsnTConnectedYet"));
      return source.questionAction({ id, action, ...(extra.text ? { text: extra.text } : {}), ...(extra.images?.length ? { images: extra.images } : {}) });
    },
    ask: async (input: { workspaceId: string | null; agentId?: string | null; ask: string; via: "field" | "slash" | "more"; cardKey?: string | null; card?: string; images?: ImageUpload[] }) => {
      if (!source) throw new Error(textNow()("needsYou.yourQuestions.followUpIsnTConnectedYet"));
      const { images, ...rest } = input;
      return (await source.askContext({ ...rest, ...(images?.length ? { images } : {}) })).request;
    },
  };
}

/** The answer's state line: "Answered · 4m ago · main agent", "Answered · from its chat", "Couldn't ask". */
export function answerMeta(r: ContextRequest, now: number, mainAgentId?: string | null, t: Tr = english): string {
  // A chat question: "Answered · in chat · just now", the asking line's order; who answered is the chat it's from.
  if (r.via === "chat") return r.state === "chat" && !r.answer ? t("needsYou.yourQuestions.answeredInItsChat2", { subject: ago(r.settledAt ?? r.askedAt, now) }) : [r.state === "failed" ? t("needsYou.yourQuestions.couldnTAsk") : t("needsYou.yourQuestions.answered"), t("needsYou.yourQuestions.inChat"), ago(r.settledAt ?? r.askedAt, now)].join(" · ");
  const who = !r.askedOf ? "" : r.askedOf === mainAgentId ? t("needsYou.yourQuestions.mainAgent") : t("needsYou.yourQuestions.anotherAgent");
  const how = r.state === "failed" ? t("needsYou.yourQuestions.couldnTAsk") : r.state === "chat" ? r.answer ? t("needsYou.yourQuestions.answeredFromItsChat") : t("needsYou.yourQuestions.answeredInItsChat") : t("needsYou.yourQuestions.answered");
  return [how, ago(r.settledAt ?? r.askedAt, now), who].filter(Boolean).join(" · ");
}

/** An answer's words: `code` spans in the mono face on a quiet tint (no literal backticks); the rest stays RichText (links). */
export function AnswerText({ children, style, theme, lines }: { children: string; style: StyleProp<TextStyle>; theme: Theme; /** Clamped to this many lines, as one block. */ lines?: number; selectable?: boolean }) {
  // Paragraphs a half line apart, not a whole blank line; a clamped answer is one block, its paragraphs a line apart.
  const paras = children.split(/\n\s*\n/).filter(p => p.trim());
  if (lines) children = paras.join("\n");
  else if (paras.length > 1) return <View style={{ gap: 8 }}>{paras.map((p, i) => <AnswerText key={i} style={style} theme={theme}>{p}</AnswerText>)}</View>;
  const parts = children.split(/`([^`\n]+)`/);
  if (parts.length === 1) return <RichText selectable numberOfLines={lines} style={style}>{children}</RichText>;
  const c = theme.colors;
  // The answer's words follow Content size and its `code` spans Code size, as the branch above (one RichText) does.
  return <TextRole role="content"><Text selectable numberOfLines={lines} style={style}>{parts.map((p, i) => i % 2
    ? <TextRole key={i} role="code"><Text style={{ fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace", fontSize: 13, backgroundColor: c.surface2, borderRadius: 3, ...(Platform.OS === "web" && p.length <= 40 ? { whiteSpace: "nowrap" } as object : {}) }}>{p}</Text></TextRole>
    : <RichText key={i} selectable>{p}</RichText>)}</Text></TextRole>;
}

/**
 * A chat question's kept answer: its first ANSWER_LINES lines, then "Read all" in place when there is more (its chat has
 * the whole reply). Whether it clips is measured, never guessed: an unclamped copy, hidden, out of the layout and out of
 * selection, gives the full height, so a short answer shows no link. One toggle stays mounted under the text (focus
 * stays on it, and it says whether the answer is open); its 44 pt target comes from hitSlop, so it sits right under the
 * last line. Show less brings the answer's top back into view on web, so the card doesn't leave you below it.
 */
function ClampedAnswer({ children, style, theme, compact }: { children: string; style: StyleProp<TextStyle>; theme: Theme; compact: boolean }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const [open, setOpen] = useState(false);
  const [full, setFull] = useState(0);
  const [shown, setShown] = useState(0);
  const top = useRef<View>(null);
  const clips = full > shown + 1;
  const toggle = () => {
    setOpen(o => !o);
    if (open && Platform.OS === "web") requestAnimationFrame(() => (top.current as unknown as { scrollIntoView?(o: object): void } | null)?.scrollIntoView?.({ block: "nearest" }));
  };
  return <View ref={top} style={{ gap: 4 }}>
    {open ? <AnswerText theme={theme} style={style}>{children}</AnswerText> : <>
      <View onLayout={e => setShown(e.nativeEvent.layout.height)}><AnswerText theme={theme} lines={ANSWER_LINES} style={style}>{children}</AnswerText></View>
      <View aria-hidden importantForAccessibility="no-hide-descendants" pointerEvents="none" {...(Platform.OS === "web" ? { inert: true } as object : {})}
        style={[{ position: "absolute", left: 0, right: 0, top: 0, opacity: 0 }, Platform.OS === "web" ? { userSelect: "none" } as object : null]} onLayout={e => setFull(e.nativeEvent.layout.height)}>
        <AnswerText theme={theme} lines={10_000} style={style}>{children}</AnswerText>
      </View>
    </>}
    {(open || clips) && <Pressable accessibilityRole="button" aria-expanded={open} accessibilityState={{ expanded: open }} accessibilityLabel={open ? tr("needsYou.yourQuestions.showLessOfTheAnswer") : tr("needsYou.yourQuestions.readAllOfTheAnswer")}
      onPress={toggle} hitSlop={{ top: 14, bottom: 14, left: 8, right: 8 }} style={{ alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 4 }}>
      <Text style={[t.meta, { color: c.foreground, fontWeight: "600" }]}>{open ? tr("needsYou.yourQuestions.showLess") : tr("needsYou.yourQuestions.readAll")}</Text>
      <Icon name={open ? "ChevronUp" : "ChevronDown"} size={12} color={c.foregroundMuted} />
    </Pressable>}
  </View>;
}

/** The question, then its answer quoted (or why there's none). The same on the card, Catch up's card and the history. */
export function AnswerView({ r, theme, compact, now, mainAgentId, meta = true, big = false }: { r: ContextRequest; theme: Theme; compact: boolean; now: number; mainAgentId?: string | null; meta?: boolean; big?: boolean }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const dot = r.state === "failed" ? c.statusDanger : c.statusWarning;
  return <View style={{ gap: 8 }}>
    {meta && <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: dot }} />
      <Text style={[t.meta, { flex: 1 }]}>{answerMeta(r, now, mainAgentId)}</Text>
    </View>}
    <RichText selectable style={big ? [t.title, compact ? {} : { fontSize: 17, lineHeight: 24, fontWeight: "500" }] : [t.body, { fontSize: compact ? 15 : 14, lineHeight: compact ? 22 : 20 }]}>{r.ask}</RichText>
    {r.answer ? <View style={{ borderLeftWidth: 2, borderLeftColor: withAlpha(c.foregroundMuted, 0.4), paddingLeft: 12 }}>
      {clampsAnswer(r) ? <ClampedAnswer theme={theme} compact={compact} style={[t.body, { fontSize: compact ? 15 : 14, lineHeight: compact ? 23 : 21 }]}>{r.answer}</ClampedAnswer>
        : <AnswerText theme={theme} style={[t.body, { fontSize: compact ? 15 : 14, lineHeight: compact ? 23 : 21 }]}>{r.answer}</AnswerText>}
    </View>
      : r.state === "chat" ? <Text style={t.meta}>{tr("needsYou.yourQuestions.theAgentEndedItsTurnWithoutAnswering")}</Text>
      : r.state === "failed" ? <Text style={[t.meta, { color: c.statusDanger }]}>{r.error ?? tr("needsYou.yourQuestions.theQuestionDidnTReachTheAgent")}</Text>
      : null}
  </View>;
}

/**
 * What to do with an answer: Read (primary), Reply, Make a task, and ⋯ (Copy, Open in chat). Only what the server
 * takes: no Make a task without an answer, Ask again in place of Reply for a failed ask. `keys`: Catch up's desktop
 * card names its keys (D, W, T, O). `bar`: a phone's thumb bar (Read grows, Make a task reads "Task"). Read is the one
 * word for anything that only needs acknowledging (a-read-only-item-has-one-read, `READ_WORD`), and it is never busy:
 * the answer leaves on the click (`useReadAnswer`).
 */
export function AnswerActions({ r, theme, compact, onRead, onReply, onTask, onAskAgain, openChat, busy, keys = false, bar = false, extra }: {
  r: ContextRequest; theme: Theme; compact: boolean; onRead: () => void; onReply: () => void; onTask: () => void; onAskAgain: () => void; openChat?: () => void;
  busy: QuestionAction | "again" | null; keys?: boolean; bar?: boolean; /** More items for ⋯ (Catch up: Skip). */ extra?: ReactNode;
}) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const [more, setMore] = useState(false);
  // A narrow row can't hold Read · Reply · Make a task · ⋯ on one line: Make a task reads "Task" there (its label stays
  // whole), and narrower still (a phone's panel, ~306 pt) Read, Reply and Task drop their icons, so the row never wraps.
  const [width, setWidth] = useState(0);
  const narrow = width > 0 && width < (keys ? 440 : 380);
  const tight = width > 0 && width < (compact ? 340 : 300);
  const failed = r.state === "failed";
  const k = (key: string) => keys && !compact ? ` (${key})` : "";
  const copy = () => { void copyText(r.answer ? textNow()("needsYou.yourQuestions.qA", { subject: r.ask, detail: r.answer }) : r.ask).then(() => notice(textNow()("needsYou.yourQuestions.copiedTheQuestionAndItsAnswer"))).catch(() => undefined); setMore(false); };
  const menu = more && <View accessibilityLabel={tr("needsYou.yourQuestions.moreActions")} style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
    {!!r.answer && <Button theme={theme} compact={compact} kind="ghost" icon={tr("needsYou.yourQuestions.copy")} title={tr("needsYou.yourQuestions.copy")} accessibilityLabel={tr("needsYou.yourQuestions.copyTheQuestionAndItsAnswer")} onPress={copy} />}
    {openChat && <Button theme={theme} compact={compact} kind="ghost" icon="MessageSquare" title={tr("needsYou.yourQuestions.openInChat", { detail: k("O") })} accessibilityLabel={tr("needsYou.yourQuestions.openInChat", { detail: k("O") })} onPress={() => { setMore(false); openChat(); }} />}
    {extra}
  </View>;
  return <View style={{ gap: 8 }}>
    {/* ⋯ sits outside the wrapping group, so it stays at the row's end when the buttons wrap. */}
    <View onLayout={e => setWidth(e.nativeEvent.layout.width)} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: bar ? "nowrap" : "wrap", gap: 8, flexShrink: 1, minWidth: 0 }}>
      <Button theme={theme} compact={compact} grow={bar} kind="primary" icon={tight ? undefined : "Check"} title={`${READ_WORD}${k("D")}`} accessibilityLabel={`${READ_WORD}${k("D")}`} accessibilityHint={READ_HINT} disabled={!!busy} onPress={onRead} />
      {failed ? <Button theme={theme} compact={compact} icon="RotateCcw" title={tr("needsYou.yourQuestions.askAgain")} loading={busy === "again"} disabled={!!busy} onPress={onAskAgain} />
        : <Button theme={theme} compact={compact} icon={tight ? undefined : "Reply"} title={tr("needsYou.yourQuestions.reply", { detail: k("W") })} accessibilityLabel={tr("needsYou.yourQuestions.reply", { detail: k("W") })} accessibilityHint={tr("needsYou.yourQuestions.asksAFollowUpQuestionInThe")} disabled={!!busy} onPress={onReply} />}
      {!!r.answer && !failed && <Button theme={theme} compact={compact} icon={tight ? undefined : "ListTodo"} title={`${bar || narrow ? tr("needsYou.yourQuestions.task") : tr("needsYou.yourQuestions.makeATask")}${k("T")}`} accessibilityLabel={tr("needsYou.yourQuestions.makeATask2", { detail: k("T") })} accessibilityHint={tr("needsYou.yourQuestions.addsATaskForTheAgentThat")} loading={busy === "task"} disabled={!!busy} onPress={onTask} />}
      {!r.answer && r.state === "chat" && openChat && <Button theme={theme} compact={compact} icon="MessageSquare" title={tr("needsYou.yourQuestions.openChat", { detail: k("O") })} accessibilityLabel={tr("needsYou.yourQuestions.openChat", { detail: k("O") })} onPress={openChat} />}
    </View>
      <IconButton theme={theme} compact={compact} icon="Ellipsis" label={more ? tr("needsYou.yourQuestions.fewerActions") : tr("needsYou.yourQuestions.moreActions")} onPress={() => setMore(v => !v)} />
    </View>
    {menu}
    {/* A question asked in the chat was meant to be answered there: no note that it came from the chat. */}
    {!!r.answer && r.state === "chat" && r.via !== "chat" && <Text style={t.small}>{tr("needsYou.yourQuestions.takenFromItsChatTheAgentEnded")}</Text>}
  </View>;
}

/** A text field that reaches an agent: Paseo's dictation inside it, pasted images on it (every-agent-field-takes-images). */
function AgentField({ theme, compact, label, placeholder, value, onChange, disabled, autoFocus, lines = 1, img, right }: {
  theme: Theme; compact: boolean; label: string; placeholder: string; value: string; onChange: (v: string) => void; disabled?: boolean; autoFocus?: boolean; lines?: number;
  img: ReturnType<typeof useImageAttachments>; right?: ReactNode;
}) {
  const c = theme.colors;
  const caret = useCaret();
  // One focus ring: the field's own border turns accent; the browser's outline stays off (as in new-settings.tsx).
  const [focused, setFocused] = useState(false);
  // The field's own controls sit inside it, left of the mic (or in the mic's corner without one), as the reply boxes
  // draw theirs: Add image (ImageField attach="inline"), then `right` (the ask's Send). Native has no picker: no Add
  // image and no room for it.
  const attach = PICKER_ON;
  const control = compact ? 44 : 28;
  const controls = (attach ? 1 : 0) + (right ? 1 : 0);
  const field = (pad: FieldPad) => <View style={{ position: "relative" }}><Field accessibilityLabel={label} placeholder={placeholder} placeholderTextColor={c.foregroundMuted} value={value} onChangeText={onChange} onSelectionChange={caret.onSelectionChange}
    multiline editable={!disabled} autoFocus={autoFocus} maxLength={2000} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    style={[{ minHeight: compact ? 44 : lines > 1 ? 56 : 36, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 6, borderWidth: 1, borderColor: focused ? c.accent : c.border, color: c.foreground, backgroundColor: c.surface0, fontSize: compact ? 15 : 13,
      ...(Platform.OS === "web" ? { outlineStyle: "none" } as object : null) }, pad, controls ? { paddingRight: (pad?.paddingRight ?? 10) + controls * control + 2 } : null]} />
    {!!controls && <View style={{ position: "absolute", right: pad ? pad.paddingRight - 4 : 4, bottom: compact ? 0 : 4, flexDirection: "row", alignItems: "center" }}>
      {attach && <AttachImageButton model={img} theme={theme} compact={compact} />}
      {right}
    </View>}
  </View>;
  return <ImageField model={img} theme={theme} compact={compact} attach="inline">
    <DictationField theme={theme} compact={compact} field={field} disabled={disabled} onText={said => onChange(caret.insert(value, said, 2000))} />
  </ImageField>;
}

/** Reply: an inline field under the answer. It asks a follow-up in the same thread, of the same agent. */
export function ReplyForm({ r, theme, compact, onSent, onCancel }: { r: ContextRequest; theme: Theme; compact: boolean; onSent: () => void; onCancel: () => void }) {
  const tr = useText();
  const c = theme.colors;
  const acts = useQuestionActs();
  const img = useImageAttachments({ target: (r.askedOf ? { kind: "agent", agentId: r.askedOf } : r.workspaceId ? { kind: "workspace", workspaceId: r.workspaceId } : null) as ImageTarget | null });
  const [words, setWords] = useKept(`reply:${r.id}`, "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = () => {
    if (!sendable(words, img) || busy) return;
    setBusy(true); setError(null); const clearSent = sentImages(img);
    acts.act(r.id, "reply", { text: wordsToSend(words, img, "message"), images: img.uploads() }).then(() => { clearSent(); setWords(""); onSent(); }, e => setError(errorText(e))).finally(() => setBusy(false));
  };
  return <SubmitScope message compact={compact} enabled={sendable(words, img) && !busy} onSubmit={send}><View {...PRIMARY_FORM} style={{ gap: 8 }}>
    <AgentField theme={theme} compact={compact} label={tr("needsYou.yourQuestions.yourReply")} placeholder={tr("needsYou.yourQuestions.askAFollowUp")} value={words} onChange={setWords} disabled={busy} autoFocus lines={2} img={img} />
    {!!error && <Text accessibilityRole="alert" style={[text(c, compact).meta, { color: c.statusDanger }]}>{error}</Text>}
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 8 }}>
      <Button theme={theme} compact={compact} kind="ghost" title={tr("needsYou.yourQuestions.cancel")} onPress={onCancel} />
      <Button theme={theme} compact={compact} grow={compact} kind="primary" icon="Send" title={tr("needsYou.yourQuestions.sendReply")} shortcut loading={busy} disabled={!sendable(words, img) || busy} onPress={send} />
    </View>
  </View></SubmitScope>;
}

/** One unread answer on the card: the answer in full, its actions, and Reply's field when open. */
export function AnswerItem({ r, theme, compact, now, mainAgentId, openAgent, meta = true, onRead }: { r: ContextRequest; theme: Theme; compact: boolean; now: number; mainAgentId: string | null; openAgent?: (agentId: string) => void;
  /** The state line above the question; off where a header already says it (the workspace view's reader). */ meta?: boolean;
  /** After Read: where the item was open on its own (the new view's reader), it moves on, so nothing read stays on screen. */ onRead?: () => void }) {
  const c = theme.colors;
  const acts = useQuestionActs();
  const readAnswer = useReadAnswer();
  const [replying, setReplying] = useState(false);
  const [busy, setBusy] = useState<QuestionAction | "again" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = (what: QuestionAction | "again", work: () => Promise<unknown>, done?: string) => {
    setBusy(what); setError(null);
    work().then(() => { if (done) notice(done); }, e => setError(errorText(e))).finally(() => setBusy(null));
  };
  const openChat = openAgent && r.askedOf ? () => openAgent(r.askedOf!) : undefined;
  return <View {...({ dataSet: { yourQuestion: r.id } } as object)} style={{ gap: 10, paddingHorizontal: compact ? 14 : 12, paddingVertical: 12, borderTopWidth: meta ? 1 : 0, borderTopColor: c.border }}>
    <AnswerView r={r} theme={theme} compact={compact} now={now} mainAgentId={mainAgentId} meta={meta} />
    {replying ? <ReplyForm r={r} theme={theme} compact={compact} onCancel={() => setReplying(false)} onSent={() => { setReplying(false); notice(textNow()("needsYou.yourQuestions.replySentItShowsHereWhileTheAgent")); }} />
      : <AnswerActions r={r} theme={theme} compact={compact} busy={busy} openChat={openChat}
        onRead={() => { readAnswer(r.id); onRead?.(); }}
        onReply={() => setReplying(true)}
        onTask={() => run("task", () => acts.act(r.id, "task"), textNow()("needsYou.yourQuestions.madeATaskForTheAgentThatAnswered"))}
        onAskAgain={() => run("again", async () => { await acts.ask({ workspaceId: r.workspaceId, agentId: r.cardKey ? r.agentId : r.askedOf, cardKey: r.cardKey, card: r.card || undefined, ask: r.ask, via: r.via === "slash" ? "slash" : r.cardKey ? "more" : "field" }); await acts.act(r.id, "read"); })} />}
    {!!error && <Text accessibilityRole="alert" style={[text(c, compact).meta, { color: c.statusDanger }]}>{error}</Text>}
  </View>;
}

/**
 * Read (a-read-only-item-has-one-read): the answer leaves every list on the click (the store reads it as read before
 * the request, client/home-view.ts) and its toast is the only thing a refusal shows: the answer is back, and why.
 */
export function useReadAnswer(): (id: string) => void {
  const acts = useQuestionActs();
  return id => { void acts.act(id, "read").catch(e => { pushToast("error", `${READ_FAILED}: ${errorText(e)}`); }); };
}

/** A question still asking: spinner, when it was sent, and Withdraw (never Done: there is nothing to read yet). */
function AskingItem({ r, theme, compact, now, busyAgent }: { r: ContextRequest; theme: Theme; compact: boolean; now: number; /** The workspace is running (Paseo's directory): the question waits for the turn to end. */ busyAgent: boolean }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const acts = useQuestionActs();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const withdraw = () => { setBusy(true); setError(null); acts.act(r.id, "withdraw").then(() => notice(r.via === "chat" ? textNow()("needsYou.yourQuestions.removedInHistory") : textNow()("needsYou.yourQuestions.withdrawnInHistory")), e => setError(errorText(e))).finally(() => { setBusy(false); setConfirm(false); }); };
  const line = askingLine(r, now, busyAgent);
  // A chat question is in the agent's own chat: Remove takes it off the board and never stops the turn.
  const word = r.via === "chat" ? textNow()("needsYou.yourQuestions.remove") : textNow()("needsYou.yourQuestions.withdraw");
  return <View {...({ dataSet: { yourQuestion: r.id } } as object)} style={{ gap: 6, paddingHorizontal: compact ? 14 : 12, paddingVertical: 10, borderTopWidth: 1, borderTopColor: c.border }}>
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
      <Spinner color={c.foregroundMuted} size={12} label={tr("needsYou.yourQuestions.asking")} />
      <Text style={[t.meta, { flex: 1 }]}>{line}</Text>
      {/* Two presses, like every other removal in Needs you: Withdraw (Remove), then Withdraw it (Remove it) or Keep. */}
      {confirm ? <View style={{ flexDirection: "row", gap: 6 }}>
        <Button theme={theme} compact={compact} kind="ghost" title={tr("needsYou.yourQuestions.keep")} disabled={busy} onPress={() => setConfirm(false)} />
        <Button theme={theme} compact={compact} kind="danger" title={tr("needsYou.yourQuestions.it", { word: word })} accessibilityLabel={tr("needsYou.yourQuestions.it2", { word: word, context: r.ask.slice(0, 60) })} accessibilityHint={r.via === "chat" ? tr("needsYou.yourQuestions.takesItOffYourQuestionsTheAgent") : tr("needsYou.yourQuestions.takesTheQuestionBackAMessageStill")} loading={busy} disabled={busy} onPress={withdraw} />
      </View>
        : <Pressable accessibilityRole="button" accessibilityLabel={`${word}: ${r.ask.slice(0, 60)}`} hitSlop={compact ? 12 : 6} onPress={() => setConfirm(true)}
          style={state => ({ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, backgroundColor: (state as { hovered?: boolean }).hovered || state.pressed ? c.surface1 : "transparent" })}>
          <Text style={t.meta}>{word}</Text>
        </Pressable>}
    </View>
    <RichText selectable style={[t.body, { fontSize: compact ? 15 : 14, lineHeight: compact ? 22 : 20 }]}>{r.ask}</RichText>
    {!!error && <Text accessibilityRole="alert" style={[t.meta, { color: c.statusDanger }]}>{error}</Text>}
  </View>;
}

/** The ask field and its hint line: a free question to the workspace's main agent (follow.context-ask, no card). */
function AskField({ workspaceId, theme, compact, folded = false }: { workspaceId: string; theme: Theme; compact: boolean; /** One line until tapped (Home's phone pane, under the dock's reply field). */ folded?: boolean }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const [open, setOpen] = useState(!folded);
  const acts = useQuestionActs();
  const img = useImageAttachments({ target: { kind: "workspace", workspaceId } });
  const [words, setWords] = useKept(`ask:${workspaceId}`, "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = () => {
    if (!sendable(words, img) || busy) return;
    setBusy(true); setError(null); const clearSent = sentImages(img);
    // The words and images stay unless the question is recorded.
    acts.ask({ workspaceId, ask: wordsToSend(words, img, "question"), via: "field", images: img.uploads() }).then(() => { setWords(""); clearSent(); }, e => setError(errorText(e))).finally(() => setBusy(false));
  };
  const sendButton = (words.trim() || img.images.length || busy) ? <IconButton theme={theme} compact={compact} icon="Send" label={tr("needsYou.yourQuestions.askTheMainAgent")} spinning={busy} disabled={!sendable(words, img) || busy} color={c.foreground} onPress={send} /> : null;
  // Folded: one quiet row, so the pane shows one text field (the dock's) until you choose to ask.
  if (!open && !words && !img.images.length) return <View style={{ paddingHorizontal: compact ? 14 : 12, paddingBottom: 12 }}>
    <Pressable accessibilityRole="button" accessibilityLabel={tr("needsYou.yourQuestions.askTheMainAgent")} accessibilityHint={tr("needsYou.yourQuestions.opensAFieldForAQuestionTo")} onPress={() => setOpen(true)}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, paddingHorizontal: 10, borderRadius: 6, backgroundColor: pressed ? c.surface2 : c.surface1 })}>
      <Icon name="MessageSquarePlus" size={16} color={c.foregroundMuted} />
      <Text style={[t.body, { color: c.foregroundMuted, flex: 1 }]}>{tr("needsYou.yourQuestions.askTheMainAgent2")}</Text>
    </Pressable>
  </View>;
  return <SubmitScope message compact={compact} enabled={sendable(words, img) && !busy} onSubmit={send}><View {...PRIMARY_FORM} style={{ gap: 6, paddingHorizontal: compact ? 14 : 12, paddingBottom: 12 }}>
    <AgentField theme={theme} compact={compact} label={tr("needsYou.yourQuestions.askTheMainAgent")} placeholder={tr("needsYou.yourQuestions.askTheMainAgent2")} value={words} onChange={setWords} disabled={busy} autoFocus={folded} img={img} right={sendButton} />
    {!!error && <Text accessibilityRole="alert" style={[t.meta, { color: c.statusDanger }]}>{error}</Text>}
  </View></SubmitScope>;
}

/** One history row: how it ended, when, where from; the question; tap to read the answer; its replies under it. */
function HistoryRow({ r, replies, theme, compact, now, depth = 0 }: { r: ContextRequest; replies: Map<string, ContextRequest[]>; theme: Theme; compact: boolean; now: number; depth?: number }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const [open, setOpen] = useState(false);
  const unread = unreadAnswer(r);
  const line = [questionOutcome(r), ago(r.settledAt ?? r.askedAt, now), questionSource(r)].filter(Boolean).join(" · ");
  const kids = replies.get(r.id) ?? [];
  const readable = !!r.answer || r.state === "failed";
  return <View>
    <Pressable accessibilityRole="button" aria-expanded={readable ? open : undefined} accessibilityState={readable ? { expanded: open } : undefined} accessibilityLabel={`${r.ask}. ${line}`} disabled={!readable} onPress={() => setOpen(v => !v)}
      style={state => ({ gap: 4, paddingVertical: 10, paddingLeft: 10 + depth * 14, paddingRight: 10, borderTopWidth: depth ? 0 : 1, borderTopColor: c.border, borderRadius: depth ? 6 : 0,
        backgroundColor: (state as { hovered?: boolean }).hovered && readable ? c.surface1 : "transparent" })}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        {depth > 0 && <Icon name="CornerDownRight" size={12} color={c.foregroundMuted} />}
        <Text style={[t.meta, { flex: 1 }]}>{line}</Text>
        {unread && <View style={{ paddingHorizontal: 8, paddingVertical: 1, borderRadius: 999, backgroundColor: tint(c.statusWarning, c) }}><Text style={[t.small, { color: c.statusWarning, fontWeight: "600" }]}>{tr("needsYou.yourQuestions.unread")}</Text></View>}
        {readable && <Icon name={open ? "ChevronUp" : "ChevronDown"} size={14} color={c.foregroundMuted} />}
      </View>
      <RichText plain style={[t.body, { fontSize: compact ? 15 : 14, lineHeight: compact ? 22 : 20 }]}>{r.ask}</RichText>
    </Pressable>
    {/* The answer sits below the row's tap target, so its links stay links (rich-text.tsx: no link inside a pressable row). */}
    {open && readable && <View style={{ marginLeft: 22 + depth * 14, marginRight: 10, marginBottom: 10, borderLeftWidth: 2, borderLeftColor: withAlpha(c.foregroundMuted, 0.4), paddingLeft: 12 }}>
      {r.answer ? <AnswerText theme={theme} style={t.body}>{r.answer}</AnswerText> : <Text style={[t.meta, { color: c.statusDanger }]}>{r.error ?? tr("needsYou.yourQuestions.theQuestionDidnTReachTheAgent")}</Text>}
    </View>}
    {kids.map(k => <HistoryRow key={k.id} r={k} replies={replies} theme={theme} compact={compact} now={now} depth={depth + 1} />)}
  </View>;
}

/** The history: search over questions and answers, All / Open / Tasks, newest first, replies as a thread. */
export function QuestionHistory({ workspaceId, theme, compact }: { workspaceId: string; theme: Theme; compact: boolean }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const now = useNow(30_000);
  const { all } = useWorkspaceQuestions(workspaceId);
  const [query, setQuery] = useKept(`your-questions:${workspaceId}:search`, "");
  const [filter, setFilter] = useState<HistoryFilter>("all");
  const counts = useMemo(() => Object.fromEntries(HISTORY_FILTERS.map(f => [f, questionHistory(all, { filter: f }).length])) as Record<HistoryFilter, number>, [all]);
  const [physical, onLayoutQuery] = usePhysicalQuery(query);
  const { rows: shown, layoutHint } = searchQuestionHistory(all, { filter, query, physical });
  // A thread: a reply sits under its question when both are shown; otherwise it stands on its own.
  const ids = new Set(shown.map(r => r.id));
  const replies = new Map<string, ContextRequest[]>();
  for (const r of [...shown].reverse()) if (r.parentId && ids.has(r.parentId)) replies.set(r.parentId, [...(replies.get(r.parentId) ?? []), r]);
  const roots = shown.filter(r => !r.parentId || !ids.has(r.parentId));
  return <View style={{ gap: 10 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, minHeight: compact ? 44 : 34, borderRadius: 6, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface0 }}>
      <Icon name="Search" size={14} color={c.foregroundMuted} />
      <Field accessibilityLabel={tr("needsYou.yourQuestions.searchQuestionsAndAnswers")} placeholder={tr("needsYou.yourQuestions.searchQuestionsAndAnswers")} placeholderTextColor={c.foregroundMuted} value={query} onChangeText={setQuery} onLayoutQuery={onLayoutQuery}
        style={{ flex: 1, minWidth: 0, paddingVertical: 6, color: c.foreground, fontSize: compact ? 15 : 13, outlineStyle: "none" } as object} />
      {!!query && <IconButton theme={theme} compact={compact} icon="X" label={tr("needsYou.yourQuestions.clearTheSearch")} onPress={() => setQuery("")} />}
    </View>
    {!!query.trim() && <LayoutNotice theme={theme} query={layoutHint} dense={compact} />}
    <View accessibilityRole="radiogroup" accessibilityLabel={tr("needsYou.yourQuestions.show")} style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {HISTORY_FILTERS.map(f => <Pressable key={f} accessibilityRole="radio" accessibilityState={{ checked: filter === f }} accessibilityLabel={`${filterLabels()[f]}, ${counts[f]}`} onPress={() => setFilter(f)}
        style={{ minHeight: compact ? 44 : 26, justifyContent: "center", paddingHorizontal: 10, borderRadius: 999, backgroundColor: filter === f ? c.foreground : c.surface2 }}>
        <Text style={[t.meta, { color: filter === f ? c.surface0 : c.foregroundMuted, fontWeight: filter === f ? "600" : "400" }]}>{`${filterLabels()[f]} ${counts[f]}`}</Text>
      </Pressable>)}
    </View>
    <View>
      {/* Pages of 25 threads (invariant pr-scale-lists-batch-not-throw, "every list pages"): 30 days of questions never draw at once. */}
      <PagedRows items={roots} searching={!!query} resetKey={`${filter}|${query}`} theme={theme} compact={compact} noun="questions"
        row={r => <HistoryRow key={r.id} r={r} replies={replies} theme={theme} compact={compact} now={now} />} />
      {!roots.length && <Text style={[t.meta, { paddingVertical: 12 }]}>{query ? tr("needsYou.yourQuestions.noQuestionOrAnswerHasThoseWords") : filter === "open" ? tr("needsYou.yourQuestions.nothingOpenEveryQuestionHasItsAnswer") : filter === "tasks" ? tr("needsYou.yourQuestions.noAnswerHasBecomeATaskYet") : tr("needsYou.yourQuestions.noQuestionsYetAskOneAbove")}</Text>}
    </View>
  </View>;
}

const noSubscribe = () => () => undefined;
/** Whether Paseo's directory has the workspace running: the store Home and the panel already keep, no read of its own. */
export function useWorkspaceRunning(paseo: PaseoWorkspaces | undefined, workspaceId: string): boolean {
  return useSyncExternalStore(paseo?.subscribe ?? noSubscribe, () => !!paseo?.get(workspaceId)?.archive?.running, () => false);
}

/**
 * The card. `openAgent` opens an agent's chat (absent where there is no navigation). Phones open the history in a
 * sheet; desktop unfolds it in the card.
 */
export function YourQuestionsCard({ workspaceId, mainAgentId, theme, compact, openAgent, style, running = false, foldAsk = false, fold = false, historyOpen = false }: { workspaceId: string; mainAgentId: string | null; theme: Theme; compact: boolean; openAgent?: (agentId: string) => void; style?: object;
  /** Paseo's directory says the workspace is running (no read of its own): asking rows add "the agent is mid-turn". */ running?: boolean;
  /** The pane has a docked reply field: the ask field stays one line until tapped. */ foldAsk?: boolean;
  /** The workspace panel's section: the header folds it (client/fold.tsx), keeping its counts. */ fold?: boolean;
  /** History starts open on desktop (the new view's reader, opened from its Your questions row: the kept answers are why it was opened). */ historyOpen?: boolean }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const now = useNow(30_000);
  const q = useWorkspaceQuestions(workspaceId);
  const [history, setHistory] = useState(historyOpen && !compact);
  const counts = questionCounts({ unread: q.unread, asking: q.asking });
  const total = q.all.length;
  const folding = useFold(fold ? PANEL_FOLDS.questions : null, true);
  const open = folding.open;
  const [hintOpen, setHintOpen] = useState(false);
  const help = useHint(setHintOpen);
  const headStyle = { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, paddingHorizontal: compact ? 14 : 12, paddingTop: 12, paddingBottom: 10, minHeight: compact ? 44 : undefined } as const;
  const headInner = <>
    <Icon name="MessageSquareReply" size={compact ? 16 : 14} color={c.foregroundMuted} />
    <Text accessibilityRole={fold ? undefined : "header"} numberOfLines={fold ? 1 : undefined} style={[t.label, { flexShrink: 1, minWidth: 0 }]}>{tr("needsYou.yourQuestions.yourQuestions")}</Text>
    {open && <HintIcon hint={help} text={textNow()("needsYou.yourQuestions.theAnswerLandsHereQuestionsYouAskIn")} theme={theme} compact={compact} label={tr("needsYou.yourQuestions.aboutYourQuestions")} />}
    <View style={{ flex: 1 }} />
    {!!counts && <View accessibilityLabel={counts} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      {!!q.unread.length && <View style={{ paddingHorizontal: 8, paddingVertical: 1, borderRadius: 999, backgroundColor: c.surface2 }}><Text style={[t.meta, { color: c.foreground, fontWeight: "600" }]}>{tr("needsYou.yourQuestions.answer", { count: q.unread.length })}</Text></View>}
      {!!q.asking.length && <Text style={t.meta}>{tr("needsYou.yourQuestions.asking2", { length: q.asking.length })}</Text>}
    </View>}
  </>;
  const header = fold
    ? <View accessibilityRole="header"><FoldButton open={open} onToggle={folding.toggle} label={counts ? tr("needsYou.yourQuestions.yourQuestions2", { counts: counts }) : tr("needsYou.yourQuestions.yourQuestions")} theme={theme} chevron="end"
        style={(hovered, pressed) => [headStyle, { flexWrap: "nowrap", paddingTop: 10, paddingBottom: open ? 8 : 10, backgroundColor: pressed ? c.surface2 : hovered ? c.surface1 : "transparent" }]}>{headInner}</FoldButton></View>
    : <View style={headStyle}>{headInner}</View>;
  const historyRow = total > 0 && <Pressable accessibilityRole="button" aria-expanded={compact ? undefined : history} accessibilityState={compact ? undefined : { expanded: history }} accessibilityLabel={tr("needsYou.yourQuestions.historyQuestion", { count: total })} accessibilityHint={tr("needsYou.yourQuestions.searchEveryQuestionAndAnswerKept30")} onPress={() => setHistory(v => !v)}
    style={state => ({ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: compact ? 14 : 12, minHeight: compact ? 48 : 38, borderTopWidth: 1, borderTopColor: c.border,
      backgroundColor: (state as { hovered?: boolean }).hovered ? c.surface1 : "transparent" })}>
    <Icon name={!compact && history ? "ChevronDown" : "ChevronRight"} size={14} color={c.foregroundMuted} />
    <Text style={[t.body, { color: c.foregroundMuted }]}>{tr("needsYou.yourQuestions.history", { total: total })}</Text>
    <View style={{ flex: 1 }} />
    {!compact && <Text numberOfLines={1} style={t.small}>{tr("needsYou.yourQuestions.searchKept30Days")}</Text>}
  </Pressable>;
  return <View {...({ dataSet: { yourQuestions: workspaceId } } as object)} style={[{ marginHorizontal: compact ? 16 : 12, marginTop: 12, borderRadius: 8, backgroundColor: c.surface0, overflow: hintOpen ? "visible" : "hidden", zIndex: hintOpen ? 30 : undefined },
    // In the panel it is one of the sections, raised like the others. Amber is Needs you's alone (invariant 135): an
    // unread answer says so in its neutral chip, not with an amber border.
    fold ? raised(c) : { borderWidth: 1, borderColor: c.border }, style]}>
    {/* An open hint draws above the header, past the card's top edge, so it never hides the ask field it is about; the
        card stops clipping while it is open. */}
    <View style={{ zIndex: hintOpen ? 30 : undefined }}>{header}{open && <HintBubble hint={help} text={textNow()("needsYou.yourQuestions.theAnswerLandsHereQuestionsYouAskIn")} theme={theme} place="above" />}</View>
    {open && <>
    <AskField workspaceId={workspaceId} theme={theme} compact={compact} folded={foldAsk} />
    {q.unread.map(r => <AnswerItem key={r.id} r={r} theme={theme} compact={compact} now={now} mainAgentId={mainAgentId} openAgent={openAgent} />)}
    {q.asking.map(r => <AskingItem key={r.id} r={r} theme={theme} compact={compact} now={now} busyAgent={!!running} />)}
    {historyRow}
    {!compact && history && <View style={{ paddingHorizontal: 12, paddingBottom: 12, paddingTop: 2 }}><QuestionHistory workspaceId={workspaceId} theme={theme} compact={false} /></View>}
    {compact && <Modal title={tr("needsYou.yourQuestions.yourQuestions")} icon={<Icon name="MessageSquareReply" size={18} color={c.foregroundMuted} />} open={history} onOpenChange={next => { if (!next) setHistory(false); }}>
      <Modal.Content contentContainerStyle={{ padding: 16 }}>
        <QuestionHistory workspaceId={workspaceId} theme={theme} compact />
      </Modal.Content>
    </Modal>}
    </>}
  </View>;
}

