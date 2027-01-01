import { useText, textNow } from "./i18n";
/**
 * One-click chips on a Needs-you row (#397): the line under a row that answers its headline ask (shared/row-chips.ts).
 *
 * A pick or Done can't be unsent, so it waits out the toast's Undo window (runUndoable, the same 6 s as Done and a
 * sign-off) and goes out through the card's own path (`follow.answer-question`, action "send") only when the window
 * ends. Meanwhile the row holds its place and says what is about to go, with its own Undo where the chips were, so the
 * row below never slides under the pointer (a-clicked-row-holds-its-place). Read uses the inbox's own Undo bar;
 * Open PR is a link.
 */
import { draftUnsent, sendAnswerChecked } from "./pending-answers";
import { useAnswerRead } from "./workspace-data";
import { PrHover, pressLink } from "./pr-link";
import { memo, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { View } from "react-native";
import { useRoutedRpc as useRpc } from "./fleet";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { Pressable, Text } from "./text";
import { scaleSize, useTypeScale } from "./type-scale";
import { answerQuestionRpc } from "../shared/contracts";
import { READ_FAILED, READ_WORD } from "../shared/read";
import { useReadAnswer } from "./your-questions";
import { pushToast } from "./toast-store";
import { afterRefusal, CHIP_HEIGHT, CHIP_LABEL_MAX, CHIP_ROW_GAP, CHIP_SLOP_DOWN, chipActs, chipLineTop, chipSpoken, chipsSig, fitChips, type RowChip, type RowChips } from "../shared/row-chips";
import { questionPeekId } from "../shared/peek";
import { questionDraftKey } from "../shared/question-draft";
import { setDraft } from "./question-draft";
import { showAsk } from "./ask-in-sight";
import { ASSISTANT_KEY } from "../shared/assistant-key";
import { assistantAsksWorkspace } from "./assistant-asks";
import { usePeekClose, usePeekOpen, type PeekQuestion } from "./turn-view";
import type { LiveStore } from "./live";
import type { ListWorkspace } from "../shared/list";
import { TASK_DONE } from "../shared/questions";
import type { Workstream } from "../shared/home";
import { dismissToast, runUndoable } from "./toasts";
import { openLinkQuietly } from "./open-link";
import { errorText, focusRing, type Theme } from "./kit";
import { withAlpha } from "./theme";
import { useLineHover } from "./line-hover";
import type { InboxStore } from "./inbox-store";
import { useSendBatch } from "./send-control";
import { gestureNow } from "./gesture-clock";
import { OptionLabel, optionWords } from "./option-label";

/** A row whose pick is waiting out its Undo window (or the moment after it went). */
export type HeldChip = { what: string; state: "holding" | "sent" | "failed"; undo: () => void; retry?: () => void; /** Instead of Retry when the card changed (`afterRefusal`). */ open?: () => void;
  /** Why a send failed, kept on the row (the toast with Open says only what failed). */
  reason?: string };
const held = new Map<string, HeldChip>();
const listeners = new Set<() => void>();
const emit = () => { heldVersion++; for (const l of listeners) l(); };
const setHeld = (key: string, h: HeldChip | null) => { if (h) held.set(key, h); else held.delete(key); emit(); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
/**
 * A held pick belongs to the workspace, not the row: answering a brief's question can turn an agent row into its
 * workspace row (a new key), and the line must stay where the click was.
 */
export const heldKey = (s: Pick<Workstream, "key" | "workspaceId">) => s.workspaceId ? `ws:${s.workspaceId}` : s.key;
/**
 * What a chip line needs from its row: a Home row, or a new-view index row (one per question, so its `workspaceId` is
 * null and its held line keys on the row: two questions of one workspace never share it).
 */
export type ChipRow = Pick<Workstream, "key" | "workspaceId" | "chips">;
/** After the send, "Sent …" stays this long before the row's next ask (its next question's chips) takes the place. */
export const SENT_HOLD_MS = 2_000;
/** For a list that keeps an acted-on row in place: redraws when any held line changes. */
let heldVersion = 0;
export const useHeldVersion = () => useSyncExternalStore(subscribe, () => heldVersion, () => 0);
export const isHeld = (key: string) => held.has(key);
export const useHeldChip = (key: string) => useSyncExternalStore(subscribe, () => held.get(key) ?? null, () => null);
/** For the harness and the tests: a row shown as holding without a click. */
export const holdForReview = (key: string, what: string) => setHeld(key, { what, state: "holding", undo: () => setHeld(key, null) });

const pickWords = (c: Extract<RowChip, { kind: "pick" }>) => `${c.letter} · ${optionWords(c.label)}`;

/**
 * What a chip does, for Home, the sidebar view and the new view alike. `open` opens the row: Read's way where no peek
 * host shows questions. A held row's own Undo is the only one on every surface, so no toast covers the list (Ctrl+Z
 * still finds the window for its 6 s).
 */
export function useRowChipActions(inbox: InboxStore | null, open: (s: ChipRow) => void) {
  const tr = useText();
  const toast = useToast();
  const answer = useRpc(answerQuestionRpc);
  const readServer = useAnswerRead();
  const readAnswer = useReadAnswer();
  const sendBatch = useSendBatch();
  const self = useRef<(s: ChipRow, chip: RowChip, e?: unknown) => void>(() => undefined);
  const act = useCallback((s: ChipRow, chip: RowChip, e?: unknown) => {
    const r = s.chips; if (!r) return;
    if (chip.kind === "read") { open(s); return; }
    if (chip.kind === "openpr") { pressLink(chip.url, () => openLinkQuietly(chip.url, { workspaceId: s.workspaceId }), e); return; }
    const k = heldKey(s);
    if (held.get(k)?.state === "holding") return;
    const undone = () => setHeld(k, null);
    const sent = (what: string) => { setHeld(k, { what, state: "sent", undo: undone }); setTimeout(() => { if (held.get(k)?.state === "sent") undone(); }, SENT_HOLD_MS); };
    let id: number | null = null;
    // Read (invariant 281, a-read-only-item-has-one-read): the row leaves on the click, never held. An agent's update
    // is its sign-off (the inbox store's own patch); an unread answer is read in the context store before the request.
    // A refusal brings the row back with a toast. 2026-12-08, the developer: "instantly disappear when clicked on".
    if (chip.kind === "signoff") {
      if (r.target.kind === "agent" && inbox) void inbox.signOff([r.target.agentId]).catch(e => pushToast("error", `${READ_FAILED}: ${errorText(e)}`));
      else if (r.target.kind === "answer") readAnswer(r.target.requestId);
      return;
    }
    // Every other chip that changes something is held: the row says what goes and offers Undo where the chips were,
    // and nothing leaves until the toast's window ends.
    if (chip.kind === "send" && r.target.kind === "send") {
      // A send that waits on you (invariant 317): SendButton's path, held like a pick so a stray click can be taken back.
      const { workspaceId, batchId, what } = r.target;
      id = runUndoable(textNow()("needsYou.rowChips.sendingToTheMainAgent", { subject: what }), {
        label: tr("needsYou.rowChips.send"), toast,
        run: async () => { const o = await sendBatch(workspaceId, batchId); if (o.tone === "error") throw new Error(o.text); return o; },
        success: o => o.tone === "success" ? null : { message: o.text, tone: o.tone === "warning" ? "warning" : "info" },
        failure: tr("needsYou.rowChips.notSent", { what: what }), open: () => open(s), inPlace: true,
        onSuccess: () => sent(what),
        onError: e => setHeld(k, { what, state: "failed", reason: errorText(e), undo: undone, retry: () => { undone(); self.current(s, chip); } }),
      }, undone, `chip:${s.key}`);
      setHeld(k, { what, state: "holding", undo: () => { if (id !== null) dismissToast(id); undone(); } });
      return;
    }
    if (r.target.kind !== "question") { open(s); return; }
    const t = r.target;
    const choice = chip.kind === "pick" ? chip.letter : TASK_DONE.letter;
    // The row already names its question, so the line names only the answer ("A · CSV").
    const what = chip.kind === "pick" ? pickWords(chip) : textNow()("needsYou.rowChips.done");
    id = runUndoable(chip.kind === "pick" ? textNow()("needsYou.rowChips.answeringWith", { subject: t.questionId, detail: pickWords(chip) }) : textNow()("needsYou.rowChips.tellingTheAgentItSDone"), {
      label: tr("needsYou.rowChips.answer"), toast,
      // a-failed-send-reconciles-with-the-server: a lost reply over a recorded answer is a success, never "not sent".
      run: () => sendAnswerChecked(() => answer({ workspaceId: t.workspaceId, questionId: t.questionId, choice, action: "send", asked: t.asked, askedText: t.askedText, starts: chip.kind === "pick" ? chip.starts : undefined }), readServer,
        { workspaceId: t.workspaceId, questionId: t.questionId, choice }, recorded => ({ question: recorded }) as unknown as Awaited<ReturnType<typeof answer>>),
      success: null, failure: tr("needsYou.rowChips.answerToNotSent", { questionId: t.questionId }), open: () => open(s), inPlace: true,
      onSuccess: () => sent(what),
      // The row keeps saying what didn't go, with Retry in place (the toast offers Retry and Open too).
      // One whose card changed is only opened: this chip's press would be refused again, and nobody saw the new one.
      onError: e => setHeld(k, { what, state: "failed", reason: errorText(e), undo: undone, ...afterRefusal(e, { retry: () => { undone(); self.current(s, chip); }, open: () => { undone(); open(s); } }) }),
      // Answered, withdrawn or replaced elsewhere during the window: nothing was sent, and the row says so.
      reconcile: () => { setHeld(k, null); toast.show(tr("needsYou.rowChips.wasAlreadyAnsweredElsewhereNothingWasSent", { questionId: t.questionId }), { variant: "info" }); },
    }, undone, `chip:${s.key}`);
    setHeld(k, { what, state: "holding", undo: () => { if (id !== null) dismissToast(id); undone(); } });
  }, [inbox, open, toast, answer, readAnswer, readServer, sendBatch]);
  self.current = act;
  return act;
}

const READ: RowChip = { kind: "read", hidden: 0 };
type Layout = "wide" | "touch" | "dense";
/** Per layout: chip height, type size, gap, and the label budget before "…" (shared/row-chips.ts fitChips). */
const SIZES = { wide: { height: CHIP_HEIGHT.wide, size: 12, gap: 6 }, touch: { height: CHIP_HEIGHT.touch, size: 13, gap: 10 }, dense: { height: CHIP_HEIGHT.dense, size: 11, gap: 6 } } as const;
/** New chips on a row that just sent (its next ask) ignore presses this long, and until the pointer leaves the line. */
export const FRESH_CHIPS_MS = 700;
/** A chip's keyboard ring: the full accent, so it stands apart from the pill's own hairline border. */
const chipRing = (focused: boolean | undefined, c: Theme["colors"]) => { const r = focusRing(focused, c); return "outlineWidth" in r ? { ...r, outlineColor: c.accent } : r; };

/**
 * The last measured line width per layout: every row's line in one list is as wide as the next, so a line drawn after
 * the first (a row arriving, Home drawn again) starts at the right fit and never draws twice. Its own onLayout corrects it.
 */
const lineWidth: Record<Layout, number> = { wide: 0, touch: 0, dense: 0 };

/** A cut option's hover card: its whole label, Recommended, then what picking it means (the same card as a cut ask line). */
function ChipCard({ chip, els, beside, theme }: { chip: Extract<RowChip, { kind: "pick" }>; els: { row: { current: unknown }; text: { current: unknown } }; beside?: { current: unknown }; theme: Theme }) {
  const closePeek = usePeekClose();
  useLineHover({ on: true, onOpen: closePeek ?? undefined, row: els.row, text: els.text, beside, word: chip.letter, line: optionWords(chip.label), note: optionWords(chip.consequence) || null, recommended: chip.recommended, color: theme.colors.foreground, theme });
  return null;
}

/** The chip line, under the row's text. */
export const ChipLine = memo(function ChipLine({ s, theme, layout, onChip, anchor, top: base = 0, above, hover = false }: { s: ChipRow; theme: Theme; layout: Layout; onChip: (s: ChipRow, chip: RowChip, e?: unknown) => void;
  /** The row's element: Read's peek hangs beside it on desktop Home. */
  anchor?: () => unknown;
  /** A cut option shows its whole label (and consequence) on hover or focus (client/line-hover.tsx): every desktop row. */
  hover?: boolean;
  /** The surface's own space above the line (it sits under the row's text); the gap is never smaller than this. */
  top?: number;
  /**
   * How tall the row's content over the line is at its shortest (one line of title, plus any line always under it):
   * the gap keeps a single chip line clear of the row's centre (invariant 275, chipLineTop).
   */
  above: number }) {
  const tr = useText();
  const c = theme.colors;
  // The letter disc and the width estimates follow the type scale with the text (invariant 479).
  const ratio = useTypeScale();
  const peekOpen = usePeekOpen();
  const h = useHeldChip(heldKey(s));
  const [width, setWidth] = useState(lineWidth[layout]);
  // The chip line's last drawn height: a held pick keeps it, so a two-line phone row doesn't shrink under the pointer.
  const lineH = useRef(0);
  // Each option's element and its label's (what the hover card measures), and the row it sits beside. Before the held
  // branch's return, like every hook here (hooks-run-before-any-return, invariant 277: a held pick once blanked Home, React #300).
  const els = useRef(new Map<number, { row: { current: unknown }; text: { current: unknown } }>());
  const besideRef = useRef<{ current: unknown }>({ get current() { return anchor?.() ?? null; } } as { current: unknown });
  const r = s.chips as RowChips;
  const touch = layout === "touch"; const dense = layout === "dense";
  const { height, size, gap } = SIZES[layout];
  // a-row-s-title-line-is-the-row-s (invariant 275): a chip's target never reaches up into the row's text (its slop is
  // downward only), and a single chip line also sits clear of the row's centre, so a press in the middle opens the row.
  // On a phone the target reaches 44 px downward (CHIP_SLOP_DOWN), never up into the title line.
  const slop = { top: 0, bottom: CHIP_SLOP_DOWN[touch ? "touch" : "pointer"], left: 0, right: 0 };
  // The lines of a wrapped chip line sit CHIP_ROW_GAP apart; toward each other a chip reaches half that gap, never into the next line.
  const rowGap = CHIP_ROW_GAP[touch ? "touch" : "pointer"];
  // The next ask's chips arrive where the last click was (the row holds its place): they don't take a press until
  // FRESH_CHIPS_MS has passed and the pointer has left the line, so a second click never answers an unread question.
  const sig = chipsSig(r); const showing = !h;
  const shown = useRef<string | null>(null); const inside = useRef(false); const freshAt = useRef(0);
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    if (!showing) return;
    const prev = shown.current; shown.current = sig;
    if (prev === null || prev === sig) return;
    freshAt.current = gestureNow(); setFresh(true);
    const t = setTimeout(() => { if (!inside.current) setFresh(false); }, FRESH_CHIPS_MS);
    return () => clearTimeout(t);
  }, [showing, sig]);
  const pointer = { onMouseEnter: () => { inside.current = true; }, onMouseLeave: () => { inside.current = false; if (gestureNow() - freshAt.current >= FRESH_CHIPS_MS) setFresh(false); } };
  const top = chipLineTop(layout, above, base);
  if (h) {
    // The row holds its place and says what is about to go; Undo sits where the chips were.
    const word = h.state === "holding" ? (h.what === "Read" ? tr("needsYou.rowChips.markingRead") : tr("needsYou.rowChips.sending")) : h.state === "sent" ? (h.what === "Marked read" ? "" : tr("needsYou.rowChips.sent")) : tr("needsYou.rowChips.notSent2");
    const col = h.state === "failed" ? c.statusDanger : c.foregroundMuted;
    return <View accessibilityLiveRegion="polite" style={{ marginTop: top, flexDirection: "row", alignItems: "center", gap, minHeight: Math.max(height, lineH.current) }}>
      <Icon name={h.state === "holding" ? "Clock" : h.state === "sent" ? "Check" : "CircleAlert"} size={size} color={col} />
      <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: col, fontSize: size }}>{word}{word && h.what !== "Read" ? " " : ""}{h.what !== "Read" && <Text style={{ color: c.foreground, fontWeight: "500" }}>{h.what}</Text>}{h.state === "failed" && h.reason ? ` · ${h.reason}` : ""}</Text>
      {h.state === "holding" && <Pressable accessibilityRole="button" accessibilityLabel={tr("needsYou.rowChips.undoDonTSend", { what: h.what })} hitSlop={slop} onPress={h.undo}
        style={state => ({ ...chipRing((state as { focused?: boolean }).focused, c), height, paddingHorizontal: touch ? 12 : 8, borderRadius: height / 2, justifyContent: "center", borderWidth: 1, borderColor: withAlpha(c.foreground, 0.28), backgroundColor: (state as { hovered?: boolean }).hovered ? c.surface2 : "transparent" })}>
        <Text style={{ color: c.foreground, fontSize: size, fontWeight: "500" }}>{tr("needsYou.rowChips.undo")}</Text>
      </Pressable>}
      {h.state === "failed" && (h.retry || h.open) && <Pressable accessibilityRole="button" accessibilityLabel={h.retry ? tr("needsYou.rowChips.retrySend", { what: h.what }) : tr("app.toastStore.open")} hitSlop={slop} onPress={h.retry ?? h.open}
        style={state => ({ ...chipRing((state as { focused?: boolean }).focused, c), height, paddingHorizontal: touch ? 12 : 8, borderRadius: height / 2, justifyContent: "center", borderWidth: 1, borderColor: withAlpha(c.foreground, 0.28), backgroundColor: (state as { hovered?: boolean }).hovered ? c.surface2 : "transparent" })}>
        <Text style={{ color: c.foreground, fontSize: size, fontWeight: "500" }}>{tr(h.retry ? "needsYou.rowChips.retry" : "app.toastStore.open")}</Text>
      </Pressable>}
    </View>;
  }
  // Until the line is measured, the per-layout cap; then what really fits. Read is always on the line (its width is
  // reserved first), so every option's whole label and consequence is one step away whatever the row shows.
  const discLine = height - 8, disc = scaleSize(discLine, ratio);
  // A conservative average glyph width, so a label promised 24 characters really shows them.
  const charPx = scaleSize(size, ratio) * 0.64;
  const chrome = 3 + disc + 5 + (touch ? 12 : 9) + 2;
  const readPx = (touch ? 12 : 9) * 2 + size + 5 + 4 * charPx;
  // Until the line is measured nothing is drawn in it (an estimate would be drawn invisible, then redrawn): the line
  // keeps one chip's height, so the row doesn't jump when the chips arrive.
  const fitted = width > 0
    ? fitChips(r.chips, width, { charPx, chrome, recChrome: chrome + 5 + (size - 1), gap, maxLabel: Math.max(CHIP_LABEL_MAX[layout] * (touch ? 1.4 : 1), 24 * charPx), floorChars: 24, readPx, readMorePx: 3.5 * charPx, lines: 2, tall: touch })
    : [];
  // `picked`: a chip whose card says more opens it with that option picked, so the next press is Send. What was written there stays.
  const read = (picked?: string) => {
    // The chat that shows this card already, in sight, takes the pick there: never a second card beside it.
    if (picked && r.target.kind === "question") { const key = questionDraftKey(r.target.workspaceId, r.target.questionId); setDraft(key, { choice: picked }); if (showAsk(key)) return; }
    if (peekOpen && r.target.kind === "question") peekOpen(questionPeekId(r.target.workspaceId, r.target.questionId), anchor ?? (() => null));
    else onChip(s, READ);
  };
  // Chips are drawn only at a measured fit, so a quick click never lands on a chip that moves when a better fit
  // replaces it (a click aimed at C once opened Read).
  const measured = width > 0;
  const wraps = fitted.some(f => f.brk); let secondLine = false;
  const elsOf = (i: number) => { let e = els.current.get(i); if (!e) { e = { row: { current: null }, text: { current: null } }; els.current.set(i, e); } return e; };
  return <View {...pointer} onLayout={e => { const w = Math.round(e.nativeEvent.layout.width); lineWidth[layout] = w; if (w !== width) setWidth(w); lineH.current = Math.round(e.nativeEvent.layout.height); }}
    style={{ marginTop: top, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: gap, rowGap: rowGap / 2, // the break spacer adds a second gap: lines sit rowGap apart
 minHeight: height, minWidth: 0, alignSelf: "stretch", ...(fresh ? { opacity: 0.55 } : {}) }}>
    {fitted.flatMap((f, i) => {
      const { chip, max, brk, whole, tall } = f, acts = chipActs(f);
      if (brk) secondLine = true;
      const chipSlop = !wraps ? slop : secondLine ? { ...slop, top: rowGap / 2 } : { ...slop, bottom: rowGap / 2 };
      const spoken = chipSpoken(acts ? chip : READ, r.target, tr);
      const action = chip.kind === "done" || chip.kind === "signoff" || chip.kind === "send";
      const link = chip.kind === "openpr";
      // Read is never a choice: no pill, muted words like a link, and a little room before it, so "A", "B" and Read
      // can't read as three options. Its target keeps the line's height (32 px plus slop on a phone: 44 pt).
      const reads = chip.kind === "read";
      const quiet = link || reads;
      const own = chip.kind === "pick" ? elsOf(i) : null;
      const el = <Pressable key={i} ref={own ? ((n: unknown) => { own.row.current = n; }) as never : undefined} {...(own ? { dataSet: { followChip: "" } } as object : {})} accessibilityRole={link ? "link" : "button"} accessibilityLabel={spoken} hitSlop={chipSlop}
        onPress={e => { const d = (e?.nativeEvent as { detail?: number } | undefined)?.detail; if ((d && d > 1) || !measured) return; if (chip.kind === "read" || !acts) { if (r.target.kind === "question") draftUnsent(r.target.workspaceId, r.target.questionId); read(chip.kind === "pick" ? chip.letter : undefined); return; } if (fresh) return; onChip(s, chip, e); }}
        style={state => ({ ...chipRing((state as { focused?: boolean }).focused, c), flexDirection: "row", alignItems: "center", gap: 5, ...(tall ? { minHeight: height, width: "100%" as const, paddingVertical: 5 } : { height }), flexShrink: 0, ...(max && !whole ? { maxWidth: max } : {}), // a-whole-label-is-never-capped
          paddingLeft: chip.kind === "pick" ? 3 : quiet ? 4 : touch ? 12 : 9, paddingRight: quiet ? 4 : touch ? 12 : 9, ...(reads ? { marginLeft: touch ? 2 : 4 } : {}), borderRadius: height / 2,
          // A link out is navigation, not an answer: no pill, like the Needs-you card's quiet external-link icon.
          borderWidth: quiet ? 0 : 1, borderColor: withAlpha(c.foreground, chip.kind !== "pick" ? 0.28 : chip.recommended ? 0.5 : chip.light ? 0.14 : 0.28),
          // Read gets no fill on hover or press: a filled capsule would make it a third option. Its words darken instead.
          backgroundColor: reads ? "transparent" : state.pressed ? c.surface2 : (state as { hovered?: boolean }).hovered ? c.surface1 : "transparent" })}>
        {chip.kind === "pick" ? <>
          {/* The letter in a disc, the same on every option; the recommended one's disc is a step stronger, its pill
              border too, and it says so in words. Never coloured: it informs, it isn't the loudest thing on the row. */}
          {/* One text, no box around it: the disc is the text's own fill (overflow hidden rounds it on iOS too). flexShrink 0:
              a cut label must never squeeze the disc (a Text shrinks where a View didn't). */}
          <Text style={{ flexShrink: 0, width: disc, height: disc, lineHeight: discLine, borderRadius: disc / 2, overflow: "hidden", textAlign: "center",
            backgroundColor: chip.recommended ? withAlpha(c.foreground, 0.14) : c.surface2, color: c.foreground, fontSize: size - 1, fontWeight: "600" }}>{chip.letter}</Text>
          <OptionLabel plain markdown={c} textRef={(n: unknown) => { own!.text.current = n; }} numberOfLines={!tall ? 1 : whole ? undefined /* a third line shows, never a cut one */ : 2} style={{ ...(tall ? { flex: 1 } : { flexShrink: 1 }), minWidth: 0, color: chip.light ? c.foregroundMuted : c.foreground, fontSize: size }}>{chip.label}</OptionLabel>
          {/* The card's own mark (a thumb, as in "Recommended"): one vocabulary on both, never a colour. */}
          {/* flexShrink 0: a cut label must not squeeze the thumb. */}
          {chip.recommended && <View style={{ flexShrink: 0 }}><Icon name="ThumbsUp" size={size - 1} color={c.foregroundMuted} /></View>}
        </>
          // Read: the whole question, a step away. Quiet (it reads, it doesn't answer); "+N" counts the options not on the row.
          : chip.kind === "read" ? <>
            <Icon name="FileText" size={size} color={c.foregroundMuted} />
            <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: size, textDecorationLine: "underline", textDecorationColor: withAlpha(c.foregroundMuted, 0.5) } as never}>{chip.hidden ? tr("needsYou.rowChips.openAll", { detail: chip.hidden + r.chips.filter(x => x.kind === "pick").length - chip.hidden }) : tr("needsYou.rowChips.open")}</Text>
          </>
          : <>
            <Icon name={chip.kind === "done" ? "Check" : chip.kind === "signoff" ? "CheckCheck" : chip.kind === "send" ? "Send" : "ExternalLink"} size={size} color={action ? c.foreground : c.foregroundMuted} />
            <Text numberOfLines={1} style={{ color: link ? c.foregroundMuted : c.foreground, fontSize: size, fontWeight: action ? "500" : "400" }}>{chip.kind === "done" ? tr("needsYou.rowChips.done") : chip.kind === "signoff" ? READ_WORD : chip.label}</Text>
          </>}
      </Pressable>;
      // A wrapped line starts where the fit says (the last option keeps Read company), not where flex happens to break.
      const card = own && chip.kind === "pick" && hover && !touch ? <ChipCard key={`card${i}`} chip={chip} els={own} beside={anchor ? besideRef.current : undefined} theme={theme} /> : null;
      // The row's PR chip previews its PR on hover (invariant 461); its press opens the PR's page (onChip, pressLink).
      const shown = chip.kind === "openpr" ? <PrHover key={i} url={chip.url} browser={() => openLinkQuietly(chip.url, { workspaceId: s.workspaceId })} style={{ flexShrink: 0, ...(max && !whole ? { maxWidth: max } : {}) }}>{el}</PrHover> : el;
      return [...(brk ? [<View key={`brk${i}`} style={{ flexBasis: "100%", height: 0 }} />] : []), shown, ...(card ? [card] : [])];
    })}
  </View>;
});

/**
 * Where a question row's peek and Read find the card: the open question in the list Home already holds, so opening it
 * reads nothing (the list carries open questions whole, background and links included: shared/list.ts).
 */
export function livePeekQuestion(live: LiveStore, assistant: () => Parameters<typeof assistantAsksWorkspace>[0]): PeekQuestion {
  return (workspaceId, questionId) => {
    const w = workspaceId === ASSISTANT_KEY ? assistantAsksWorkspace(assistant()) : live.get(workspaceId) as ListWorkspace | undefined;
    const question = w?.questions.find(q => q.id === questionId);
    return w && question ? { workspace: w, question } : null;
  };
}
