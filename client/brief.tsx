import { useAskPrs } from "./ask-refs";
import { unnamedLinks } from "../shared/change-refs";
import { linkablePrs } from "../shared/lite-list";
import { useText } from "./i18n";
import { english, type Tr } from "../shared/i18n";
import { PrHover, pressLink } from "./pr-link";
import { cardChecksPr, useRerun } from "./check-actions";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useChatCardsOn } from "./display-store";
import { useInChatSection } from "./host-chat";
import { useKept } from "./kept";
import { Spinner } from "./motion";
import { LinkWorkspaceProvider, openLinkQuietly } from "./open-link";
import { browserKey, liveBriefKey, LIVE_BRIEF_POLL_MS, workspaceKey } from "./keys";
import { Platform, View, useWindowDimensions } from "react-native";
import { Pressable, Text } from "./text";
import { useRoleScale } from "./type-scale";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type PluginClientContext, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { useRoutedRpc as useRpc } from "./fleet";
import { deliveryStatus } from "../shared/queue";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { reportsStoppedPrompt, wholeBrief, decisionLine, BRIEF_KIND, briefCardAsk, BRIEF_VERSION, askedDecisions, stillAsked, cardPicks, decisionQuestion, notedCount, pickedCount, briefSchema, collapsedLine, outcomeLabel, extrasFit, hasOriginal, nothingNeededLine, quietDone, isTight, pastRows, pastTone, selectsFirst, sendBar, shownBrief, pastAsk, liveBrief, newAnswerId, answeredOutcome, type Brief, type BriefDecision, type BriefMove, adviceOnly } from "../shared/brief";
import { needsYou, ungroupedNeeds } from "../shared/attention";
import { foldedAsk } from "../shared/needs-block";
import { age, briefOutlived } from "../shared/inbox";
import { noReviewReposVersion, onNoReviewRepos } from "../shared/pr-workflow";
import { briefKey, HEADLINE_WORD } from "../shared/headline";
/** The card's kind word comes from the same table as the pill and the Needs-you row. */
const word = (kind: Brief["kind"]) => HEADLINE_WORD[briefKey(kind)];
import { answerQuestionRpc, briefActionRpc, browserStatusRpc, inboxBriefRpc } from "../shared/contracts";
import { ImageField, ONE_ANSWER_IMAGES, sendable, wordsToSend, STILL_READING, useImageAttachments, type ImageAttachments } from "./image-attach";
import { AnswerImages } from "./answer-images";
import { errorText, mootNote } from "../shared/errors";
import { PRIMARY_FORM } from "./dock";
import { OptionList, OptionRow as SharedOptionRow } from "./option-list";
import { optionWords } from "./option-label";
import { CardLinkRow } from "./card-link";
import { CopyText } from "./copy-text";
import { QuestionContextBlock } from "./question-context";
import { CardAlert } from "./card-alert";
import { QuestionBody } from "./questions";
import { NeedsYouBlock, SettledLine } from "./needs-you";
import { cardHolds, ownNeed } from "../shared/card-items";
import { shortPrLinks } from "../shared/links";
import { ADD_WORDS, OTHER, OTHER_LABEL, OWN_ANSWER_HINT, briefAnswerStatus, isDoneOnly, isOpen, isOther, repeatsTitle, runsNow, TASK_DONE, type Question } from "../shared/questions";
import type { ListQuestion, ListWorkspace } from "../shared/list";
import { useAnswerRead, useDetailGate, useWorkspace } from "./workspace-data";
import { SubmitScope, focusRing, submitHint, text, useNow } from "./kit";
import { PrLinksProvider, RichText, monoFamily } from "./rich-text";
import { useMergeButtons } from "./merge-button";
import { useReviewerButtons } from "./reviewers-button";
import { askPrs } from "../shared/presentation";
import { clearDraft, getDraft, setDraft, useDraft, useDrafts } from "./question-draft";
import { keptImages, setImages as setDraftImages } from "./reply-draft";
import { cardReplyKey, decisionDraftKey, draftsToDrop, questionDraftKey } from "../shared/question-draft";
import { PrSheet, openWorkspacePr } from "./pr-sheet";
import { disabledPrimary, isLight, withAlpha, type Colors } from "./theme";
import { dismissToast, notice, runAction, runUndoable } from "./toasts";
import { DismissX, RevealScope, useDismiss } from "./dismiss";
import { clearPendingAnswer, confirmPendingAnswer, failPendingAnswer, markSentHere, sendAnswerChecked, setPendingAnswer } from "./pending-answers";
import { DictatedField } from "./dictation";
import type { Theme } from "./theme";
import { CommandRow, WhyText, useLeadsWithRun } from "./command-row";
import { explains } from "../shared/ask-text";
import { noteLastKnownHost } from "./last-known";
import { NoteLink } from "./note-link";
import { askEnded } from "../shared/ask-ended";
import { hoverTitle } from "./hover-title";
import { dateText } from "../shared/kept-intl";

/**
 * The brief card (design §2): the ask in one line, decisions as option rows, only the context needed, and the one
 * move for this kind of ask. It sits at the end of the timeline, right above the composer and the Needs-you control.
 */
export type BriefDeps = {
  signOff(agentId: string): void;
  openNext(from: string): void;
  openAgent(agentId: string): void;
  /** The workspace's list form (shared/list.ts); the PR sheet reads the full one itself. */
  workspace(id: string): ListWorkspace | undefined;
  /**
   * The store `workspace` reads, so the card draws again when its workspace changes (an-answered-question-leaves-the-card):
   * a question answered elsewhere leaves the card even on a page that shows only the chat.
   */
  live?: { subscribe(listener: () => void): () => void; version(): number; revisionOf(id: string): number | undefined };
  /** The agent's Needs-you inbox row, so a card knows whether its brief is an ask (briefAsks). */
  row?(agentId: string): { brief?: { commandAt?: string } | null; needs?: unknown; status?: string; turnStartedAt?: string | null } | null;
  /** The inbox those rows come from: a command that started or ended is drawn at once, not at the card's next read. */
  rows?: { subscribe(listener: () => void): () => void };
  /** Opens Follow-up's panel for a workspace whose record this client hasn't loaded yet. */
  openPanel(workspaceId: string): void;
  /** Done's Undo window, so the composer pill says Done (and its Undo cancels the same toast) until it ends. */
  noteDone?(agentId: string, cancel: () => void): void;
  endDone?(agentId: string): void;
  /** answering-is-optimistic: the agent's inbox row reads as answered while the card's answer is on its way; returns the rollback. */
  holdAnswered?(agentId: string): () => void;
};

const noLive = () => () => undefined;
const noVersion = () => 0;
/** Kinds the developer has to act on wear the attention tone; a plain finish and the fallback stay neutral. */
const ACTS: Brief["kind"][] = ["decision", "action", "review", "reviewers", "permission", "paused", "error"];
const ICON: Record<Brief["kind"], string> = { decision: "MessageCircleQuestion", action: "Hand", review: "GitPullRequest", reviewers: "UserPlus", permission: "ShieldQuestion", paused: "CirclePause", error: "CircleX", done: "CircleCheck", unknown: "CircleDashed" };
const kindTone = (kind: Brief["kind"], c: Colors) => kind === "error" ? c.statusDanger : kind === "review" || kind === "done" ? c.statusSuccess : kind === "unknown" ? c.foregroundMuted : c.statusWarning;
const factTone = (tone: string, c: Colors) => tone === "ok" ? c.statusSuccess : tone === "warn" ? c.statusWarning : tone === "bad" ? c.statusDanger : c.foregroundMuted;
/** The time in the device's own format (12- or 24-hour), like the chat's timestamps. */
const clock = (iso: string | null) => { if (!iso) return ""; const d = new Date(iso); return Number.isFinite(d.getTime()) ? dateText(d, [], { hour: "numeric", minute: "2-digit" }) : ""; };
/** Web keyboard focus: a visible ring, since sending an answer is one-shot. Not after a tap, where it read as a state. */
const ring = (focused: boolean | undefined, c: Colors) => focusRing(focused, c);

function Btn({ label, icon, primary, onPress, c, compact, disabled, shortcut = false, hint, loading = false }: { label: string; icon?: string; primary?: boolean; onPress: () => void; c: Colors; compact: boolean; disabled?: boolean; shortcut?: boolean; hint?: string; loading?: boolean }) {
  // A disabled primary is neutral (disabledPrimary), the same as kit's Button: no faded accent, no key hint.
  const off = primary && disabled ? disabledPrimary(c) : null;
  const fg = off ? off.text : primary ? c.accentForeground : c.foreground;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint} accessibilityState={{ disabled: disabled || loading, busy: loading }} disabled={disabled || loading} onPress={onPress}
    style={({ hovered, pressed, focused }: { hovered?: boolean; pressed: boolean; focused?: boolean }) => ({ ...ring(focused, c), minHeight: compact ? 44 : 32, paddingHorizontal: compact ? 14 : 12, borderRadius: 6, flexDirection: "row", alignItems: "center", gap: 6, justifyContent: "center", opacity: disabled && !off ? 0.5 : 1,
      backgroundColor: off ? off.fill : primary ? (pressed ? withAlpha(c.accent, 0.85) : hovered ? withAlpha(c.accent, 0.92) : c.accent) : pressed || hovered ? c.surface2 : "transparent",
      borderWidth: primary ? 0 : 1, borderColor: c.border, flexGrow: compact ? 1 : 0 })}>
    {/* In flight: the label stays and the shared Spinner takes the icon's place (invariant 819), as kit's Button does. */}
    {loading ? <Spinner color={fg} size={compact ? 16 : 14} label={label} /> : icon ? <Icon name={icon} size={compact ? 16 : 14} color={fg} /> : null}
    <Text numberOfLines={1} style={{ color: fg, fontSize: compact ? 14 : 13, lineHeight: compact ? 19 : 17, fontWeight: "600" }}>{label}</Text>
    {shortcut && !disabled && !compact && Platform.OS === "web" && <Text accessibilityElementsHidden importantForAccessibility="no" style={{ color: fg, opacity: 0.6, fontSize: 11, lineHeight: 16, fontWeight: "500" }}>{submitHint()}</Text>}
  </Pressable>;
}

/**
 * The card's picks, Something else's words and notes live in the one draft store (client/question-draft.ts,
 * an-answer-in-progress-is-never-lost): a decision that is a tracked question shares its draft with every other surface
 * showing that question (the view's Needs you, Home, the pill), keyed by the question; a brief-only decision is keyed by
 * what it asks, never by the brief, so the same decision re-sent on a newer brief keeps its draft
 * (a-re-sent-ask-keeps-its-draft). The one text field is Something else's answer once Something else is picked, else the note.
 */
type Where = { workspaceId?: string | null; agentId: string };
const draftKeyOf = (b: Pick<Brief, "id" | "questionIds" | "decisions">, where: Where, decisionId: string) =>
  where.workspaceId && b.questionIds.includes(decisionId) ? questionDraftKey(where.workspaceId, decisionId)
    : decisionDraftKey(where.workspaceId ?? where.agentId, b.decisions.find(d => d.id === decisionId) ?? { question: decisionId, options: [] });
function cardDrafts(b: Pick<Brief, "id" | "questionIds" | "decisions">, where: Where) {
  const picks: Record<string, string> = {}, words: Record<string, string> = {}, notes: Record<string, string> = {}, notesOpen: Record<string, string> = {};
  for (const d of b.decisions) {
    const k = getDraft(draftKeyOf(b, where, d.id)); if (!k) continue;
    if (k.choice) picks[d.id] = k.choice;
    if (isOther(k.choice)) { if (k.words) words[d.id] = k.words; }
    else { if (k.words) notes[d.id] = k.words; if (k.noteOpen) notesOpen[d.id] = "1"; }
  }
  return { picks, words, notes, notesOpen };
}
/**
 * A sent answer leaves nothing behind on the card: picks, Something else's words and notes, drafted before the send
 * started (`sentAt`), so words another copy of the card typed while it was in flight stay.
 */
const clearCard = (b: Pick<Brief, "id" | "questionIds" | "decisions">, where: Where, sentAt: number) => { for (const d of b.decisions) clearDraft(draftKeyOf(b, where, d.id), { before: sentAt }); };
/**
 * Which decision a card's pasted images are drawn in, and so answer (an-image-alone-is-enough): the one they were added
 * to while its field is open, else the last with an open field, else none. One value for both, so the picture never goes
 * with another answer than the one it sits in.
 */
const picturedIn = (decisions: readonly { id: string }[], picks: Record<string, string>, notesOpen: Record<string, string>, addedTo: string | null) => {
  const drawn = decisions.filter(d => isOther(picks[d.id]) || !!notesOpen[d.id]).map(d => d.id);
  return addedTo && drawn.includes(addedTo) ? addedTo : drawn.at(-1) ?? null;
};
/** Picks that can be sent: Something else counts only once it has words or the card an image. */
const ready = (picks: Record<string, string>, words: Record<string, string>, pictured: string | null) => Object.fromEntries(Object.entries(picks).filter(([id, c]) => !isOther(c) || !!words[id]?.trim() || id === pictured));

/**
 * One option. `send` answers on tap (a single-decision card); `select` marks it as this decision's pick (a card with
 * several decisions, sent together); `readonly` shows a past card, the chosen option marked and the rest dimmed.
 */
function OptionRow({ option, recommended, sending, disabled, tight, open, onToggle, onPress, c, compact, mode = "send", selected = false, answered = false, other = false, answerLabel: givenAnswerLabel, withNote = false }: {
  option: BriefDecision["options"][number]; recommended: boolean; sending: boolean; disabled: boolean; tight: boolean; open: boolean; onToggle: () => void; onPress: () => void; c: Colors; compact: boolean;
  mode?: "send" | "select" | "readonly"; selected?: boolean; answered?: boolean; other?: boolean; answerLabel?: string;
  /** A single-decision card with a note typed: the tap sends this letter with it, and the row says so. */
  withNote?: boolean;
}) {
  const tr = useText();
  const answerLabel = givenAnswerLabel ?? tr("home.optionRow.yourAnswer");
  // The shared option row (client/option-list.tsx), as every surface draws it; this adds the card's own modes.
  const showDetail = !!option.consequence && (!tight || open);
  const readonly = mode === "readonly";
  // Something else marks itself in send mode too: tapping it opens the answer field instead of sending.
  const marked = selected && (mode !== "send" || other);
  // A past card mutes what wasn't picked through colour, not opacity, so it stays readable.
  const dim = !readonly && disabled && !sending;
  const muted = readonly && answered && !selected;
  const noted = withNote && mode === "send" && !other;
  const chip = noted ? <View style={{ flexDirection: "row", alignItems: "center", gap: 5, alignSelf: compact ? "flex-start" : "center", marginTop: compact ? 4 : 0, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: withAlpha(c.accent, isLight(c) ? 0.08 : 0.14) }}>
    <Icon name="Send" size={12} color={c.accent} />
    <Text numberOfLines={1} style={{ color: c.accent, fontSize: 12, lineHeight: 16, fontWeight: "600" }}>{tr("home.optionRow.sendWithNote", { letter: option.letter })}</Text>
  </View> : null;
  const words = optionWords(option.label);
  const label = noted ? tr("home.optionRow.sendWithYourNote", { letter: option.letter, option: words, recommendation: recommended ? tr("home.optionRow.recommended") : "" }) : other ? `${words}${readonly ? `: ${optionWords(option.consequence)}` : tr("home.optionRow.writeYourOwnAnswer")}` : mode === "select" ? `${option.letter}: ${words}${recommended ? tr("home.optionRow.recommended") : ""}` : readonly ? `${option.letter}: ${words}${selected ? tr("home.optionRow.yourAnswer2") : ""}` : tr("home.optionRow.answer", { letter: option.letter, option: words, recommendation: recommended ? tr("home.optionRow.recommended") : "" });
  const radio = mode === "select" || other && !readonly;
  return <SharedOptionRow c={c} letter={other ? undefined : option.letter} own={other} label={option.label} consequence={showDetail ? option.consequence : null} whole={option.consequence}
    recommended={recommended && !readonly} selected={marked} check disabled={disabled} still={readonly} muted={muted} dim={dim} compact={compact}
    tag={sending ? tr("home.optionRow.sending") : readonly && selected ? answerLabel : undefined} tagBusy={sending}
    role={radio ? "radio" : readonly ? "text" : "button"} a11yLabel={label} a11yHint={mode === "select" && selected ? tr("home.optionRow.tapAgainToClear") : option.consequence ?? undefined}
    a11yState={radio ? { checked: selected, disabled } : { disabled: disabled || readonly, busy: sending }} onPress={onPress}
    below={compact ? chip : null} aside={compact ? null : chip}
    trailing={tight && !!option.consequence ? <Pressable {...hoverTitle(tr(open ? "home.iconLabel.hideMeaning" : "home.iconLabel.showMeaning", { letter: option.letter }))} accessibilityRole="button" aria-expanded={open} accessibilityLabel={tr(open ? "home.iconLabel.hideMeaning" : "home.iconLabel.showMeaning", { letter: option.letter })} onPress={onToggle}
      style={({ pressed, focused }: { pressed: boolean; focused?: boolean }) => ({ ...ring(focused, c), width: 44, alignItems: "center", justifyContent: "center", borderLeftWidth: 1, borderLeftColor: c.border, backgroundColor: pressed ? c.surface2 : "transparent" })}>
      <View style={{ transform: [{ rotate: open ? "180deg" : "0deg" }] }}><Icon name="ChevronDown" size={16} color={c.foregroundMuted} /></View>
    </Pressable> : null} />;
}

/** "Add note" / "Remove note": a quiet text link (muted, 13px), 44 tall on phones. QuestionBody uses it too. */
/** The brief's answer or note field with the card's pasted images (client/image-attach.tsx); a read-only copy has none. */
/** `row`: whether this field draws the card's thumbnails. One set per card, so only its last open field does. */
function WithImages({ img, c, compact, row, children }: { img?: ImageAttachments; c: Colors; compact: boolean; row: boolean; children: ReactNode }) {
  return img ? <ImageField model={img} theme={{ colors: c }} compact={compact} row={row}>{children}</ImageField> : <>{children}</>;
}
/**
 * The card's body: decisions, error text, details, context, facts and links, and the agent's extra ask. Shared by the
 * open card and by a past card's read-only "Show full question", so a past question reads exactly as it was asked.
 */
export function BriefBody({ b, c, compact, tight, embedded, height, mode, picks, onPick, busy, onSend, words = {}, onWords, onSendOther, notes = {}, notesOpen = {}, onNote, onNoteOpen, doneIds = [], onCloseReply, img, pictured = picturedIn(b.decisions, picks, notesOpen, null), onPicture, workspace, openAgent }: {
  /**
   * The brief's workspace (list form): a decision that is a tracked question draws that question's context under it,
   * as QuestionBody does (one-answer-flow-for-every-question). Absent: the card has only its own snapshot.
   */
  workspace?: ListWorkspace; openAgent?: (agentId: string) => void;
  /** The card's pasted images (one model for its answer and note fields). Absent: read-only copies. */
  img?: ImageAttachments;
  /** The decision its images are drawn in and answer (`picturedIn`). */
  pictured?: string | null; onPicture?: (decisionId: string) => void;
  /** one-done-button: decisions answered by the card's Done button (an action card), drawn without option rows. */
  doneIds?: readonly string[];
  /** Cancel on such a card's open Reply: the reply goes and Done is back. */
  onCloseReply?: (decisionId: string) => void;
  b: Brief; c: Colors; compact: boolean; tight: boolean; embedded: boolean; height: number;
  mode: "send" | "select" | "readonly"; picks: Record<string, string>; onPick: (decisionId: string, letter: string) => void; busy: string | null; onSend?: (key: string) => void;
  words?: Record<string, string>; onWords?: (decisionId: string, text: string) => void; onSendOther?: (decisionId: string) => void;
  /** Notes on lettered picks, and which decisions have the note field open (client/question-draft.ts: they survive a remount and a reload). */
  notes?: Record<string, string>; notesOpen?: Record<string, string>; onNote?: (decisionId: string, text: string) => void; onNoteOpen?: (decisionId: string, open: boolean) => void;
}) {
  const tr = useText();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [details, setDetails] = useState(false);
  const [fullContext, setFullContext] = useState(false);
  // The context is the agent's words at Content size: a larger size fits fewer characters a line (clamps).
  const contentScale = useRoleScale("content");
  // Only the copy whose "Add note" was pressed takes focus: the chat, the panel and Home can show the same card, and a
  // field opening in another copy (the store is shared) must never pull the caret out of the one being typed in.
  const [focusNote, setFocusNote] = useState<string | null>(null);
  const [contextWidth, setContextWidth] = useState(0);
  const readonly = mode === "readonly";
  // An agent's brief_action answered this card for the developer: say whose answer it is, never "Your answer".
  const answerLabel = b.answeredBy?.startsWith("agent:") ? tr("home.briefBody.sAnswer", { agentName: b.answeredByTitle ?? tr("home.briefBody.anAgent") }) : tr("home.briefBody.yourAnswer");
  // A PR or an issue the ask's own words name is a link there (an-ask-shows-its-links), so it has no chip.
  const known = useAskPrs(workspace ?? NO_PRS, b.links).changes;
  const links = useMemo(() => unnamedLinks(b.ask, b.links, known ?? []), [b.ask, b.links, known]);
  const why = explains(b, b.ask, b.context);
  const extra = !!b.context || b.facts.length > 0 || links.length > 0;
  const showExtra = readonly || !tight || details || extrasFit(b, height);
  const numbered = b.decisions.length > 1;
  // The card has one image set (its answer and note fields share it), so its thumbnails are drawn once, in the field of
  // the answer they go with. Several open fields each drew them before.
  const rowAt = readonly ? null : pictured;
  // They all go with that one answer, so an image for another question is refused on the field it was added to.
  const [refusedOn, setRefusedOn] = useState<string | null>(null);
  const taken = !!img && (img.images.length > 0 || img.reading);
  const refusedAt = taken && refusedOn !== rowAt ? refusedOn : null;
  const imgOn = useMemo(() => Object.fromEntries(b.decisions.map(d => [d.id, img && { ...img, ...(refusedAt === d.id ? { images: [], blocked: null, refusal: ONE_ANSWER_IMAGES } : {}), add: async (incoming: Parameters<ImageAttachments["add"]>[0]) => {
    if (taken && rowAt !== null && rowAt !== d.id) { setRefusedOn(d.id); return; }
    setRefusedOn(null); onPicture?.(d.id); await img.add(incoming);
  } }])), [img, b.decisions, onPicture, taken, rowAt, refusedAt]);
  return <>
    {b.decisions.map((d, i) => { const done = !readonly && doneIds.includes(d.id); return <View key={d.id} accessibilityRole={mode === "select" ? "radiogroup" : undefined} accessibilityLabel={mode === "select" ? d.question : undefined} style={{ gap: 8 }}>
      {(line => !!line && <RichText style={{ color: c.foreground, fontSize: 14, lineHeight: 20, fontWeight: numbered ? "600" : "400" }}>{line}</RichText>)(decisionLine(b, d, numbered ? i + 1 : null))}
      {(() => { const q = workspace ? decisionQuestion(b, d.id, workspace.questions) : null; return q && workspace ? <><QuestionContextBlock workspace={workspace} question={q} theme={{ colors: c }} compact={compact} open={!readonly && isOpen(q)} openAgent={openAgent} />{!readonly && isOpen(q) && <CardAlert workspace={workspace} questionId={q.id} theme={{ colors: c } as Theme} compact={compact} />}</> : null; })()}
      {d.options.length > 0 && <View style={{ gap: 8 }}>
        <OptionList c={c}>
        {!done && d.options.map(o => <OptionRow key={o.letter} option={o} recommended={d.recommend === o.letter} mode={mode} answerLabel={answerLabel} selected={readonly ? d.chosen === o.letter : picks[d.id] === o.letter} answered={readonly && !!d.chosen}
          sending={busy === `${d.id}:${o.letter}`} disabled={!!busy} tight={tight && !readonly} withNote={!!notesOpen[d.id] && !!notes[d.id]?.trim()}
          open={!!open[`${d.id}:${o.letter}`]} onToggle={() => setOpen(v => ({ ...v, [`${d.id}:${o.letter}`]: !v[`${d.id}:${o.letter}`] }))}
          onPress={() => mode === "send" ? onSend?.(`${d.id}:${o.letter}`) : onPick(d.id, o.letter)} c={c} compact={compact} />)}
        {/* Built in after the agent's options on every decision: the developer's own answer. */}
        {!done && (!readonly || isOther(d.chosen)) && <OptionRow other option={{ letter: "", label: OTHER_LABEL, consequence: readonly ? `"${d.words ?? ""}"` : null }} recommended={false} mode={mode} answerLabel={answerLabel}
          selected={readonly ? isOther(d.chosen) : isOther(picks[d.id])} answered={readonly && !!d.chosen} sending={busy === `${d.id}:${OTHER}`} disabled={!!busy} tight={false} open={false} onToggle={() => undefined}
          onPress={() => onPick(d.id, OTHER)} c={c} compact={compact} />}
        </OptionList>
        {/* Something else's field with its Send answer, kept on screen together while typing (DockedPane). */}
        {!readonly && isOther(picks[d.id]) && <View {...PRIMARY_FORM} style={{ gap: 8 }}>
          <WithImages img={imgOn[d.id]} c={c} compact={compact} row={rowAt === d.id || refusedAt === d.id}><DictatedField theme={{ colors: c } as Theme} compact={compact} accessibilityLabel={tr("home.briefBody.yourAnswerRequired", { question: numbered ? tr("home.briefBody.toQuestion", { number: i + 1 }) : "" })} placeholder={img?.images.length && pictured === d.id ? ADD_WORDS : tr("home.briefBody.yourAnswerRequired2")} autoFocus multiline maxLength={2000}
            value={words[d.id] ?? ""} editable={!busy} onChangeText={t => onWords?.(d.id, t)}
            style={{ minHeight: compact ? 66 : 58, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: words[d.id]?.trim() ? c.border : withAlpha(c.accent, 0.7), color: c.foreground, backgroundColor: c.surface0, fontSize: 14, lineHeight: 20, textAlignVertical: "top" }} /></WithImages>
          {mode === "send" && <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
            <Btn shortcut label={tr("home.briefBody.sendAnswer")} loading={busy === `${d.id}:${OTHER}`} icon="Send" primary disabled={!sendable(words[d.id], img) || !!busy} onPress={() => onSendOther?.(d.id)} c={c} compact={compact} />
            {done && onCloseReply && <NoteLink icon="X" label={tr("home.briefCardBody.cancel")} a11y={tr("home.briefCardBody.closeTheReplyWithoutSending")} disabled={!!busy} onPress={() => onCloseReply(d.id)} c={c} compact={compact} />}
            {!words[d.id]?.trim() && !(img?.images.length && pictured === d.id) && <Text style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{OWN_ANSWER_HINT}</Text>}
          </View>}
        </View>}
        {/* A note on a lettered pick ("A, but…"): quiet until asked for, never in the way of the one-tap answer. */}
        {!readonly && !done && !isOther(picks[d.id]) && (notesOpen[d.id] ? <View {...PRIMARY_FORM} style={{ gap: 6, marginTop: 2 }}>
          <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16, fontWeight: "600" }}>{tr("home.briefBody.note")}</Text>
          <WithImages img={imgOn[d.id]} c={c} compact={compact} row={rowAt === d.id || refusedAt === d.id}><DictatedField theme={{ colors: c } as Theme} compact={compact} accessibilityLabel={tr("home.briefBody.noteForTheAgentOptional", { decision: numbered ? tr("home.briefBody.onDecision", { number: i + 1 }) : "" })} placeholder={mode === "select" ? tr("home.briefBody.sentWithYourPickForThisDecision") : tr("home.briefBody.sentWithTheOptionYouTap")} autoFocus={focusNote === d.id} multiline maxLength={2000} value={notes[d.id] ?? ""} editable={!busy} onChangeText={t => onNote?.(d.id, t)}
            style={{ minHeight: compact ? 66 : 58, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: c.border, color: c.foreground, backgroundColor: c.surface0, fontSize: 14, lineHeight: 20, textAlignVertical: "top" }} /></WithImages>
          <NoteLink icon="X" label={tr("home.briefBody.removeNote")} a11y={tr("home.briefBody.removeTheNote", { decision: numbered ? tr("home.briefBody.onDecision", { number: i + 1 }) : "" })} disabled={!!busy} onPress={() => { onNote?.(d.id, ""); onNoteOpen?.(d.id, false); setFocusNote(null); }} c={c} compact={compact} />
        </View> : <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 14 }}>
          <NoteLink icon="MessageSquarePlus" label={tr("home.briefBody.addNote")} a11y={numbered ? tr("home.briefBody.addNoteToDecision", { number: i + 1 }) : tr("home.briefBody.addNote")} disabled={!!busy} onPress={() => { setFocusNote(d.id); onNoteOpen?.(d.id, true); }} c={c} compact={compact} />
        </View>)}
      </View>}
      {readonly && !!d.chosen && !isOther(d.chosen) && !!d.words && <RichText selectable linkColor={c.foreground} style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 18 }}>{tr("home.briefBody.note2", { words: d.words })}</RichText>}
      {readonly && b.state === "answered" && d.options.length > 0 && !d.chosen && numbered && <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{tr("home.briefBody.skipped")}</Text>}
      {!readonly && b.questionIds.length > 0 && mode === "send" && !tight && !d.options.length && <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{embedded ? tr("home.briefBody.replyBelow") : tr("home.briefBody.replyInTheComposer")}</Text>}
      {!readonly && b.questionIds.length > 0 && (mode === "select" || tight) && !d.options.length && <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{embedded ? tr("home.briefBody.replyBelow") : tr("home.briefBody.replyInTheComposer")}</Text>}
    </View>; })}

    {!!b.mono && !b.ask.endsWith(b.mono) && <View style={{ borderRadius: 8, backgroundColor: withAlpha(c.statusDanger, isLight(c) ? 0.07 : 0.1), paddingHorizontal: 10, paddingVertical: 8 }}>
      <RichText textRole="code" selectable numberOfLines={tight && !readonly ? 3 : undefined} style={{ color: c.foreground, fontFamily: monoFamily, fontSize: 12, lineHeight: 18 }}>{b.mono}</RichText>
    </View>}

    {!readonly && extra && tight && !extrasFit(b, height) && <Pressable accessibilityRole="button" aria-expanded={details} accessibilityLabel={details ? tr("home.briefBody.hideDetails") : tr("home.briefBody.showDetails")} onPress={() => setDetails(v => !v)} hitSlop={6}
      style={{ flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start", minHeight: compact ? 44 : 24 }}>
      <View style={{ transform: [{ rotate: details ? "90deg" : "0deg" }] }}><Icon name="ChevronRight" size={14} color={c.foregroundMuted} /></View>
      <Text style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 18, fontWeight: "500" }}>{tr("home.briefBody.details")}</Text>
    </Pressable>}

    {showExtra && !!b.context && <View onLayout={e => setContextWidth(e.nativeEvent.layout.width)}>
      <RichText selectable linkColor={c.foreground} numberOfLines={readonly || fullContext ? undefined : CONTEXT_LINES} style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 19 }}>{b.context}</RichText>
    </View>}
    {/* Clamped by lines (a word boundary, with an ellipsis), never cut in the data; long context opens in full. */}
    {showExtra && !readonly && clamps(b.context, CONTEXT_LINES, contextWidth / contentScale) && <Reveal label={tr("home.briefBody.showMore")} openLabel={tr("home.briefBody.showLess")} open={fullContext} onPress={() => setFullContext(v => !v)} c={c} compact={compact} />}

    {/* a-text-beside-a-command-explains-it: why, before the command itself. */}
    {!readonly && !!b.text && why && <WhyText text={b.text} theme={{ colors: c } as Theme} compact={compact} />}

    {/* ask-to-run-shows-the-command: an Action's command after its reason, verbatim with Copy and Open in terminal, while it asks. */}
    {!readonly && !!b.command && <CommandRow command={b.command} ran={b.ran} running={b.running} workspaceId={b.workspaceId ?? workspace?.id ?? null} theme={{ colors: c } as Theme} compact={compact} />}

    {/* an-ask-carries-its-text: what they send or paste, whole, with Copy. */}
    {!readonly && !!b.text && !why && <CopyText text={b.text} theme={{ colors: c } as Theme} compact={compact} />}

    {/* an-ask-carries-what-it-points-at: a card the ask links draws as a question's card row does. */}
    {showExtra && !!workspace && b.links.filter(l => l.card).map(l => <CardLinkRow key={l.card} workspace={workspace} cardId={l.card!} theme={{ colors: c } as Theme} compact={compact} />)}

    {showExtra && (b.facts.length > 0 || links.some(l => !l.card)) && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {b.facts.slice(0, 3).map((f, i) => { const col = factTone(f.tone, c); return <View key={`f${i}`} style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 8, minHeight: 24, borderRadius: 6, backgroundColor: f.tone === "muted" ? c.surface2 : withAlpha(col, isLight(c) ? 0.1 : 0.14) }}>
        <Icon name={f.icon} size={12} color={col} />
        <Text style={{ color: f.tone === "muted" || isLight(c) ? c.foreground : col, fontSize: 12, lineHeight: 16, fontWeight: "500" }}>{f.label}</Text>
      </View>; })}
      {/* A link to a PR previews it on hover and opens its page (invariants 461, 462). */}
      {links.filter(l => !l.card).map((l, i) => <PrHover key={`l${i}`} url={l.url} browser={() => l.url && openLinkQuietly(l.url, { workspaceId: b.workspaceId })}><Pressable accessibilityRole={l.url ? "link" : "text"} disabled={!l.url} onPress={e => l.url && pressLink(l.url, () => openLinkQuietly(l.url!, { workspaceId: b.workspaceId }), e)} hitSlop={compact ? 10 : 4}
        style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 8, minHeight: 24, borderRadius: 6, backgroundColor: c.surface2 }}>
        <Icon name={l.url ? "ExternalLink" : l.pr ? "GitPullRequest" : "File"} size={12} color={c.foregroundMuted} />
        <RichText plain selectable={!l.url} numberOfLines={1} markdown={c} style={{ color: c.foreground, fontSize: 12, lineHeight: 16, fontWeight: "500", maxWidth: 260 }}>{l.label}</RichText>
      </Pressable></PrHover>)}
    </View>}
  </>;
}

/** The decision-card's send bar: one message for every pick, or an explicit partial send that names what it skips. */
function SendBar({ b, picks, noted = 0, busy, error, onSend, c, compact }: { b: Brief; picks: Record<string, string>; noted?: number; busy: string | null; error: string | null; onSend: () => void; c: Colors; compact: boolean }) {
  const tr = useText();
  const bar = sendBar(b, picks);
  return <View style={{ gap: 6 }}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
      <Btn shortcut label={bar.label} loading={busy === "answers"} icon="Send" primary={bar.ready && !bar.partial} disabled={!bar.ready || !!busy} onPress={onSend} c={c} compact={compact} />
      {!bar.ready && <Text style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{tr("home.sendBar.pickYourAnswersThenSendThemInOne")}</Text>}
      {bar.ready && noted > 0 && <Text style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{tr("home.sendBar.noted", { count: noted })}</Text>}
    </View>
    {bar.skipped && <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{bar.skipped}</Text>}
    {!!error && <Text accessibilityRole="alert" style={{ color: c.statusDanger, fontSize: 13, lineHeight: 18 }}>{tr("home.sendBar.failed", { error })}</Text>}
  </View>;
}

/**
 * What the card can't say itself (where to act, or why Follow-up couldn't): the desktop footer, or on phones the line
 * right after the header row, always shown. A card without a line has neither (`a-source-line-says-something`).
 */
function SourceLine({ b, c }: { b: { sourceLine: string }; c: Colors }) {
  return <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
    <View style={{ paddingTop: 2 }}><Icon name="Info" size={12} color={c.foregroundMuted} /></View>
    <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{b.sourceLine}</Text>
  </View>;
}

/** "Show full question" / "Show original": a past card opens back up, read-only. */
const CONTEXT_LINES = 4;
/**
 * Whether 13px text likely runs past `lines` lines at its measured width, so it gets Show more. It errs toward showing
 * the toggle (a wide 7px a character): a toggle that reveals nothing costs less than text nobody can read.
 */
const clamps = (t: string | null | undefined, lines: number, width: number) => !!t && t.length > lines * Math.max(30, (width || 300) / 7);

function Reveal({ label, openLabel, open, onPress, c, compact }: { label: string; openLabel?: string; open: boolean; onPress: () => void; c: Colors; compact: boolean }) {
  const text = open ? openLabel ?? label.replace(/^Show/, "Hide") : label;
  return <Pressable accessibilityRole="button" aria-expanded={open} accessibilityLabel={text} onPress={onPress} hitSlop={6}
    style={({ focused }: { pressed: boolean; focused?: boolean }) => ({ ...ring(focused, c), flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start", minHeight: compact ? 44 : 24 })}>
    <View style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}><Icon name="ChevronRight" size={14} color={c.foregroundMuted} /></View>
    <Text style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 18, fontWeight: "500" }}>{text}</Text>
  </Pressable>;
}

/**
 * A card that's no longer open keeps its question (1.4.0). Answered: the ask, each decision with what was picked, and
 * "Show full question" opens the original read-only. Superseded or signed off: the one muted line, plus "Show original".
 */
function Past({ b, agentId, c, now, compact, height, bare = false, pending = false, onResend, resending = false, questions = [], workspace }: { workspace?: ListWorkspace; b: Brief; agentId?: string; c: Colors; now: number; compact: boolean; height: number; /** A line of a card that is still open (client/needs-you.tsx SettledLine). */ bare?: boolean; pending?: boolean; onResend?: () => void; resending?: boolean; questions?: readonly ListQuestion[] }) {
  const tr = useText();
  const [expanded, setExpanded] = useState(false);
  const answered = b.state === "answered";
  // Its questions' answers as every surface reads them (briefAnswerStatus): copied or in the message box is "not sent
  // yet", never Answered with a check, until the agent's turn shows it arrived.
  const status = answered ? briefAnswerStatus(b.questionIds, questions) : null;
  const unsent = !!status && !status.delivered && b.outcome !== "Done";
  const ask = pastAsk(b.ask);
  const asked = askedDecisions(b);
  const picked = answered && asked.some(d => d.chosen);
  // The answer is recorded the moment Send is pressed; getting it to the agent can take Paseo a minute or more (a dormant
  // agent resumes first). Until it lands the card reads as in progress, and if every retry failed it says so with Send again.
  // The message queue's state, worded as on every card (shared/queue.ts deliveryStatus).
  const delivery = b.delivery ? deliveryStatus({ state: b.delivery.state, reason: b.delivery.error, nextAt: b.delivery.nextAt }) : null;
  const sending = pending || !!delivery?.pending || unsent;
  const failed = b.delivery?.state === "failed";
  const cancelled = b.delivery?.state === "cancelled";
  // Pending reads as in progress (a dashed circle), and becomes the solid check when the send lands.
  const icon = b.state === "superseded" ? "History" : failed ? "CircleAlert" : sending ? "CircleDashed" : "CircleCheck";
  const spoken = pending ? tr("home.past.doneSendingUndoAvailable", { ask: ask }) : unsent ? `${status!.label}: ${ask}` : failed ? tr("home.past.answerNotDelivered", { ask: ask }) : sending ? tr("home.past.answeredSendingToTheAgent", { ask: ask }) : undefined;
  const color = failed ? c.statusWarning : pastTone(b.state, sending) === "success" ? c.statusSuccess : c.foregroundMuted;
  // A Done card already says "Done" as its outcome; its time stands alone rather than repeating it.
  const right = delivery && !pending ? delivery.label : unsent ? status!.label : answered && b.outcomeAt ? (b.outcome === "Done" ? clock(b.outcomeAt) : tr("home.past.answered", { time: clock(b.outcomeAt) })) : age(b.outcomeAt ?? b.at, now);
  // Failed (the rare loud case) says so with Retry; a timer's wait (Queued, Retrying) offers Try now; Cancelled says why.
  const undelivered = (indent: number) => delivery && !pending && (failed || cancelled || delivery.action === "try-now") && <View style={{ paddingLeft: indent, gap: 8, alignItems: "flex-start" }}>
    <Text accessibilityRole={failed ? "alert" : undefined} style={{ color: failed ? c.statusWarning : c.foregroundMuted, fontSize: 13, lineHeight: 18 }}>{failed ? tr("home.past.yourAnswerIsKept", { detail: delivery.detail }) : delivery.detail}</Text>
    {onResend && delivery.action && <Btn label={delivery.action === "retry" ? tr("home.past.retry") : tr("home.past.tryNow")} loading={resending} icon="RotateCcw" primary={delivery.action === "retry"} onPress={onResend} disabled={resending} c={c} compact={compact} hint={delivery.action === "retry" ? tr("home.past.sendsTheSameAnswerAgain") : tr("home.past.triesSendingItNow")} />}
  </View>;
  // The pictures the answer was sent with: the card's own, else its questions'.
  const sentImages = b.answerImages ?? questions.filter(q => b.questionIds.includes(q.id)).flatMap(q => q.answer?.images ?? []);
  const pictures = (indent: number) => <AnswerImages images={sentImages} of={{ agentId, workspaceId: b.workspaceId }} colors={c} style={{ paddingLeft: indent }} />;
  const body = expanded && <View style={{ gap: 10, paddingTop: 4 }}>
    <BriefBody b={b} c={c} compact={compact} tight={false} embedded height={height} mode="readonly" picks={{}} onPick={() => undefined} busy={null} workspace={workspace} />
  </View>;
  if (bare) return <SettledLine line={collapsedLine(b)} done={answered} icon={b.state === "signed" ? undefined : icon} color={b.state === "signed" ? undefined : color} right={right} theme={{ colors: c } as Theme} compact={compact} open={expanded}
    end={hasOriginal(b) ? <Pressable {...hoverTitle(tr("home.past.showOriginal"))} accessibilityRole="button" aria-expanded={expanded} accessibilityLabel={tr("home.past.showOriginal")} onPress={() => setExpanded(v => !v)} hitSlop={compact ? 12 : 6}
      style={({ focused }: { pressed: boolean; focused?: boolean }) => ({ ...ring(focused, c), padding: 2 })}><Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={14} color={c.foregroundMuted} /></Pressable> : null}>
    {undelivered(23)}
    {expanded && <View style={{ paddingLeft: 23 }}>{pictures(0)}{body}</View>}
  </SettledLine>;
  if (!picked) return <View accessibilityLiveRegion="polite" accessibilityLabel={spoken} style={{ marginVertical: 10, gap: 6, paddingVertical: 8, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: c.border }}>
    <View style={{ flexDirection: "row", gap: 10, alignItems: answered ? "flex-start" : "center", minHeight: 24 }}>
      <View style={{ paddingTop: answered ? 2 : 0 }}><Icon name={icon} size={15} color={color} /></View>
      {answered && b.outcome !== "Done"
        ? <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <RichText linkColor={c.foreground} numberOfLines={expanded ? undefined : 1} style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{shortPrLinks(ask)}</RichText>
            <Text style={{ color: c.foreground, fontSize: 14, lineHeight: 20, fontWeight: "600" }}>{outcomeLabel(b.outcome)}</Text>
          </View>
        : <RichText linkColor={c.foreground} numberOfLines={expanded ? undefined : 1} style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 13, lineHeight: 18 }}>{shortPrLinks(collapsedLine(b))}</RichText>}
      <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] }}>{right}</Text>
    </View>
    {pictures(25)}
    {undelivered(25)}
    {hasOriginal(b) && <View style={{ paddingLeft: 25 }}><Reveal label={answered ? (b.kind === "action" ? tr("home.past.showFullAsk") : tr("home.past.showFullQuestion")) : tr("home.past.showOriginal")} open={expanded} onPress={() => setExpanded(v => !v)} c={c} compact={compact} /></View>}
    {body}
  </View>;
  // Answered with picks: the ask, then each decision's question and the picked option, so the answer is never
  // separated from what it answered.
  return <View accessibilityRole="summary" accessibilityLabel={spoken ?? tr("home.past.answered2", { ask: ask })} style={{ marginVertical: 10, gap: 8, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: c.border }}>
    <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-start" }}>
      <View style={{ paddingTop: 2 }}><Icon name={icon} size={15} color={color} /></View>
      <RichText style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 14, lineHeight: 20, fontWeight: "600" }}>{shortPrLinks(ask)}</RichText>
      <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 20, fontVariant: ["tabular-nums"] }}>{right}</Text>
    </View>
    {!expanded && <View style={{ gap: 6, paddingLeft: 23 }}>
      {pastRows(b).map(r => <View key={r.id} style={{ gap: 1 }}>
        {!!r.question && <RichText linkColor={c.foreground} numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{r.question}</RichText>}
        <RichText style={{ color: r.answer ? c.foreground : c.foregroundMuted, fontSize: 13, lineHeight: 19, fontWeight: r.answer ? "600" : "400" }}>{r.answer ?? tr("home.past.skipped")}</RichText>
      </View>)}
    </View>}
    {pictures(23)}
    {undelivered(23)}
    <View style={{ paddingLeft: 23 }}><Reveal label={tr("home.past.showFullQuestion")} open={expanded} onPress={() => setExpanded(v => !v)} c={c} compact={compact} /></View>
    {expanded && <View style={{ paddingLeft: 23 }}>{body}</View>}
  </View>;
}

/**
 * `embedded`: inside a pane with its own reply box (Home's detail pane, Catch up, the Overseer's pane): "Reply below.",
 * no outer margin. It never takes the card's moves: one ask has the same buttons on every surface (invariant 249).
 * 2026-12-03: Home's pane and Catch up passed `embedded`, left from before Home drew the workspace view, and dropped every
 * move: an Action card there had no Done while the tab's and the chat's had one.
 */
/** `snoozed`: the row is in Later, so the card wears the row's muted tone and says "Later" instead of "Needs you". */
/** `bare`: a section of the Needs you block (client/needs-you.tsx), whose frame says "Needs you": no border, margin or second label. */
type BriefCardProps = PluginTimelineItemProps<Brief> & { deps: BriefDeps; embedded?: boolean; snoozed?: boolean; bare?: boolean; /** "host": what draws the card has its Remove (the Still needed? row's Drop). */ dismissAt?: "host"; /** After its x is pressed (Catch up moves on). */ onDismissed?: () => void;
  /** The chat's card: whether the agent's own ask under a blocker (`also`) still stands; default while the row is open. */ alsoStands?: boolean;
  /** The chat's card: this ask is being answered here (Done's Undo window, a send on its way), or no longer. */ onSettling?: (on: boolean) => void };
/** A brief names its PRs ("#240 is merged"): each "#N" its workspace tracks opens that PR (a-row-that-names-a-pr-opens-it-in-one-click). */
export function BriefCard(props: BriefCardProps) {
  const workspace = props.item.data.workspaceId ? props.deps.workspace(props.item.data.workspaceId) : undefined;
  const { links, questionIds } = props.item.data;
  // an-ask-shows-its-links: what the ask, or a question it is about, links can be named too.
  const prs = useMemo(() => askPrs(workspace ? linkablePrs(workspace) : [], [...(links ?? []), ...(workspace?.questions ?? []).filter(q => questionIds?.includes(q.id)).flatMap(q => q.links ?? [])]), [workspace, links, questionIds]);
  const also = props.item.data.also;
  if (reportsStoppedPrompt(props.item.data)) return null;
  // one-needs-you-item-per-ask: the agent's own ask under a blocker (a permission, a pause, a failed turn) is its own
  // card below the blocker's, never a paragraph inside it.
  return <LinkWorkspaceProvider workspaceId={props.item.data.workspaceId}><PrLinksProvider prs={prs}><BriefCardBody {...props} />
    {!!also && (props.alsoStands ?? props.item.data.state === "open") && <AgentAskCard ask={also.ask} context={also.context} theme={props.theme} compact={!!props.layout?.compact} bare={!!props.bare} />}
  </PrLinksProvider></LinkWorkspaceProvider>;
}

const NO_PRS = { prs: [] };

/** The agent's own ask that a blocker card headlines over: a card of its own, its words only. */
function AgentAskCard({ ask, context, theme, compact, bare }: { ask: string; context: string | null; theme: Theme; compact: boolean; bare: boolean }) {
  const tr = useText();
  const c = theme.colors;
  return <View testID="follow-up-agent-ask" accessibilityRole="summary" style={[{ marginTop: bare ? 12 : 8, gap: 3, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10, borderWidth: 1, borderColor: c.border }]}>
    <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16, fontWeight: "600" }}>{tr("home.briefCardBody.fromTheAgent")}</Text>
    <RichText style={{ color: c.foreground, fontSize: compact ? 15 : 14, lineHeight: 20 }}>{ask}</RichText>
    {!!context && <RichText linkColor={c.foreground} numberOfLines={3} style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 19 }}>{context}</RichText>}
  </View>;
}

function BriefCardBody({ item, theme, layout, agentId, deps, embedded = false, snoozed = false, bare = false, dismissAt, onDismissed, onSettling }: BriefCardProps) {
  const tr = useText();
  const c = theme.colors; const row = useMemo(() => wholeBrief(item.data), [item.data]); const compact = layout.compact;
  // The row is a snapshot; the live brief decides (shownBrief). Only a row that still looks open asks, one query per
  // agent for every card in its chat. A card is actionable only when the server says this exact brief is open.
  const readBrief = useRpc(inboxBriefRpc);
  const cache = useQueryClient();
  useCommandNow(deps, agentId);
  const live = useQuery({ queryKey: liveBriefKey(agentId), queryFn: () => readBrief({ agentId }), enabled: row.state === "open" && !!agentId, refetchInterval: LIVE_BRIEF_POLL_MS, staleTime: 5_000 });
  // an-answered-question-leaves-the-card: subscribed, so a question answered on another surface, by an agent or before
  // this page loaded (the list lands after the first frame) leaves the card without anything else redrawing it.
  useSyncExternalStore(deps.live?.subscribe ?? noLive, deps.live?.version ?? noVersion, deps.live?.version ?? noVersion);
  const workspace = row.workspaceId ? deps.workspace(row.workspaceId) : undefined;
  const merges = useMergeButtons(workspace);
  const asks = useReviewerButtons(workspace);
  const checked = shownBrief(row, live.data, workspace?.questions ?? [], workspace?.settledQuestions ?? []);
  // The check itself failed (or there's no agent to ask): don't leave a dead card. The server still validates every
  // action against the stored brief, and a moot refusal reconciles, so acting on the row is safe.
  const unverifiable = live.isError || !agentId;
  const verified = row.state !== "open" ? { brief: row, actionable: false } : unverifiable && checked.brief.state === "open" ? { ...checked, actionable: true } : checked;
  // A running agent's newer turn outlived a finish that asked nothing: it reads as the turn before, not "Finished".
  const shown = agentId && briefOutlived(verified.brief, deps.row?.(agentId)) ? { brief: { ...verified.brief, state: "superseded" as const }, actionable: false } : verified;
  const b = shown.brief;
  const runs = useLeadsWithRun(b.workspaceId ?? workspace?.id, b.state === "open" ? b.command : null);
  // One predicate decides whether the brief's own words draw (briefCardShown, inside briefCardAsk): beside what Needs you
  // holds, a brief without an ask points at it instead (a-brief-without-an-ask-never-sits-beside-needs-you).
  // an-answered-question-leaves-the-card: a decision whose question is answered (a partial Send, another surface, the
  // chat) leaves this open card at once; the count, the Send bar and a lone question left read only what still asks.
  const open = stillAsked(b);
  // One question left draws exactly as a card asked with that one question from the start: titled by the question
  // (foldedAsk, the rule the server names a one-question brief by), not by the ask that covered several.
  const titled = open !== b && workspace ? { ...b, ask: foldedAsk(b.ask, b.questionIds, workspace.questions) } : b;
  const askText = briefCardAsk(titled, agentId ? deps.row?.(agentId) : null, workspace ? needsYou(workspace, Date.now()) : []);
  // A refusal that means "already answered or replaced" isn't a failure: re-read, and the card shows what happened.
  const reconcile = (e?: unknown) => { if (e !== undefined) notice(mootNote(e), toast); setError(null); void cache.invalidateQueries({ queryKey: liveBriefKey(agentId) }); if (row.workspaceId) void cache.invalidateQueries({ queryKey: workspaceKey(row.workspaceId) }); };
  const now = useNow(60_000);
  useSyncExternalStore(onNoReviewRepos, noReviewReposVersion, noReviewReposVersion);
  const { height } = useWindowDimensions();
  const act = useRpc(briefActionRpc);
  const answerRpc = useRpc(answerQuestionRpc);
  const readServer = useAnswerRead();
  // a-failed-send-reconciles-with-the-server: every question answer here is checked against the server's copy when its
  // send throws, so a lost reply over a recorded answer is a success, never "not sent" (sendAnswerChecked).
  const answerQuestion = (input: Parameters<typeof answerRpc>[0]) => sendAnswerChecked(() => answerRpc(input), readServer,
    { workspaceId: input.workspaceId, questionId: input.questionId, choice: input.choice, words: input.words ?? undefined },
    recorded => ({ question: recorded }) as unknown as Awaited<ReturnType<typeof answerRpc>>);
  // Invariant 280: the card's Reply field (null: closed). Sending it settles the card as "You replied". Its words live in
  // the draft store under what the card asks (a-re-sent-ask-keeps-its-draft), so a remount or the same ask re-sent on a
  // newer brief keeps them; Send and Cancel clear it.
  const replyKey = cardReplyKey(row.workspaceId ?? agentId, b);
  // Pasted images on the answer, the note or the Reply (every-agent-field-takes-images): they ride the answer to the
  // brief's agent, kept under the same key as the words they go with, so a re-sent ask keeps both.
  const img = useImageAttachments({ target: { kind: "agent", agentId }, draft: b.decisions.length === 1 ? draftKeyOf(b, { workspaceId: row.workspaceId, agentId }, b.decisions[0].id) : !b.decisions.length ? replyKey : `brief:${row.workspaceId ?? agentId}:${b.id}` });
  // An image answers one Something else at most (an-image-alone-is-enough): the one whose field it is drawn in (`picturedIn`).
  // On a card with several decisions the others still need their own words.
  const [pictureOf, setPictureOf] = useKept<string | null>(`brief:${b.id}:picture`, null);
  const onPicture = useCallback((decisionId: string) => { if (!img.images.length && !img.reading) setPictureOf(decisionId); }, [img.images.length, img.reading, setPictureOf]);
  const withImages = () => { const images = img.uploads(); return images ? { images } : {}; };
  // an-answered-question-leaves-the-card: a card reduced to its last question draws the question block, which keeps its
  // images under that question's draft. What was pasted on the whole card goes with it (once, when that draft has none),
  // and the block mounts again to read it, so a pasted image is never dropped from the answer.
  const lastQ = open !== b && open.decisions.length === 1 && b.questionIds.includes(open.decisions[0].id) && workspace ? questionDraftKey(workspace.id, open.decisions[0].id) : null;
  const [carried, setCarried] = useState(0);
  useEffect(() => {
    if (!lastQ || !img.images.length || keptImages(lastQ)?.length) return;
    setDraftImages(lastQ, img.uploads() ?? []); img.clear(); setCarried(n => n + 1);
  }, [lastQ, img.images.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const browserRead = useRpc(browserStatusRpc);
  const [sending, setBusy] = useState<string | null>(null);
  // Until the server confirms this brief is the open one, every control waits ("checking" matches no button's key).
  const busy = sending ?? (shown.actionable ? null : "checking");
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  // What the card draws for its own sends belongs to the brief it was sent on: a pane keeps this card mounted while the
  // agent's next brief arrives (keepAgentBrief), and an answer to the old one never stands for the new one.
  // Done collapses the card the moment it's pressed; the server's answered brief replaces this when the send lands.
  const [markedFor, setMarkedFor] = useState<{ id: string; at: string } | null>(null);
  const marked = markedFor?.id === row.id ? markedFor.at : null;
  const setMarked = (at: string | null) => setMarkedFor(at === null ? null : { id: row.id, at });
  // The send landed: green at once, before the server's answered brief replaces the card.
  const [sent, setSent] = useState(false);
  // A brief-only decision answered from this card: drawn answered at once, until the server's answered brief replaces it.
  const [answeringFor, setAnsweringFor] = useState<Brief | null>(null);
  const answering = answeringFor?.id === row.id ? answeringFor : null;
  const setAnswering = setAnsweringFor;
  const settling = !!marked || !!answering;
  useEffect(() => { onSettling?.(settling); }, [settling]); // eslint-disable-line react-hooks/exhaustive-deps
  // A newer brief handed to this mounted card: its live check re-reads at once, rather than calling the newer brief
  // superseded until the next poll.
  const shownId = useRef(row.id);
  useEffect(() => { if (shownId.current === row.id) return; shownId.current = row.id; void cache.invalidateQueries({ queryKey: liveBriefKey(agentId) }); }, [row.id, agentId]);
  const dismiss = useDismiss();
  const where = { workspaceId: row.workspaceId, agentId };
  // The brief a draft is written on, by its own (the daemon's) time: settling compares it, never the device's clock.
  const briefAt = Date.parse(b.at);
  const on = Number.isFinite(briefAt) ? { on: briefAt } : {};
  const [replyDraft, setReplyDraft] = useDraft(replyKey);
  const reply = replyDraft?.noteOpen ? replyDraft.words : null;
  const setReply = (next: string | null) => next === null ? clearDraft(replyKey) : setReplyDraft({ words: next, noteOpen: true, ...on });
  useDrafts(b.decisions.map(d => draftKeyOf(b, where, d.id)));
  const { picks, words, notes, notesOpen } = cardDrafts(b, where);
  const pictured = picturedIn(open.decisions, picks, notesOpen, pictureOf);
  // a-re-sent-ask-keeps-its-draft: a draft goes only when what it answers is over (draftsToDrop). A question's when that
  // question was answered, withdrawn or removed, whatever this brief's state: a brief that is only no longer the open
  // one (the agent re-stated the ask, kept going) shares the question with the newer card, the view and Home, and
  // clearing it here wiped what the developer was typing there (2026-12-19). A question in the list reads isOpen; one
  // that left it reads askEnded (link form: ended; in neither list on a lite entry: not here yet, so its draft stays).
  const drop = draftsToDrop(b, id => {
    if (!workspace) return false;
    const q = workspace.questions.find(x => x.id === id);
    return q ? !isOpen(q) : askEnded(workspace, id);
  });
  const settled = drop.decisions.map(d => d.id);
  // A card settled on its own (a brief-only decision, the Reply) takes only drafts written on it or an older brief (`on`,
  // the daemon's clock on both sides): the same ask re-sent since, on a newer card, keeps what is typed there.
  useEffect(() => {
    const upTo = Number.isFinite(briefAt) ? { upTo: briefAt } : {};
    for (const d of drop.decisions) clearDraft(draftKeyOf(b, where, d.id), b.questionIds.includes(d.id) ? {} : upTo);
    if (drop.reply) clearDraft(replyKey, upTo);
  }, [settled.join(","), drop.reply, b.id, row.workspaceId, agentId]);
  const keyOf = (decisionId: string) => draftKeyOf(b, where, decisionId);
  // A brief-only decision's draft carries the brief it was written on (`on`); a question's is shared with every surface.
  const setCardDraft = (decisionId: string, patch: Parameters<typeof setDraft>[1]) => setDraft(keyOf(decisionId), b.questionIds.includes(decisionId) ? patch : { ...patch, ...on });
  // Picking the picked letter again clears it, so a decision can be skipped on a multi-decision card.
  const pick = (decisionId: string, letter: string) => setCardDraft(decisionId, { choice: getDraft(keyOf(decisionId))?.choice === letter ? null : letter });
  const [sheet, setSheet] = useKept<{ key: string; intent: "merge" | "reviewers" } | null>(`brief:${b.id}:sheet`, null);
  // The PR sheet draws review and deploy detail the list form leaves out: one read of the full workspace while it's open.
  const detail = useWorkspace(undefined, row.workspaceId ?? "", { enabled: !!sheet });
  useDetailGate(detail.failure, !!sheet, () => setSheet(null));
  const browser = useQuery({ queryKey: browserKey, queryFn: () => browserRead({}), enabled: !!sheet, staleTime: 0, refetchOnMount: "always" });
  // Rerun failed checks (invariant 476): a card about a tracked PR whose checks fail offers it beside its moves, read
  // from the PR's live state, so it leaves the card the moment the checks pass (nothing is stored on the brief).
  // Only for the PR the card names; a card naming none only when it states no ask (`a-checks-action-names-its-own-pr`).
  const rerunPr = cardChecksPr(b, workspace?.prs);
  const rerun = useRerun(row.workspaceId ?? null, rerunPr);
  // Send again on an undelivered answer: the same answerId, so the server resends that answer and never a second one.
  const resend = () => {
    // Only a send in flight blocks it: a resolved card is never "actionable", but its undelivered answer can go again.
    if (sending || !b.answerId) return; setBusy("resend");
    void runAction({ label: tr("home.briefCardBody.answer"), toast, run: () => act({ agentId, briefId: b.id, answerId: b.answerId! }), success: () => null, reconcile, failure: tr("home.briefCardBody.yourAnswerWasnTSentAgain") }).finally(() => setBusy(null));
  };
  // An add-reviewers card for a PR the agent merges itself isn't an ask: gone the moment the repository flips to No
  // review, back on Undo (invariant a-no-review-repo-never-asks-for-review-or-merge).
  if (b.state === "open" && !liveBrief(b)) return null;
  // F7: "Nothing needed" is one muted line, no buttons, in every state (quietDone, a-done-card-is-never-answered):
  // a done brief asked nothing, so it never becomes a closed card. Paseo's own running and idle state says the rest.
  if (quietDone(b)) return <View accessibilityRole="summary" accessibilityLabel={nothingNeededLine(b.ask)}
    style={{ marginVertical: 6, flexDirection: "row", alignItems: "center", gap: 8, minHeight: 28, paddingHorizontal: 4 }}>
    <Icon name="Check" size={13} color={c.foregroundMuted} />
    <RichText linkColor={c.foreground} numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 13, lineHeight: 18 }}>{nothingNeededLine(b.ask)}</RichText>
    <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] }}>{age(b.at, now)}</Text>
  </View>;
  if (shown.brief.state !== "open") return <Past bare={bare} b={shown.brief} agentId={agentId} c={c} now={now} compact={compact} height={height} onResend={b.answerId ? resend : undefined} resending={sending === "resend"} questions={workspace?.questions} workspace={workspace} />;
  // Muted until the send lands: the server's answered brief then replaces this, green.
  if (marked) return <Past bare={bare} b={{ ...b, state: "answered", outcome: DONE_OUTCOME, outcomeAt: marked }} pending={!sent} c={c} now={now} compact={compact} height={height} />;
  if (answering) return <Past bare={bare} b={answering} c={c} now={now} compact={compact} height={height} questions={workspace?.questions} />;

  const attention = c.statusWarning;
  // Amber means that he has to do something: not while its command runs (a-running-command-needs-nobody).
  const held = b.flagged && ACTS.includes(b.kind), flaggedAct = held && !runsNow(b);
  // In Later the card goes quiet like its Home row: no attention colour, and its label says Later.
  const acts = flaggedAct && !snoozed;
  const tone = !snoozed && (acts || b.kind === "done" || b.kind === "review" || b.kind === "error") ? kindTone(b.kind, c) : c.foregroundMuted;
  const ageText = age(b.at, now);
  // dismissing-anything-in-needs-you-sends-the-agent-nothing: an ask still in Needs you (or in Later) has the small x
  // beside its age. It signs the row off as dismissed: the agent is sent nothing, and a restated ask isn't flagged again.
  const x = held && shown.actionable && agentId && dismissAt !== "host" ? <View style={{ marginVertical: compact ? -8 : -5, marginRight: compact ? -8 : -6 }}>
    <DismissX theme={theme} compact={compact} label={tr("home.briefCardBody.removeTheAgentSAsk")} disabled={!!sending} onPress={() => dismiss({ agentId }, { onDismissed })} />
  </View> : null;
  const border = acts ? withAlpha(attention, isLight(c) ? 0.5 : 0.45) : c.border;
  // Every send from the card (a pick, Something else, Send answers, the keyboard's Send) goes through runAction: the
  // card keeps the picks and words and says what failed, and the toast offers Retry. Success is the card itself.
  // One answerId per Send: the toast's Retry runs the same closure, so it repeats this answer instead of sending a second.
  const run = async (key: string, work: (answerId: string) => Promise<unknown>, failure = tr("home.briefCardBody.yourAnswerWasnTSent")) => {
    if (busy) return; setBusy(key); setError(null);
    const answerId = newAnswerId();
    await runAction({ label: tr("home.briefCardBody.brief"), toast, run: () => work(answerId), success: () => null, onError: e => setError(errorText(e)), reconcile, failure });
    setBusy(null);
  };
  // Done: "Done: <ask>" can't be unsent, so it goes out when the toast's Undo window ends (runUndoable). A failure
  // reopens the card with the reason; the toast keeps Retry, and Open brings the agent's chat back.
  // one-done-button: the brief points at a task's action card, so its Done answers that card (A), the one answer path
  // (a-question-is-answered-once); "Done: <ask>" goes out only for an action brief with no card behind it.
  const doneQ = b.decisions.length === 1 && workspace ? workspace.questions.find(q => q.id === b.decisions[0].id && b.questionIds.includes(q.id) && isOpen(q) && isDoneOnly(q)) ?? null : null;
  const markDone = () => {
    if (busy || marked) return;
    setError(null); setSent(false); setMarked(new Date().toISOString());
    const doneId = newAnswerId();
    // answering-is-optimistic: the action card it answers reads as answered everywhere from the click; Undo (nothing
    // sent) or a failure brings it back.
    const card = doneQ && workspace ? { wid: workspace.id, qid: doneQ.id, asked: doneQ.question, askedText: doneQ.text ?? "" } : null;
    if (card) { setPendingAnswer(card.wid, card.qid, { choice: TASK_DONE.letter }); markSentHere(card.wid, card.qid); }
    // an-ask-action-shows-at-the-click: a Done with no card behind it leaves Needs you on the click too (the inbox row
    // reads answered on every surface), not when the Undo window ends and the next read lands; Undo or a failure brings it back.
    const release = card ? null : deps.holdAnswered?.(agentId) ?? null;
    const undone = () => { setMarked(null); if (card) clearPendingAnswer(card.wid, card.qid); release?.(); };
    const id = runUndoable(tr("home.briefCardBody.tellingTheAgentItSDone"), { label: tr("home.briefCardBody.done"), toast, run: async (): Promise<unknown> => card ? answerQuestion({ workspaceId: card.wid, questionId: card.qid, choice: TASK_DONE.letter, action: "send", asked: card.asked, askedText: card.askedText })
      : act({ agentId, briefId: b.id, move: "done", answerId: doneId }), success: tr("home.briefCardBody.markedDoneTheAgentHasIt"),
      failure: tr("home.briefCardBody.doneNotSent"), open: () => deps.openAgent(agentId), onSuccess: () => { setSent(true); if (card) confirmPendingAnswer(card.wid, card.qid); }, onError: e => { undone(); setError(errorText(e)); }, reconcile: e => { undone(); reconcile(e); } }, undone, `done:${b.id}`, () => deps.endDone?.(agentId));
    // The pill's Undo is this toast's Undo: it closes the toast (so nothing is sent) and reopens the card.
    if (id !== null) deps.noteDone?.(agentId, () => { dismissToast(id); undone(); });
  };
  // A merge move reads what its click merges ("Merge 3 PRs"), then "Merging…".
  // An add-reviewers move that names whom it asks reads "Add reviewers", "Requesting…", then "Requested"
  // (a-click-on-add-reviewers-asks), and a move that is done stays done.
  const oneClick = (m: BriefMove) => !m.prKey ? null : m.kind === "merge" ? merges.view(m.prKey) : m.kind === "add_reviewers" ? asks.view(m.prKey) : null;
  const moveLabel = (m: BriefMove) => (m.kind === "merge" || m.kind === "add_reviewers" ? oneClick(m)?.label : null) ?? (busy === m.kind ? `${m.label}…` : m.label);
  const moveDone = (m: BriefMove) => { const one = oneClick(m); return !!one && ("done" in one ? one.done : one.submitted); };
  const moveIcon = (m: BriefMove) => moveDone(m) ? "Check" : MOVE_ICON[m.kind];
  const moveOff = (m: BriefMove) => !!busy || !!oneClick(m)?.running || moveDone(m);
  const mergeWhy = b.moves.map(m => oneClick(m)?.why).find(Boolean) ?? null;
  const press = (m: BriefMove, e?: unknown) => {
    // Merge is one click (a-click-on-merge-merges); the sheet's confirm only for a PR whose scope can't be known.
    // Add reviewers is one click too when there is someone to ask; the sheet's picker only when nobody is set.
    const one = oneClick(m);
    if (one) one.run();
    else if ((m.kind === "merge" || m.kind === "add_reviewers") && m.prKey) {
      const pr = workspace?.prs.find(p => p.key === m.prKey), intent = m.kind === "merge" ? "merge" : "reviewers";
      // Beside this card, the open PR is the panel's own: this row may be gone while it is read.
      if (workspace && pr) { if (!deps.live || !openWorkspacePr({ workspaceId: workspace.id, pr, intent, live: { ...deps.live, get: deps.workspace } })) setSheet({ key: pr.key, intent }); } else if (b.workspaceId) deps.openPanel(b.workspaceId);
    }
    else if (m.kind === "open_pr" && m.url) pressLink(m.url, () => openLinkQuietly(m.url!, { workspaceId: b.workspaceId }), e);
    else if (m.kind === "sign_off_next") { deps.signOff(agentId); deps.openNext(agentId); }
    else if (m.kind === "retry") void run("retry", answerId => act({ agentId, briefId: b.id, move: "retry", answerId }), tr("home.briefCardBody.retryDidnTStart"));
    else if (m.kind === "done") markDone();
    else if (m.kind === "copy_error" && b.mono) void copyText(b.mono).catch(() => undefined);
    else if (m.kind === "open_subagent" && m.agentId) deps.openAgent(m.agentId);
  };
  // A merge runs Follow-up's own merge flow, so it needs the tracked workspace; without one it isn't offered.
  const tracked = b.moves.filter(m => (m.kind !== "merge" && m.kind !== "add_reviewers") || !!b.workspaceId);
  // A decision brief that folded into an action card still gets the card's one Done, first.
  const offered: BriefMove[] = doneQ && !tracked.some(m => m.kind === "done") ? [{ kind: "done", label: tr("home.briefCardBody.done"), prKey: null, url: null, agentId: null }, ...tracked] : tracked;
  // Done settles the card without the words in an open Reply, so it is off the card until that Reply is sent or cancelled;
  // and while its command runs it would mean nothing (run-on-the-card).
  const moves = reply !== null || !!(doneQ ?? b).running || doneQ && isOther(picks[doneQ.id]) ? offered.filter(m => m.kind !== "done") : offered;

  if (b.slim) {
    // Permission: Paseo's own prompt below is the control (F9). Fallback: the paragraph is right above.
    // The label and age share the top line so the ask always gets the full width; at a narrow panel the move wraps under it.
    return <RevealScope accessibilityRole="summary" accessibilityLabel={`${acts ? tr("home.briefCardBody.needsYou") : ""}${askText}.${b.sourceLine ? ` ${b.sourceLine}` : ""}`}
      style={[{ marginVertical: embedded ? 0 : 10, gap: 4, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10, borderWidth: 1, borderColor: border }, bare && BARE]}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
        <Icon name={ICON[b.kind]} size={14} color={tone} />
        <Text numberOfLines={1} style={{ flexShrink: 1, color: acts ? attention : tone, fontSize: 12, lineHeight: 16, fontWeight: "600" }}>{acts && !bare ? tr("home.briefCardBody.needsYou2") : flaggedAct && !bare ? tr("home.briefCardBody.later") : word(b.kind)}</Text>
        <View style={{ flex: 1 }} />
        {/* In Later the age would read as a second clock beside "Later until"; the pane header keeps it. */}
        {!snoozed && <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] }}>{ageText}</Text>}
        {x}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 10, rowGap: 8 }}>
        <RichText numberOfLines={3} tooltip={askText}
          style={{ flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0, color: acts ? c.foreground : c.foregroundMuted, fontSize: 14, lineHeight: 20, fontWeight: acts ? "600" : "400" }}>{askText}</RichText>
        {moves.map(m => <Btn key={m.kind} label={moveLabel(m)} icon={moveIcon(m)} disabled={moveOff(m)} onPress={(e?: unknown) => press(m, e)} c={c} compact={compact} hint={moveHints(tr)[m.kind]} />)}
        {rerun && <Btn label={rerun.label} icon={rerun.icon} disabled={rerun.busy || rerun.done} onPress={rerun.run} c={c} compact={compact} hint={rerun.a11y} />}
      </View>
      {!!error && <Text accessibilityRole="alert" style={{ color: c.statusDanger, fontSize: 13, lineHeight: 18 }}>{error}</Text>}
      {!!mergeWhy && <Text accessibilityRole="alert" style={{ color: c.statusWarning, fontSize: 13, lineHeight: 18 }}>{mergeWhy}</Text>}
    </RevealScope>;
  }

  const tight = isTight(b, compact, height);
  const pad = compact ? 14 : 16;
  const multi = selectsFirst(open);
  // One open question behind a one-decision card: the question block answers it (one-question-block).
  const asked = !multi && open.decisions.length === 1 && workspace && !doneQ ? (() => { const q = decisionQuestion(b, open.decisions[0].id, workspace.questions); return q && isOpen(q) && !isDoneOnly(q) ? q : null; })() : null;
  // One answer path: a decision stored as an open question (the brief points at it) is answered as that question
  // (follow.answer-question), like the panel's, Home's and the pill's; the brief resolves once its questions settle
  // (briefQuestionsEvent). Only a decision with no tracked question goes through the brief's own action.
  type DecisionPick = { decisionId: string; choice: string; words?: string };
  const asQuestions = (list: DecisionPick[]) => !!workspace && list.length > 0 && list.every(x => b.questionIds.includes(x.decisionId) && workspace.questions.some(q => q.id === x.decisionId && !q.answer && !q.closed));
  /**
   * answering-is-optimistic: the card reads as answered the moment Send is pressed, and so does every other surface. A
   * decision backed by a question goes in flight like any question answer (pending-answers: the overlaid workspace
   * answers it, so this card's shownBrief resolves too); a brief-only decision is answered here (`answering`) and its
   * inbox row is held as answered (`holdAnswered`). A failure lets both go: the card is back with its picks, words and
   * images (cleared only once the server has them), the reason under it, and the toast's Retry.
   */
  const answer = async (list: DecisionPick[], answerId: string) => {
    // The field already says why (before Send); a key or a bar's Send can't get past it either.
    if (pictured !== null && (img.blocked || img.reading)) throw new Error(img.blocked ?? STILL_READING);
    // An image whose field was closed again is on screen nowhere, so it goes nowhere.
    const images = pictured !== null ? withImages() : {};
    if (!asQuestions(list)) {
      const chosen = new Map(list.map(x => [x.decisionId, x]));
      const decisions = b.decisions.map(d => chosen.has(d.id) ? { ...d, chosen: chosen.get(d.id)!.choice, words: chosen.get(d.id)!.words ?? null } : d);
      setAnswering({ ...b, state: "answered", decisions, outcome: answeredOutcome(decisions), outcomeAt: new Date().toISOString(), delivery: { state: "sending", error: null } });
      const release = deps.holdAnswered?.(agentId);
      try { const out = await act({ agentId, briefId: b.id, answerId, ...(list.length === 1 ? list[0] : { choices: list }), ...images }); img.clear(); return out; }
      catch (e) { setAnswering(null); release?.(); throw e; }
    }
    const wid = workspace!.id;
    // What this card showed of each question, sent with its answer: one changed since is refused, never answered unseen.
    const shown = new Map(workspace!.questions.map(q => [q.id, q]));
    for (const x of list) { setPendingAnswer(wid, x.decisionId, { choice: x.choice, words: x.words, ...(x.decisionId === pictured ? images : {}) }); markSentHere(wid, x.decisionId); }
    try {
      // The images ride one message only: the answer they are drawn in.
      for (const x of list) { await answerQuestion({ workspaceId: wid, questionId: x.decisionId, choice: x.choice, ...(x.words ? { words: x.words } : {}), ...(x.decisionId === pictured ? images : {}), action: "send", asked: shown.get(x.decisionId)?.question, askedText: shown.get(x.decisionId)?.text ?? "", starts: shown.get(x.decisionId)?.options.find(o => o.letter === x.choice)?.starts }); confirmPendingAnswer(wid, x.decisionId); }
    } catch (e) {
      // The questions are open again on every surface, each with what was picked and "Not sent · Retry"; this card
      // carries the reason too, with its picks and words (cleared only on success).
      for (const x of list) failPendingAnswer(wid, x.decisionId, errorText(e));
      throw e;
    }
    // Drawn in an answer that did not go (a note with no pick): they stay on the card with it.
    if (pictured === null || list.some(x => x.decisionId === pictured)) img.clear();
    void cache.invalidateQueries({ queryKey: liveBriefKey(agentId) }); void cache.invalidateQueries({ queryKey: workspaceKey(wid) });
  };
  // A tap sends the letter, with the note when one is typed; a sent answer clears the card (clearCard).
  const sendOne = (key: string) => { const [decisionId, choice] = key.split(":"); void run(key, async answerId => { const sentAt = Date.now(); await answer(cardPicks({ [decisionId]: choice }, {}, notesOpen[decisionId] ? notes : {}), answerId); clearCard(b, where, sentAt); }); };
  // A pick left on a decision that was answered elsewhere never goes out again (it would answer the whole brief).
  const sendablePicks = Object.fromEntries(Object.entries(ready(picks, words, img.images.length ? pictured : null)).filter(([id]) => open.decisions.some(d => d.id === id)));
  const openNotes = Object.fromEntries(Object.entries(notes).filter(([id]) => notesOpen[id]));
  const sentWords = Object.fromEntries(Object.entries(words).concat(Object.keys(sendablePicks).filter(id => id === pictured && isOther(sendablePicks[id])).map(id => [id, wordsToSend(words[id], img, "answer")])));
  const sendAll = () => void run("answers", async answerId => { const sentAt = Date.now(); await answer(cardPicks(sendablePicks, sentWords, openNotes), answerId); clearCard(b, where, sentAt); });
  // The keyboard's Send: every pick on a multi-decision card, or a single card's Something else once it has words.
  const otherId = !multi ? askedDecisions(open).find(d => isOther(picks[d.id]))?.id : undefined;
  // one-done-button: on an action card the keyboard sends Done, as the panel's card does.
  const doneMove = doneQ && !multi && !isOther(picks[doneQ.id]) && moves[0]?.kind === "done" ? moves[0] : null;
  const keySend = multi ? (sendBar(open, sendablePicks).ready ? () => sendAll() : null) : otherId && sendable(words[otherId], img) ? () => sendOther(otherId) : doneMove ? () => press(doneMove) : null;
  // Invariant 280: every card that asks something and has no stored question behind it takes a Reply (a card about a
  // question answers it with Something else, or Reply on an action card). Sending it settles the card.
  const replies = !b.questionIds.length && !asked && !doneQ && b.source !== "permission" && !["done", "error", "paused", "permission"].includes(b.kind);
  const canReply = reply !== null && sendable(reply, img);
  const sendReply = () => {
    if (!canReply) return;
    const words = wordsToSend(reply, img, "message");
    void run("reply", async answerId => {
      setAnswering({ ...b, state: "answered", outcome: tr("home.briefCardBody.youReplied"), outcomeAt: new Date().toISOString(), delivery: { state: "sending", error: null } });
      const release = deps.holdAnswered?.(agentId);
      const sentAt = Date.now();
      try { await act({ agentId, briefId: b.id, reply: words, answerId, ...withImages() }); img.clear(); clearDraft(replyKey, { before: sentAt }); }
      catch (e) { setAnswering(null); release?.(); throw e; }
    }, tr("home.briefCardBody.replyNotSent"));
  };
  const sendOther = (decisionId: string) => { if (!sendable(words[decisionId], img)) return; const text = wordsToSend(words[decisionId], img, "answer"); void run(`${decisionId}:${OTHER}`, async answerId => { const sentAt = Date.now(); await answer([{ decisionId, choice: OTHER, words: text }], answerId); clearCard(b, where, sentAt); }); };
  return <RevealScope accessibilityRole="summary" accessibilityLabel={`${acts ? tr("home.briefCardBody.needsYou2") : flaggedAct ? tr("home.briefCardBody.later") : word(b.kind)}: ${askText}`}
    style={[{ marginVertical: embedded ? 0 : 10, borderRadius: 12, borderWidth: 1, borderColor: border, backgroundColor: c.surface1, overflow: "hidden" }, bare && BARE]}>
    <SubmitScope message compact={compact} enabled={(!!keySend || canReply) && !busy} onSubmit={() => canReply ? sendReply() : keySend?.()} style={{ paddingHorizontal: pad, paddingTop: compact ? 12 : 14, paddingBottom: 14, gap: tight ? 10 : 12 }}>
      <View style={{ gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
          <Icon name={ICON[b.kind]} size={14} color={tone} />
          <Text style={{ color: acts ? attention : tone, fontSize: 12, lineHeight: 16, fontWeight: "600" }}>{acts && !bare ? tr("home.briefCardBody.needsYou2") : flaggedAct && !bare ? tr("home.briefCardBody.later") : word(b.kind)}</Text>
          {flaggedAct && !bare && <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{word(b.kind)}</Text>}
          {multi && <Text accessibilityLiveRegion="polite" style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] }}>{tr("home.briefCardBody.pickedCount", { picked: pickedCount(open, sendablePicks), total: askedDecisions(open).length })}</Text>}
          <View style={{ flex: 1 }} />
          {/* In Later the age would read as a second clock beside "Later until"; the pane header keeps it. */}
        {!snoozed && <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] }}>{ageText}</Text>}
          {/* The x is always the card's last control, in its top-right corner, on every Needs-you item. */}
          {x}
        </View>
        {/* Phones: the card's source line, when it has one, is the element right after the header row, always shown: every
            line says where to act, so hiding it would cost a tap for nothing, and a footer sits off screen on a tall card. */}
        {compact && !!b.sourceLine && <SourceLine b={{ sourceLine: b.sourceLine }} c={c} />}
        {/* The ask role on phones; desktop keeps 19/26. */}
        {/* Bare: a section of the Needs you block, so the same size as its question titles. */}
        <RichText accessibilityRole="header" style={compact || bare ? text(c, compact).ask : { color: c.foreground, fontSize: 19, lineHeight: 26, fontWeight: "600", letterSpacing: -0.2 }}>{askText}</RichText>
      </View>

      {/* one-question-block (invariant 206): a card about one open question draws the question block itself, the same
          component as the workspace view's Needs you, so the two look and behave the same and share one draft. */}
      {/* The header is the brief's ask, not the question's title: the body drops the question only when the header says it (invariant 1160). */}
      {asked ? <QuestionBody key={`carried-${carried}`} workspace={workspace!} question={asked} theme={theme} compact={compact} inline dismissAt="host" openAgent={deps.openAgent} titled={repeatsTitle(askText, asked.title)} />
        : <BriefBody b={open} c={c} compact={compact} tight={tight} embedded={embedded} height={height} mode={multi ? "select" : "send"} picks={picks}
        onPick={(decisionId, letter) => { if (!busy) pick(decisionId, letter); }} busy={busy} onSend={sendOne}
        words={words} onWords={(decisionId, t) => setCardDraft(decisionId, { words: t })} onSendOther={sendOther}
        notes={notes} notesOpen={notesOpen} onNote={(decisionId, t) => setCardDraft(decisionId, { words: t })} onNoteOpen={(decisionId, open) => setCardDraft(decisionId, open ? { noteOpen: true } : { noteOpen: false, words: "" })} doneIds={doneQ ? [doneQ.id] : []} onCloseReply={decisionId => { clearDraft(keyOf(decisionId)); img.clear(); }} img={img} pictured={pictured} onPicture={onPicture} workspace={workspace} openAgent={deps.openAgent} />}

      {multi && <SendBar b={open} picks={sendablePicks} noted={notedCount(sendablePicks, openNotes)} busy={busy} error={error} onSend={sendAll} c={c} compact={compact} />}

      {(moves.length > 0 || !!rerun) && <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, columnGap: 14 }}>
        {moves.map((m, i) => <Btn key={m.kind} shortcut={m === doneMove} label={moveLabel(m)} icon={moveIcon(m)} primary={i === 0 && !multi && !adviceOnly(b) && !(m.kind === "done" && runs)} disabled={moveOff(m)} onPress={(e?: unknown) => press(m, e)} c={c} compact={compact} hint={moveHints(tr)[m.kind]} />)}
        {rerun && <Btn label={rerun.label} icon={rerun.icon} disabled={rerun.busy || rerun.done} onPress={rerun.run} c={c} compact={compact} hint={rerun.a11y} />}
        {/* one-done-button: Reply sits beside Done, never above the context, away from it. */}
        {doneQ && !isOther(picks[doneQ.id]) && <NoteLink icon="Reply" label={tr("home.briefCardBody.reply")} a11y={tr("home.briefCardBody.replyToThisCard")} disabled={!!busy} onPress={() => setCardDraft(doneQ.id, { choice: OTHER, noteOpen: false })} c={c} compact={compact} />}
        {replies && reply === null && <NoteLink icon="Reply" label={tr("home.briefCardBody.reply")} a11y={tr("home.briefCardBody.replyToThisCard")} disabled={!!busy} onPress={() => setReply("")} c={c} compact={compact} />}
      </View>}
      {replies && reply === null && moves.length === 0 && <NoteLink icon="Reply" label={tr("home.briefCardBody.reply")} a11y={tr("home.briefCardBody.replyToThisCard")} disabled={!!busy} onPress={() => setReply("")} c={c} compact={compact} />}
      {/* Invariant 280: the card's own Reply. The words go to the agent tied to this card, and the card reads "You replied". */}
      {replies && reply !== null && <View {...PRIMARY_FORM} style={{ gap: 8 }}>
        <WithImages img={img} c={c} compact={compact} row><DictatedField theme={{ colors: c } as Theme} compact={compact} accessibilityLabel={tr("home.briefCardBody.yourReplyToThisCard")} placeholder={tr("home.briefCardBody.yourReply")} autoFocus multiline maxLength={4000}
          value={reply} editable={!busy} onChangeText={setReply}
          style={{ minHeight: compact ? 66 : 58, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: canReply ? c.border : withAlpha(c.accent, 0.7), color: c.foreground, backgroundColor: c.surface0, fontSize: 14, lineHeight: 20, textAlignVertical: "top" }} /></WithImages>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 14 }}>
          <Btn shortcut label={tr("home.briefCardBody.sendReply")} loading={busy === "reply"} icon="Send" primary disabled={!canReply || !!busy} onPress={sendReply} c={c} compact={compact} />
          <NoteLink icon="X" label={tr("home.briefCardBody.cancel")} a11y={tr("home.briefCardBody.closeTheReplyWithoutSending")} disabled={!!busy} onPress={() => { setReply(null); img.clear(); }} c={c} compact={compact} />
        </View>
      </View>}

      {!!error && !multi && <Text accessibilityRole="alert" style={{ color: c.statusDanger, fontSize: 13, lineHeight: 18 }}>{error}</Text>}

    </SubmitScope>
    {/* Desktop: the card's source line is its footer, always shown when the card has one. */}
    {!compact && !!b.sourceLine && <View style={{ borderTopWidth: 1, borderTopColor: c.border, paddingHorizontal: pad, paddingVertical: 8 }}><SourceLine b={{ sourceLine: b.sourceLine }} c={c} /></View>}
    {detail.workspace && sheet && <PrSheet workspace={detail.workspace} prKey={sheet.key} intent={sheet.intent} press={sheet} theme={theme} compact={compact} browserReady={browser.data?.ready ?? false} onClose={() => setSheet(null)} />}
  </RevealScope>;
}

// Persisted outcome marker; compared with server records independently of display language.
const DONE_OUTCOME = "Done";
const DISMISSED = "Dismissed";

const BARE = { marginVertical: 0, borderWidth: 0, borderRadius: 0, backgroundColor: "transparent" } as const;
const moveHints = (tr: Tr = english): Partial<Record<BriefMove["kind"], string>> => ({ done: tr("home.moveHints.tellsTheAgentYouDidThisUndoFor") });
const MOVE_ICON: Record<BriefMove["kind"], string> = { merge: "GitMerge", open_pr: "ExternalLink", sign_off_next: "ArrowRight", retry: "RotateCcw", copy_error: "Copy", open_subagent: "SquareArrowOutUpRight", add_reviewers: "UserPlus", done: "Check" };

/** When the ask's command last started or ended, from the inbox's pushed rows (`run-on-the-card`). */
const commandNow = (deps: BriefDeps, agentId: string) => deps.row?.(agentId)?.brief?.commandAt ?? "";
function useCommandNow(deps: BriefDeps, agentId: string) {
  const cache = useQueryClient(), read = () => commandNow(deps, agentId), now = useSyncExternalStore(deps.rows?.subscribe ?? noLive, read, read), was = useRef(now);
  useEffect(() => { if (was.current === now) return; was.current = now; void cache.invalidateQueries({ queryKey: liveBriefKey(agentId) }); }, [now, agentId]); // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * an-open-secret-shows-its-field-wherever-its-agent-asks: the agent's ask in its chat is the panel's Needs you block
 * (NeedsYouBlock: the same asks, rows, fields and buttons), its card drawn bare inside, so the chat never draws a
 * narrower copy. a-card-stays-until-its-last-item-is-settled: the block stays while anything on the card is open, not
 * only while the agent's own ask is, and each settled item is one line in its place. Only the agent's current ask draws
 * it; a card in the history keeps its own small card.
 */
function ChatAsk(props: BriefCardProps) {
  const { item: { data: row }, agentId, deps, theme, layout } = props;
  const readBrief = useRpc(inboxBriefRpc);
  // An item settled on another surface redraws the card, as a question does (an-answered-question-leaves-the-card).
  useSyncExternalStore(deps.live?.subscribe ?? noLive, deps.live?.version ?? noVersion, deps.live?.version ?? noVersion);
  const [settling, setSettling] = useState(false);
  const w = row.workspaceId ? deps.workspace(row.workspaceId) : undefined;
  const now = Date.now();
  const rowOpen = row.state === "open";
  const dismissedAlso = !!row.also && row.outcome === DISMISSED;
  // A closed card reads whether it is still the agent's current one only while something it held is open (no poll).
  const stays = !rowOpen && !!w && (dismissedAlso || !!row.beside?.length && ungroupedNeeds(w, now).some(i => ownNeed(w, agentId)(i) && cardHolds(row.beside!, i.key)));
  const live = useQuery({ queryKey: liveBriefKey(agentId), queryFn: () => readBrief({ agentId }), enabled: (rowOpen || stays) && !!agentId, refetchInterval: rowOpen ? LIVE_BRIEF_POLL_MS : false, staleTime: 5_000 });
  const own = live.data?.brief?.id === row.id ? live.data.brief : null;
  // Only a real ask (briefAsks' rule, as the panel and Home): a done brief or "No ask stated" keeps its quiet card, never "Needs you · 1".
  if (!w || !own || (!rowOpen && !stays) || row.kind === "done" || row.source === "none" || (own.state === "open" && !liveBrief(own))) return <BriefCard {...props} />;
  // The row is rewritten when its ask closes, which can land before the live read does: a closed row is closed.
  const stored = rowOpen || own.state !== "open" ? own : row;
  const b = shownBrief(stored, { brief: stored }, w.questions, w.settledQuestions ?? []).brief;
  const card = { ...props, alsoStands: b.state === "open" || b.outcome === DISMISSED };
  return <NeedsYouBlock workspace={w} theme={theme} compact={layout.compact} now={now} brief={b} briefCard={<BriefCard {...card} bare onSettling={setSettling} />} agentId={agentId}
    card={{ brief: b, keys: stored.state === "open" ? null : stored.beside ?? [], settling, past: <BriefCard {...card} /> }}
    actions={{ openAgent: deps.openAgent }} style={{ marginHorizontal: 0, marginVertical: 10 }} />;
}

export function contributeBrief(client: PluginClientContext, deps: BriefDeps) {
  // Cards in the chat off (off-means-fully-off): a card the worker appended before stays in the timeline, drawn as nothing.
  // Inside the Chat section's embedded chat (#683) it draws nothing: Follow-up's own body leaves it out too.
  const Component = (props: PluginTimelineItemProps<Brief>) => { const on = useChatCardsOn(); const inSection = useInChatSection(); noteLastKnownHost(props.host?.id); return on && !inSection ? <ChatAsk {...props} deps={deps} /> : null; };
  return client.addTimelineRenderer({ kind: BRIEF_KIND, version: BRIEF_VERSION, schema: briefSchema, Component });
}
