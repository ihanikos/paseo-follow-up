import { useText, textNow } from "./i18n";
// A question's own context, the same on every surface that shows it (one-answer-flow-for-every-question): the agent's
import { prGlyph } from "../shared/pr-glyph";
import { useOpenLink } from "./open-link";
import { PrHover, pressBeside } from "./pr-link";
import { usePrsBeside } from "./display-store";
// note, the links its text doesn't carry, the PR it is about, and More context. QuestionBody draws it, and so does the brief card for
// each decision that is a tracked question, so a question in the chat timeline never drops what the panel shows.
import { View } from "react-native";
import { Pressable, Text } from "./text";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { ListQuestion, ListWorkspace } from "../shared/list";
import { askPrs, prLinksByNumber } from "../shared/presentation";
import { text, type Theme } from "./kit";
import { mergedColor } from "./theme";
import { PrLinksProvider, RichText } from "./rich-text";
import { QuestionMoreContext } from "./more-context";
import { CardLinkRow } from "./card-link";
import { CardHere } from "./card-data";
import { useContext, useState, type ReactNode } from "react";
import { questionText, repeatsTitle } from "../shared/questions";
import { plainChangeLink, type Change } from "../shared/change-refs";
import { linkablePrs } from "../shared/lite-list";
import { ChangeChips, useAskPrs } from "./ask-refs";
import { refOf } from "../shared/forge";

export function hostOf(url: string): string {
  try { return new URL(url).host.replace(/^www\./, ""); } catch { return ""; }
}

/** The links to draw under a question: a body that only says its title again isn't drawn, so what it names keeps its chip. */
function linksBelow(q: ListQuestion, known: readonly Change[] | undefined) {
  return questionText(q.question, q.links ?? [], false, repeatsTitle(q.question, q.title) ? [] : known).below;
}

/**
 * Whether a question has context to draw: its note, the links its text doesn't carry, or its PR.
 */
export function hasQuestionContext(w: Pick<ListWorkspace, "prs" | "obligations">, q: ListQuestion, _inline = false): boolean {
  return !!q.background || linksBelow(q, askPrs(linkablePrs(w), q.links ?? []).changes).length > 0 || (!!q.prKey && w.prs.some(p => p.key === q.prKey));
}

/** A note longer than this many characters (or lines) folds to three lines with More (one-question-block). */
const NOTE_FOLD_CHARS = 220;
const folds = (note: string) => note.length > NOTE_FOLD_CHARS || note.split("\n").length > 3;

/**
 * The note (three lines, then More), the links the question's text doesn't already carry, and the PR line. No task
 * line: the task's own row says it waits on the question (one-question-block). `dense` (the pill) keeps only the note.
 */
export function QuestionContext({ workspace: w, question: q, theme, dense = false, inline = false, compact = false, unfold = false, afterNote = null }: { workspace: Pick<ListWorkspace, "prs" | "obligations"> & Partial<Pick<ListWorkspace, "id" | "shownCards">>; question: ListQuestion; theme: Theme; compact?: boolean; dense?: boolean; inline?: boolean;
  /** A wide reader's context column (invariant 301): the note whole, no More. */ unfold?: boolean;
  /** Drawn right after the note (the reason), before the links: an Action's command row (invariant 1001). */ afterNote?: ReactNode }) {
  const tr = useText();
  const open = useOpenLink(); const beside = usePrsBeside();
  const here = useContext(CardHere);
  const [noteOpen, setNoteOpen] = useState(false);
  const known = useAskPrs(w, q.links).changes;
  if (!hasQuestionContext(w, q, inline)) return afterNote ? <>{afterNote}</> : null;
  const c = theme.colors; const t = text(c);
  const pr = q.prKey ? w.prs.find(p => p.key === q.prKey) : null;
  const links = linksBelow(q, known);
  const chips = links.filter(l => plainChangeLink(l) && l.label), rest = links.filter(l => !chips.includes(l));
  const note = q.background ?? "";
  const fold = folds(note) && !noteOpen && !unfold;
  return <View style={{ gap: 8 }}>
    {!!note && <View>
      <RichText selectable linkColor={c.foreground} numberOfLines={dense || fold ? 3 : undefined} style={t.meta}>{note}</RichText>
      {!dense && !unfold && folds(note) && <Pressable accessibilityRole="button" accessibilityLabel={noteOpen ? tr("needsYou.questionContext.showLessOfSNote", { id: q.id }) : tr("needsYou.questionContext.showAllOfSNote", { id: q.id })} hitSlop={6} onPress={() => setNoteOpen(o => !o)} style={{ alignSelf: "flex-start", minHeight: compact ? 44 : undefined, justifyContent: "center" }}>
        <Text style={[t.meta, { color: c.foreground, fontWeight: "600" }]}>{noteOpen ? tr("needsYou.questionContext.less") : tr("needsYou.questionContext.more")}</Text>
      </Pressable>}
    </View>}
    {afterNote}
    {/* A card the agent showed in the view: one row (its thumbnail, title, what it holds, "below"); dense, one line. */}
    {w.id && rest.filter(link => link.card && link.card !== here).map((link, i) => <CardLinkRow key={`card${i}`} workspace={{ id: w.id!, shownCards: w.shownCards }} cardId={link.card!} theme={theme} compact={compact} dense={dense} />)}
    {!dense && <ChangeChips links={chips} c={c} compact={compact} />}
    {!dense && rest.filter(link => !link.card).map((link, i) => <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Icon name={link.url ? "Globe" : "FileText"} size={13} color={c.foregroundMuted} />
      {link.url ? <PrHover url={beside ? link.url : null} browser={() => open(link.url!)} style={{ flexShrink: 1, minWidth: 0 }}><Pressable accessibilityRole="link" accessibilityLabel={tr("needsYou.questionContext.open", { detail: link.label || link.url })} onPress={e => pressBeside(link.url!, () => open(link.url!), e)} hitSlop={4}
        style={state => ({ flexShrink: 1, flexDirection: "row", alignItems: "baseline", gap: 8, opacity: state.pressed ? 0.7 : 1 })}>
        {/* The host is a sibling, not nested: on web an underline carries into nested text whatever its own style says. */}
        <RichText plain numberOfLines={1} markdown={c} style={[t.meta, { flexShrink: 1, color: c.foreground, textDecorationLine: "underline" }]}>{link.label || link.url}</RichText>
        {!!link.label && <Text numberOfLines={1} style={[t.meta, { color: c.foregroundMuted }]}>{hostOf(link.url)}</Text>}
      </Pressable></PrHover> : <Text selectable numberOfLines={1} style={[t.meta, { flexShrink: 1, color: c.foreground }]}><RichText plain markdown={c} style={[t.meta, { color: c.foreground }]}>{link.label ? `${link.label}  ` : ""}</RichText><Text style={{ color: c.foregroundMuted, fontFamily: "monospace", fontSize: 11 }}>{link.path}</Text></Text>}
    </View>)}
    {!dense && pr && <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Icon name={prGlyph(pr.snapshot)} size={13} color={pr.snapshot?.state === "MERGED" ? mergedColor(c) : c.foregroundMuted} />
      {/* "#142" opens the PR (a-row-that-names-a-pr-opens-it-in-one-click). */}
      <PrLinksProvider prs={prLinksByNumber([pr])}><RichText textRole="ui" linkColor={c.foreground} numberOfLines={1} style={[t.meta, { flexShrink: 1 }]}>{tr("needsYou.questionContext.about", { detail: refOf(pr.repo, pr.number), context: pr.snapshot?.title ? ` · ${pr.snapshot.title}` : "" })}</RichText></PrLinksProvider>
    </View>}
  </View>;
}

/** The context, then More context while the question is open: what QuestionBody and the brief card draw under the ask. */
export function QuestionContextBlock({ workspace: w, question: q, theme, compact, dense = false, inline = false, unfold = false, open, moreContext = true, openAgent, asking, pressed = false, afterNote = null }: { workspace: ListWorkspace; question: ListQuestion; theme: Theme; compact: boolean; dense?: boolean; inline?: boolean; unfold?: boolean; open: boolean; moreContext?: boolean; openAgent?: (agentId: string) => void;
  /** The question block's More context: its icon sits in the block's action row, so here only the ask's sheet and answer draw. */
  asking?: { open: boolean; setOpen: (open: boolean) => void };
  /** More context was opened by its button (its suggestion picked), not only by a wide reader's layout. */
  pressed?: boolean;
  /** Drawn right after the note: an Action's command row (invariant 1001). */
  afterNote?: ReactNode }) {
  return <>
    <QuestionContext workspace={w} question={q} theme={theme} compact={compact} dense={dense} inline={inline} unfold={unfold} afterNote={afterNote} />
    {open && moreContext && <QuestionMoreContext workspace={w} question={q} theme={theme} compact={compact} openAgent={openAgent} controlled={asking} blank={unfold && !pressed} />}
  </>;
}
