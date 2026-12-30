import { english, type Tr } from "./i18n";
/**
 * One-click chips on a Needs-you row (#397, Q193 = A): one line under the row that answers its headline ask without
 * opening it. Pure, so Home, the sidebar view and the tests agree on what a row offers.
 *
 * - A question (or a decision pointing at one): its lettered options, the recommended one marked. A pick goes through
 *   the card's own Send path (`answerDraft`, `follow.answer-question`; one-answer-flow-for-every-question).
 * - An action: Done. A task's action card answers that card (`isDoneOnly`, one-ask-one-item); a bare Action brief
 *   uses the brief's Done (`follow.brief-action` `move: "done"`).
 * - A finished turn, a merged or closed PR: Sign off, only while that news is all the workspace holds (isNewsOnly):
 *   with a live item there, Sign off would leave the row where it is, so the row offers nothing and opens on a press.
 * - A review: Open PR (navigation, not an answer).
 * - A send that waits on you (`sendAsk`, invariant 317): Send. Its button lives in Needs you only, so the row is where
 *   a list offers it (Home, the sidebar view, the new view's index).
 * Everything else draws no chip line: the row is today's row. On purpose (Q193 = A, the focused version): a permission
 * (Allow/Deny runs a command, so it should be read in the card first), an unsent draft, a Merge/Add reviewers row
 * (their pane's button names its scope first), and a question with no options (the answer is words).
 */
import { isNewsOnly, type HeadlineKey } from "./headline";
import { isDoneOnly, isOpen, repeatsTitle, TASK_DONE } from "./questions";
import { sendButton } from "./send-words";
import { optionWords } from "./option-label";
import { isStale } from "./errors";

export type RowChip =
  | { kind: "pick"; letter: string; label: string; recommended: boolean; /** What picking it means: the hover card of a cut chip reads it under the label. */ consequence?: string | null; /** Which starts it names (a-press-runs-its-plan), sent with the press. */ starts?: string; /** Its card says more about that start than the label does. */ more?: true; /** Drawn lighter, as on its card ("Always in this repository"). */ light?: true }
  /**
   * Ends every question row's line: opens the whole question card (the row's peek on desktop Home, the sheet on a phone
   * and in the sidebar view), where every option reads in full with its consequence. `hidden`: options not on the row.
   */
  | { kind: "read"; hidden: number }
  | { kind: "done" }
  | { kind: "signoff" }
  | { kind: "openpr"; label: string; url: string }
  /** The developer's Send for a send that waits on them (`follow.send`, the same path as SendButton's). */
  | { kind: "send"; label: string };

export type RowChips = {
  /** What a chip acts on. */
  target:
    | { kind: "question"; workspaceId: string; questionId: string; title: string; /** The ask the row answers, sent with the answer (a reworded card refuses it). */ asked?: string; /** Its text to send ("": none), the same way. */ askedText?: string }
    | { kind: "brief"; agentId: string; briefId: string | null }
    | { kind: "agent"; agentId: string }
    /** An unread answer to the developer's own question (an update): Read marks it read (question_action done). */
    | { kind: "answer"; requestId: string }
    /** A send that waits on the developer (invariant 317): what Send sends. */
    | { kind: "send"; workspaceId: string; batchId: string; what: string }
    | { kind: "link" };
  chips: RowChip[];
};

type Q = { id: string; title: string; /** The ask itself, sent with the answer so a reworded card refuses it. */ question?: string; /** What the developer sends or pastes (an-ask-carries-its-text). */ text?: string; background?: string | null; options: readonly { letter: string; label: string; consequence?: string | null; starts?: string; sends?: unknown; always?: string }[]; recommend: string | null; need?: string | null; answer?: unknown; closed?: unknown };
type Input = {
  key: HeadlineKey;
  agentId: string | null;
  workspaceId: string | null;
  /** The row's brief, when it is an agent row with one open. */
  brief?: { id?: string; kind: string; state: string; running?: unknown; questionIds?: readonly string[] } | null;
  /** The workspace's open questions, in Needs-you order (the one the row's line names first). */
  questions: readonly Q[];
  /** The workspace's live Needs-you items: any of them and a news flag's Sign off is not offered. */
  liveItems?: readonly unknown[];
  /** Open PR's link, for a review row. */
  pr?: { label: string; url: string | null } | null;
  /** The send that waits on the developer (`sendAsk`), for a repairs row. */
  send?: { batchId: string; what: string } | null;
};

const SIGN_OFF_KEYS: ReadonlySet<HeadlineKey> = new Set(["finished", "pr_merged", "pr_closed"]);

export function rowChips(i: Input, t: Tr = english): RowChips | null {
  const open = i.questions.filter(q => isOpen(q as never));
  const linked = (i.brief?.questionIds ?? []).map(id => open.find(q => q.id === id)).find(Boolean) ?? null;
  if (i.key === "question" || i.key === "decision" || i.key === "action") {
    const q = linked ?? (i.key === "action" ? open.find(q => isDoneOnly(q)) : open[0]) ?? null;
    if (q && i.workspaceId) {
      const target = { kind: "question" as const, workspaceId: i.workspaceId, questionId: q.id, title: q.title, ...(q.question !== undefined ? { asked: q.question, askedText: q.text ?? "" } : {}) };
      const read: RowChip = { kind: "read", hidden: 0 };
      // While its command runs, Done would mean nothing (run-on-the-card): it comes back when the command ended.
      if (isDoneOnly(q)) return { target, chips: (q as { running?: unknown }).running ? [read] : [{ kind: "done" }, read] };
      // No options: the answer is words, so Read alone (the card has its field).
      return { target, chips: [...q.options.map(o => ({ kind: "pick" as const, letter: o.letter, label: o.label, recommended: q.recommend === o.letter, consequence: o.consequence ?? null, ...(o.always ? { light: true as const } : {}), ...(o.starts ? { starts: o.starts, ...(o.sends || o.consequence || q.background || q.text || (q.question && !repeatsTitle(q.question, q.title)) ? { more: true as const } : {}) } : {}) })), read] };
    }
    if (i.key === "action" && i.brief && i.agentId && i.brief.state === "open" && i.brief.kind === "action" && !i.brief.running)
      return { target: { kind: "brief", agentId: i.agentId, briefId: i.brief.id ?? null }, chips: [{ kind: "done" }] };
    return null;
  }
  if (i.key === "repairs") return i.send && i.workspaceId
    ? { target: { kind: "send", workspaceId: i.workspaceId, batchId: i.send.batchId, what: i.send.what }, chips: [{ kind: "send", label: sendButton(i.send.what) }] } : null;
  if (SIGN_OFF_KEYS.has(i.key) && i.agentId && isNewsOnly(i, i.liveItems ?? [])) return { target: { kind: "agent", agentId: i.agentId }, chips: [{ kind: "signoff" }] };
  if (i.key === "review" && i.pr?.url) return { target: { kind: "link" }, chips: [{ kind: "openpr", label: t("needsYou.rowChips.open2", { reference: i.pr.label.replace(/\+.*$/, "") }), url: i.pr.url }] };
  return null;
}

/**
 * What fits on one line of `width` px. Read always ends the line and its width is reserved first (with room for its
 * "+N" when options fold onto it), so no chip is ever pushed past the line's edge. Then the recommended pick, always;
 * then the others in letter order while each keeps at least `floorChars` characters readable (or its whole label).
 * The recommended pick is cut below the floor only when even it alone can't fit; its full words are one step away on
 * Read. `charPx` estimates one character at the chip's type size; `chrome` is a pick's disc, padding and border
 * (`recChrome` with the recommended mark).
 */
export type FitOpts = { charPx: number; chrome: number; recChrome: number; gap: number; maxLabel: number; floorChars: number; readPx: number; readMorePx: number; /** Lines the chips may wrap onto when every option then fits whole (2 on every surface). */ lines?: number; /** A phone: the first pick that starts work, cut on one line, has the row's width and its label two lines. */ tall?: boolean };
type Pick = Extract<RowChip, { kind: "pick" }>;
/**
 * A label's width at the average glyph (charPx), plus what wide glyphs ("%", "@", "M", "W", about 0.9 em) add: the
 * average alone suits long labels, but a short one with a "%" ran past it ("4%" drew as "4..").
 */
// The words the chip shows, not its source: "`30_000` ms" draws as "30_000 ms" (OptionLabel), so its backticks take no room.
export const labelPx = (label: string, charPx: number): number => { const words = optionWords(label); return (words.length + 0.6 * (words.match(/[%@MW]/g)?.length ?? 0)) * charPx; };
/**
 * Each chip with its max width; brk marks the first chip of a wrapped second line; `whole` marks a pick given room for
 * its whole label (a-whole-label-is-never-capped): it draws at its own width, never at `max`, which is only the
 * estimate the line's arithmetic used. The average glyph undercounts capitals and wide glyphs, so a cap at it clipped
 * short labels ("CSV" drew "C…", "4%" drew "4.."). Only a label the fit cuts is capped.
 */
export function fitChips(chips: readonly RowChip[], width: number, o: FitOpts): FitChip[] {
  const fit = fitLine(chips, width, o), first = o.tall ? chips.find((c): c is Pick => c.kind === "pick" && !!c.starts) : undefined;
  if (!first || fit.some(f => f.chip === first && f.whole)) return fit;
  const rest = fitLine(chips.filter(c => c !== first), width, { ...o, lines: 1 });
  return [{ chip: first, max: null, tall: true, ...(twoLines(first.label, width - (first.recommended ? o.recChrome : o.chrome), o.charPx * WRAPPED) ? { whole: true as const } : {}) },
    ...rest.map((f, i) => i ? f : { ...f, brk: true })];
}
type FitChip = { chip: RowChip; max: number | null; brk?: boolean; whole?: true; /** Over the row's width, its label on up to two lines (`whole`: all of it, and then nothing cuts it). */ tall?: true };
/** `charPx` is wide on purpose, for labels that would be cut. Nothing cuts this one, so it takes a width nearer the drawn one: a wrong guess is a third line. */
const WRAPPED = 0.85;
/** Whether a label wraps onto two lines of `width` px at most: its words one after the other, as they are drawn. */
function twoLines(label: string, width: number, charPx: number): boolean {
  let lines = 1, x = 0;
  for (const word of optionWords(label).split(/\s+/)) {
    const w = labelPx(word, charPx);
    if (w > width) return false;
    if (x && x + charPx + w > width) { lines++; x = w; } else x += (x ? charPx : 0) + w;
  }
  return lines <= 2;
}
function fitLine(chips: readonly RowChip[], width: number, o: FitOpts): FitChip[] {
  const picks = chips.filter((c): c is Pick => c.kind === "pick");
  const hasRead = chips.some(c => c.kind === "read");
  if (!picks.length) return chips.map(chip => ({ chip, max: null }));
  const chromeOf = (p: Pick) => p.recommended ? o.recChrome : o.chrome;
  // One that starts work acts only when it says all of it (`chipActs`), so it takes the room for that where the line has it.
  const all = (p: Pick) => { const w = chromeOf(p) + labelPx(p.label, o.charPx); return p.starts && !p.more && w <= width - o.gap - o.readPx - o.readMorePx ? w : 0; };
  const natural = (p: Pick) => all(p) || chromeOf(p) + Math.min(o.maxLabel, labelPx(p.label, o.charPx));
  const floor = (p: Pick) => all(p) || Math.min(natural(p), chromeOf(p) + o.floorChars * o.charPx);
  const rec = picks.find(p => p.recommended) ?? null;
  const rest = picks.filter(p => p !== rec);
  const readW = (folded: boolean) => hasRead ? o.gap + o.readPx + (folded ? o.readMorePx : 0) : 0;
  // A line may wrap once: when every option fits whole (in letter order, then Read) on that many lines, show them all
  // whole, so a phone or sidebar row with two short options offers both instead of the recommended one alone.
  if ((o.lines ?? 1) > 1) {
    // Whole labels here, past the one-line cap: wrapping is only worth a second line when nothing on it is cut.
    const whole = (p: Pick) => chromeOf(p) + labelPx(p.label, o.charPx);
    if (picks.every(p => whole(p) <= width)) {
    const items = [...picks.map(p => ({ chip: p as RowChip, w: whole(p) })), ...(hasRead ? [{ chip: { kind: "read", hidden: 0 } as RowChip, w: o.readPx }] : [])];
    const brk: boolean[] = []; let lines = 1, x = 0;
    for (const { w } of items) { const b = x > 0 && x + o.gap + w > width; brk.push(b); if (b) { lines++; x = w; } else x += (x ? o.gap : 0) + w; }
    if (lines <= o.lines!) {
      // Read alone on a line looks orphaned: the option before it moves down to keep it company, if its line keeps one.
      const last = brk.length - 1;
      if (hasRead && brk[last] && last >= 2 && !brk[last - 1] && (o.readPx + o.gap + items[last - 1]!.w <= width)) { brk[last] = false; brk[last - 1] = true; }
      return items.map(({ chip, w }, i) => ({ chip, max: chip.kind === "read" ? null : Math.ceil(w), ...(chip.kind === "pick" ? { whole: true as const } : {}), ...(brk[i] ? { brk: true } : {}) }));
    }
    }
  }
  const used = (shown: Pick[]) => shown.reduce((n, p, i) => n + (i ? o.gap : 0) + floor(p), 0);
  const take: Pick[] = rec ? [rec] : [];
  for (const p of rest) {
    const next = [...take, p];
    const folds = next.length < picks.length;
    if (used(next) + readW(folds) > width && take.length) break;
    if (used(next) + readW(folds) > width && !take.length) { take.push(p); break; }
    take.push(p);
  }
  const shown = picks.filter(p => take.includes(p));
  const folded = shown.length < picks.length;
  // Share the room left after the floors: the recommended one grows first, then the others in letter order.
  let spare = width - readW(folded) - used(shown);
  const max = new Map(shown.map(p => [p, floor(p)]));
  if (spare < 0) {
    // Even the floors don't fit (one pick on a narrow line): the first shown pick gives up the difference.
    const first = shown[0]!;
    max.set(first, Math.max(chromeOf(first) + 4 * o.charPx, floor(first) + spare)); spare = 0;
  }
  for (const p of [...(rec && shown.includes(rec) ? [rec] : []), ...shown.filter(p => p !== rec)]) {
    const add = Math.max(0, Math.min(natural(p) - max.get(p)!, spare)); max.set(p, max.get(p)! + add); spare -= add;
  }
  const out: { chip: RowChip; max: number | null; whole?: true }[] = shown.map(p => ({ chip: p, max: Math.ceil(max.get(p)!), ...(max.get(p)! >= chromeOf(p) + labelPx(p.label, o.charPx) ? { whole: true as const } : {}) }));
  if (hasRead) out.push({ chip: { kind: "read", hidden: picks.length - shown.length }, max: null });
  return out;
}

/** Whether a press on a drawn chip does what it says. One that starts work does only when its label, whole, says all that its card would have said before the press; else it opens the card (a-chip-starts-what-it-says). */
export const chipActs = (f: { chip: RowChip; whole?: true }): boolean => f.chip.kind !== "pick" || !f.chip.starts || (!!f.whole && !f.chip.more);

/** How wide one option's label may get before it ends in "…" (the full label is in the card, one step away on Read). */
/**
 * The space between a chip line's two lines (`chip-lines-read-as-one-block`), one value for every surface that draws
 * ChipLine (Home, the sidebar view, the workspace view's index, phones): half the 8 px (desktop) and 12 px (touch) the
 * lines sat apart before, so a wrapped row reads as one block. The horizontal gap and the chip sizes are unchanged. On
 * touch a chip's vertical hit slop toward the other line is half this gap, so two lines' targets meet and never overlap
 * (32 + 3 + 6 = 41 pt each on a two-line phone row; one line keeps 44).
 */
export const CHIP_ROW_GAP = { touch: 6, pointer: 4 } as const;

/** Each layout's chip height (client/row-chips.tsx draws them). */
export const CHIP_HEIGHT = { wide: 24, touch: 32, dense: 22 } as const;
/** How far below the row's centre a single chip line's top edge stays (a-row-s-title-line-is-the-row-s, invariant 275). */
export const CHIP_CENTRE_MARGIN = 3;
/**
 * How far a chip's target reaches down past its pill, per input. Never up: the row's title line is the row's own target.
 * Touch reaches the 44 px a finger needs (32 px pill + 12); toward a wrapped line's other line a chip reaches half the
 * gap instead, so targets never overlap. A row that draws a touch chip line keeps at least this much padding under it.
 */
export const CHIP_SLOP_DOWN = { touch: 12, pointer: 4 } as const;
/** The smallest target a finger gets on a chip (Apple's 44 pt; Material's 48 dp is the same idea). */
export const TOUCH_TARGET = 44;
/**
 * The gap above a chip line (invariant 275, the row's title line is the row's): a chip's target never reaches up into
 * the row's text (no slop that way), and on a single chip line the line's top edge also sits CHIP_CENTRE_MARGIN below the
 * row's centre, so a press in the middle of the row opens it. `above` is the row's text over the line at its shortest.
 * A line wrapped onto two adds no room (an empty band under the title read as a gap), so on a wrapped row the centre can
 * land on the first chip line; the title line still opens the row. `base` is the surface's own gap; a row with more
 * text above keeps it. 2026-12-05: a click in the middle of a new-view index question row answered it through its chip.
 */
export function chipLineTop(layout: keyof typeof CHIP_HEIGHT, above: number, base = 0): number {
  return Math.max(base, Math.ceil(CHIP_HEIGHT[layout] - above + 2 * CHIP_CENTRE_MARGIN));
}
export const CHIP_LABEL_MAX = { wide: 168, touch: 150, dense: 104 } as const;


/** The spoken name of a chip, and the toast's words for what it does. */
export function chipSpoken(c: RowChip, target: RowChips["target"], t: Tr = english): string {
  const q = target.kind === "question" ? `${target.questionId}` : "";
  switch (c.kind) {
    case "pick": return t("needsYou.rowChips.answerWith", { q: q, letter: c.letter, label: optionWords(c.label), value3: c.recommended ? t("needsYou.rowChips.recommended") : "" });
    case "read": return t("needsYou.rowChips.readInFull", { q: q, context: target.kind === "question" ? `: ${target.title}` : "", extra: c.hidden ? t("needsYou.rowChips.moreOptions", { count: c.hidden }) : "" });
    case "done": return target.kind === "question" ? t("needsYou.rowChips.doneAnswerWith", { question: q, answer: TASK_DONE.label }) : t("needsYou.rowChips.doneTellTheAgentItSDone");
    case "signoff": return t("needsYou.rowChips.markRead");
    case "openpr": return c.label.replace("Open #", "Open pull request #");
    case "send": return t("needsYou.rowChips.toTheMainAgent", { label: c.label });
  }
}

/** One line for a row's signature, so a memoised row redraws when its chips change. */
export const chipsSig = (r: RowChips | null | undefined): string => !r ? "" : `${r.target.kind}:${"questionId" in r.target ? r.target.questionId : ""}:${r.chips.map(c => c.kind === "pick" ? `${c.letter}${c.recommended ? "*" : ""}${c.label}${c.starts ?? ""}${c.more ? "+" : ""}` : c.kind === "read" ? `read${c.hidden}` : c.kind === "send" ? `send${c.label}` : c.kind).join("|")}`;
/** What a row offers under a pick that didn't go: Retry, or Open when the card changed, since the same press is refused every time. */
export const afterRefusal = <R, O>(error: unknown, o: { retry: R; open: O }): { retry: R } | { open: O } => isStale(error) ? { open: o.open } : { retry: o.retry };
