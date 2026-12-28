import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { usePrRpc } from "./prs-fleet";
import { Pressable, Text } from "./text";
import { bottomInset, Button, errorText, focusRing, IconButton, isMac, submitHint, SubmitScope, text, useTopInset } from "./kit";
import { withAlpha, type Colors } from "./theme";
import { KeyboardRoom, ScrollView } from "./keyboard";
import { Layer } from "./layer";
import { STABLE_GUTTER } from "./scroll-gutter";
import { DictatedField } from "./dictation";
import { useText } from "./i18n";
import { keptKeys, readKept, useKept, writeKept } from "./kept";
import { MONO, type DetailCtx } from "./pr-code";
import { undoable, type useReview } from "./pr-review";
import { RichText } from "./rich-text";
import { askLine, useThreadKeys } from "./thread-keys";
import { pushToast } from "./toast-store";
import type { LineWriting } from "./line-press";
import { offHead, patchAllKey } from "./pr-files-all";
import { prPatchRpc } from "../shared/contracts";
import { ALL_PATCH_LINES } from "../shared/diff-rows";
import { asThread, BOX, codeFor, growLines, isMine, movedLines, NOTE, splitSuggestion, withSuggestion } from "../shared/line-notes";
import { fileName, isMe, patchLines, reviewerName, type PatchLine, type PrPatch, type ReviewThread } from "../shared/pr-inbox";
import type { CodeLine, ReviewView } from "../shared/pr-review";
import type { PrSubject } from "../shared/pr-subject";

/**
 * What the developer writes on lines of code (invariant 1465.6), the same in a review session and on a PR's own page: the
 * box under its lines (a sheet on a phone), the comment that waits there for the review, a reply that waits under its
 * thread, and what they wrote on the last review. All of it is the worker's unsent review; only the open box is this page's.
 */
type Act = ReturnType<typeof useReview>["act"];
type Mine = ReviewView["comments"][number]; type OnLines = Mine & { line: CodeLine };
/** The open box: on which lines, and the comment it edits. That one's lines are the comment's own, wherever a push takes them, until the developer chose others here (`own`). */
type Box = { line: CodeLine; id?: string; own?: boolean };
/** What is typed in one. `code`: the lines as they should be; null: no change is suggested. */
type Draft = { words: string; code: string | null };
const EMPTY: Draft = { words: "", code: null };
const WEB = Platform.OS === "web";
const draftKey = (k: string, b: Box) => b.id ? `pr-review:edit-line:${b.id}` : `pr-review:${k}:line:${b.line.path}|${b.line.side}|${b.line.line}`;
const typedIn = (k: string, b: Box | null) => { const d = b && readKept<Draft | null>(draftKey(k, b), null); return !!d && (!!d.words.trim() || d.code !== null); };
/**
 * What the developer is writing on this PR's code or in its threads, whether it is drawn now or not: where, and the words
 * nobody has yet. A letter pressed beside it is no key, and no verdict goes out past those words unasked.
 */
export function openBox(k: string, comments: readonly Mine[]): { at: string; words: string } | null {
  const b = readKept<Box | null>(`pr-review:${k}:line-box`, null), pre = `prs:${k}:`, out: { at: string; words: string }[] = [];
  if (b && (!b.id || comments.some(c => c.id === b.id))) out.push({ at: b.id ? NOTE + b.id : BOX, words: typedIn(k, b) || b.own ? JSON.stringify([b.line, readKept(draftKey(k, b), EMPTY)]) : "" });
  for (const c of comments) if (c.reply && readKept(editing(c.id), false)) { const w = readKept(`pr-review:edit:${c.id}`, c.body); out.push({ at: c.reply, words: w === c.body ? "" : w || " " }); }
  for (const x of keptKeys(pre)) { const m = /^(.*):(line-)?replying$/.exec(x.slice(pre.length)); if (m && readKept(x, false)) out.push({ at: m[1]!, words: readKept(`${pre}${m[1]}:${m[2] ?? ""}reply`, "").trim() }); }
  return out.find(x => x.words) ?? out[0] ?? null;
}
let told = "";
/** A verdict with words still in an open box: the first press goes to them and says so, the next one leaves them here. */
export function unadded(k: string, comments: readonly Mine[], tr: ReturnType<typeof useText>): boolean {
  const w = openBox(k, comments), now = w?.words ? [k, w.at, w.words].join() : ""; if (!w || !now || now === told) return false;
  told = now; askLine(k, w.at, true); pushToast("info", tr("prs.lines.unadded")); return true;
}
const editing = (id: string) => `pr-review:editing:${id}`;
type Key = { key: string; metaKey: boolean; ctrlKey: boolean; preventDefault(): void };
type Keys = { addEventListener(t: "keydown", f: (e: Key) => void): void; removeEventListener(t: "keydown", f: (e: Key) => void): void };
type Dom = { style: { scrollMarginBottom: string }; getBoundingClientRect(): { top: number; bottom: number }; scrollIntoView(o: object): void };
const web = globalThis as unknown as { innerHeight: number; document: { querySelectorAll(q: string): ArrayLike<Dom> }; visualViewport?: { addEventListener(t: "resize", f: () => void): void; removeEventListener(t: "resize", f: () => void): void } };

/** Everything written on this PR's lines. `files`: its changed files, null while not all are read. */
export function useLineNotes({ ctx, s, review, act, files, open: may }: { ctx: DetailCtx; s: PrSubject; review: ReviewView | undefined; act: Act; files: ReadonlySet<string> | null; /** The PR takes reviews. */ open: boolean }) {
  const { compact } = ctx, on = may && !!review?.onCode, tr = useText();
  const client = useQueryClient(), read = usePrRpc(prPatchRpc);
  const [box, setBox] = useKept<Box | null>(`pr-review:${s.key}:line-box`, null);
  /** A comment whose lines are gone, waiting for the press that says where it belongs now. */
  const [placing, setPlacing] = useState<string | null>(null);
  const [gone, setGone] = useState<Record<string, string>>({});
  /** Which commit a file's lines on screen are of. */
  const headOf = (path: string) => client.getQueryData<PrPatch>(patchAllKey(s, path))?.head ?? s.headSha;
  const [again, setAgain] = useState(0), alive = useRef(true); useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const notes = useMemo(() => on ? review!.comments.filter((c): c is OnLines => !!c.line) : [], [on, review]);
  // After a push each moves with its lines, as soon as the new diff says where they are. One that can't be told waits.
  const lost = (id: string) => gone[id] === s.headSha;
  const lineOf = (b: Box): CodeLine => b.id && !b.own ? notes.find(n => n.id === b.id)?.line ?? b.line : b.line;
  const asked = useRef(new Set<string>());
  useEffect(() => {
    if (!on) return;
    for (const b of [...notes.map(n => ({ id: n.id, line: n.line })), ...box && (!box.id || box.own) ? [{ id: BOX, line: box.line }] : []]) {
      const once = `${b.id} ${s.headSha}`; if (b.line.head === s.headSha || lost(b.id) || asked.current.has(once)) continue;
      asked.current.add(once);
      void (async () => {
        const there = !files || files.has(b.line.path);
        const had = client.getQueryData<PrPatch>(patchAllKey(s, b.line.path));
        const p = there ? await client.fetchQuery<PrPatch>({ queryKey: patchAllKey(s, b.line.path), staleTime: had && offHead(had, s) ? 0 : 3600_000, queryFn: async () => { const { also: _, ...one } = await read({ key: s.key, path: b.line.path }); if (one.error) throw new Error(one.error); return one; } }) : null;
        // GitHub still shows another commit's diff: its numbers would be the wrong ones.
        if (p && offHead(p, s)) throw new Error("not this commit's");
        asked.current.delete(once);
        const to = p?.patch ? movedLines(b.line, patchLines(p.patch, p.open ? Infinity : ALL_PATCH_LINES), s.headSha) : null;
        if (!to) { setGone(g => ({ ...g, [b.id]: s.headSha })); return; }
        // Only where it is: its words may be newer elsewhere.
        if (b.id !== BOX) { const { head: _, ...line } = to; await act({ op: "edit", id: b.id, line }); return; }
        const now = readKept<Box | null>(`pr-review:${s.key}:line-box`, null); if (now?.line === b.line) carry(now, { ...now, line: to });
      })().catch(() => { asked.current.delete(once); setTimeout(() => { if (alive.current) setAgain(n => n + 1); }, 5000); });
    }
  }, [on, notes, box, s.headSha, files, again]); // eslint-disable-line react-hooks/exhaustive-deps
  const inFiles = (l: CodeLine) => !files || files.has(l.path);
  const threads = useMemo(() => [
    ...notes.filter(n => inFiles(n.line)).map(n => asThread(NOTE + n.id, n.line, n.body, n.at, n.line.head !== s.headSha && lost(n.id))),
    ...on && box && !box.id && !compact ? [asThread(BOX, box.line, "\n\n\n\n", Infinity, lost(BOX))] : [],
  ], [notes, box, gone, files, compact, s.headSha]); // eslint-disable-line react-hooks/exhaustive-deps

  const tell = (e: unknown) => pushToast("error", tr("prs.lines.failed", { error: errorText(e) }));
  const linesOf = (path: string): PatchLine[] => { const p = client.getQueryData<PrPatch>(patchAllKey(s, path)); return p?.patch ? patchLines(p.patch, p.open ? Infinity : ALL_PATCH_LINES) : []; };
  /** The box goes to other lines with its words and its suggested change. Words that wait there already are kept with them. */
  const carry = (was: Box, to: Box) => {
    const from = draftKey(s.key, was), key = draftKey(s.key, to), kept = readKept(from, EMPTY), note = kept === EMPTY && was.id ? notes.find(n => n.id === was.id) : null, d = note ? splitSuggestion(note.body) : kept;
    const there = key === from ? EMPTY : readKept(key, EMPTY); setBox(to);
    if (there.code !== null && d.code !== null) return;
    if (key !== from) writeKept(from, EMPTY, EMPTY);
    const next: Draft = { words: [d.words, there.words].filter(w => w.trim()).join("\n\n"), code: d.code === null ? there.code : codeFor(d.code, lineOf(was).code, to.line.code) };
    writeKept<Draft>(key, next.words || next.code !== null ? next : EMPTY, EMPTY);
  };
  const writing = useRef<LineWriting>(null as never);
  writing.current = {
    on: box && lineOf(box), far: () => pushToast("info", tr("prs.lines.far")),
    close: () => { if (placing) { setPlacing(null); return true; } if (!box) return false; setBox(null); return true; },
    open: (p, move) => {
      const n = notes.find(x => x.id === placing);
      if (n) { setPlacing(null); void act({ op: "edit", id: n.id, line: p, head: headOf(p.path) }).catch(tell); return; }
      const line = { ...p, head: headOf(p.path) };
      if (!typedIn(s.key, box)) setBox({ line });
      else if (move) carry(box!, { ...box!, line, own: true }); // words wait in a box: a stray press on the code doesn't move it
    },
  };
  const [press] = useState<LineWriting>(() => ({ get on() { return writing.current.on; }, far: () => writing.current.far(), close: () => writing.current.close(), open: (p, m) => writing.current.open(p, m) }));
  const boxed = (at: Box) => { const b = { ...at, line: lineOf(at) }, key = draftKey(s.key, b); return <LineBox key={key} ctx={ctx} k={s.key} box={b} act={act} note={notes.find(n => n.id === b.id)} lost={lost(b.id && !b.own ? b.id : BOX) && b.line.head !== s.headSha}
    onClose={() => setBox(now => now && draftKey(s.key, now) !== key ? now : null)}
    grow={by => { const p = growLines(b.line, linesOf(b.line.path), by); return p && (() => carry(b, { ...b, own: true, line: { ...p, head: headOf(p.path) } })); }} />; };
  const card = (n: OnLines) => <NoteCard key={n.id} ctx={ctx} n={n} act={act} lost={n.line.head !== s.headSha && lost(n.id)} placing={placing === n.id} onPlace={inFiles(n.line) || files?.size ? () => setPlacing(p => p === n.id ? null : n.id) : null} onEdit={() => setBox({ line: n.line, id: n.id })} />;
  const strays = notes.filter(n => !inFiles(n.line));
  return {
    /** Null: this PR takes no comments on lines here. */ press: on ? press : null, threads,
    /** Draws one of `threads`. */ draw: (t: ReviewThread): ReactNode => {
      const id = t.id === BOX ? undefined : t.id.slice(NOTE.length);
      if (box && !compact && box.id === id) return <View nativeID={`follow-up-line-${t.id}`}>{boxed(box)}</View>;
      const n = notes.find(x => x.id === id); return n ? card(n) : null;
    },
    /** Replies that wait for the review, for a thread's card. */ replies: on ? { act, of: (thread: string) => review!.comments.filter(c => c.reply === thread) } : null,
    /** What stands on no line: comments on files that left the PR, and a phone's box. */
    rest: on ? <>
      {strays.length > 0 && <View style={{ gap: 8 }}><Text style={{ color: ctx.theme.colors.foregroundMuted, fontSize: 12.5 }}>{tr("prs.lines.noFile")}</Text>{strays.map(card)}</View>}
      {/* The code stays in view over it; a press there puts the box away with its words. */}
      {box && compact && <Layer animationType="none" onRequestClose={() => setBox(null)}><KeyboardRoom compact theme={ctx.theme}><Above onPress={() => setBox(null)} />{boxed(box)}</KeyboardRoom></Layer>}
    </> : null,
  };
}

/** Over a phone's box: the code, and a press puts the box away. On a small phone with its keyboard up the box gives way, never this. */
function Above({ onPress }: { onPress: () => void }) {
  const inset = useTopInset(), tr = useText();
  return <Pressable accessibilityRole="button" accessibilityLabel={tr("common.close")} onPress={onPress} style={{ flex: 1, minHeight: inset + 72 }}></Pressable>;
}
/** "Lines 8–10", or one. */
const LinesOf = ({ c, l, size = 12.5 }: { c: Colors; l: Pick<CodeLine, "line" | "from">; size?: number }) => { const tr = useText(); return <Text style={{ flexShrink: 0, color: c.foreground, fontSize: size, fontWeight: "600" }}>{l.from && l.from < l.line ? tr("prs.files.onLines", { from: l.from, to: l.line }) : tr("prs.files.onLine", { line: l.line })}</Text>; };
/** A few lines of code, without the indent they share. `add`, `del`: as they would be, and as they are. */
function Code({ c, lines, kind }: { c: Colors; lines: readonly string[]; kind?: "add" | "del" }) {
  const tone = kind === "add" ? c.statusSuccess : kind === "del" ? c.statusDanger : c.foregroundMuted;
  const cut = Math.min(...lines.filter(l => l.trim()).map(l => l.length - l.trimStart().length), 40);
  return <View style={{ paddingVertical: 3, backgroundColor: withAlpha(tone, 0.14) }}>{lines.map((l, i) => <View key={i} style={{ flexDirection: "row", paddingHorizontal: 10 }}>
    {kind && <Text style={{ width: 14, fontFamily: MONO, fontSize: 12, lineHeight: 18, color: tone }}>{kind === "add" ? "+" : "−"}</Text>}
    <Text style={{ flex: 1, minWidth: 0, fontFamily: MONO, fontSize: 12, lineHeight: 18, color: c.foreground, ...(WEB ? { whiteSpace: "pre-wrap", overflowWrap: "anywhere", tabSize: 4 } as object : {}) }}>{l.slice(cut) || " "}</Text>
  </View>)}</View>;
}
const TextButton = ({ c, title, onPress }: { c: Colors; title: string; onPress: () => void }) => <Pressable accessibilityRole="button" hitSlop={10} onPress={onPress} style={x => ({ ...focusRing((x as { focused?: boolean }).focused, c, true), borderRadius: 4 })}><Text style={{ color: c.foregroundMuted, fontSize: 12.5, textDecorationLine: "underline" }}>{title}</Text></Pressable>;
/** Under words that wait for the review: that they do, and what can still be done with them. */
function Waits({ c, warn, children }: { c: Colors; warn?: string; children: ReactNode }) {
  const tr = useText();
  return <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}><Icon name={warn ? "CircleAlert" : "Clock"} size={12} color={c.statusWarning} /><Text style={{ color: c.statusWarning, fontSize: 12.5, fontWeight: "600" }}>{warn ?? tr("prs.lines.goesOut")}</Text></View>{children}
  </View>;
}
const waiting = (c: Colors) => ({ borderWidth: 1, borderStyle: "dashed", borderColor: withAlpha(c.statusWarning, 0.7), borderRadius: 8, backgroundColor: c.surface0 }) as const;
/** Deletes a comment; its toast puts it back. */
const drop = (act: Act, n: Mine, tr: ReturnType<typeof useText>) => void act({ op: "remove", id: n.id }).then(() => undoable(act, n, tr), e => pushToast("error", errorText(e)));

/** The developer's own comment, under its lines until the review takes it along. */
function NoteCard({ ctx, n, act, lost, placing, onPlace, onEdit }: { ctx: DetailCtx; n: OnLines; act: Act; lost: boolean; placing: boolean; onPlace: (() => void) | null; onEdit: () => void }) {
  const { theme, compact } = ctx, c = theme.colors, tr = useText(), { words, code } = splitSuggestion(n.body), l = n.line;
  const keys = useThreadKeys(NOTE + n.id, "", c.accent, { reply: onEdit, flip: null });
  return <View {...keys} nativeID={`follow-up-line-${NOTE}${n.id}`} style={{ ...waiting(c), overflow: "hidden" }}>
    {lost && <><Text style={{ paddingHorizontal: 12, paddingVertical: 6, color: c.foregroundMuted, fontSize: 12.5 }}>{l.from ? tr("prs.files.wasLines", { from: l.from, to: l.line }) : tr("prs.files.wasLine", { line: l.line })}</Text>{l.code.length > 0 && <Code c={c} lines={l.code} />}</>}
    <View style={{ padding: 12, gap: 8 }}>
      {!lost && l.from ? <LinesOf c={c} l={l} /> : null}
      {!!n.byName && <Text style={text(c, compact).meta}>{n.byName}</Text>}
      {!!words && <RichText reading={c} style={text(c, compact).reading}>{words}</RichText>}
      {code !== null && <Suggested c={c} was={l.code} now={code} />}
      <Waits c={c} {...(lost ? { warn: tr(placing ? "prs.lines.pressOne" : "prs.lines.notSent") } : {})}>
        {lost && onPlace && <TextButton c={c} title={tr(placing ? "prs.lines.cancel" : "prs.lines.elsewhere")} onPress={onPlace} />}
        {!lost && <TextButton c={c} title={tr("prs.lines.edit")} onPress={onEdit} />}
        <TextButton c={c} title={tr("prs.lines.delete")} onPress={() => drop(act, n, tr)} />
      </Waits>
    </View>
  </View>;
}
function Suggested({ c, was, now }: { c: Colors; was: readonly string[]; now: string }) {
  const tr = useText();
  return <View style={{ borderWidth: 1, borderColor: c.border, borderRadius: 6, overflow: "hidden" }}>
    <Text style={{ paddingHorizontal: 10, paddingVertical: 4, fontSize: 12, fontWeight: "600", color: c.foregroundMuted, backgroundColor: c.surface1 }}>{tr("prs.lines.suggested")}</Text>
    <Code c={c} lines={was} kind="del" />{now !== "" && <Code c={c} lines={now.split("\n")} kind="add" />}
  </View>;
}
/** A reply that waits for the review, under the thread it answers. */
export function WaitingReply({ ctx, n, act }: { ctx: DetailCtx; n: Mine; act: Act }) {
  const { theme, compact } = ctx, c = theme.colors, tr = useText();
  const [kept, setWords] = useKept<string | null>(`pr-review:edit:${n.id}`, null), [open, setOpen] = useKept(editing(n.id), false), [busy, setBusy] = useState(false), words = kept ?? n.body;
  const done = () => { setWords(null); setOpen(false); };
  const save = () => { if (!words.trim() || busy) return; setBusy(true); void act({ op: "edit", id: n.id, body: words.trim() }).then(done, e => pushToast("error", tr("prs.lines.failed", { error: errorText(e) }))).finally(() => setBusy(false)); };
  if (open) return <SubmitScope enabled={!!words.trim() && !busy} onSubmit={save} compact={compact} style={{ gap: 8 }}>
    <LineField ctx={ctx} value={words} busy={busy} onChange={setWords} placeholder={tr("prs.session.ask.comment")} onEscape={() => setOpen(false)} />
    <Foot ctx={ctx} title={tr("prs.lines.save")} off={!words.trim()} busy={busy} onCancel={done} onGo={save} />
  </SubmitScope>;
  return <View style={{ ...waiting(c), padding: 10, gap: 6 }}><RichText reading={c} style={text(c, compact).reading}>{n.body}</RichText>
    <Waits c={c}><TextButton c={c} title={tr("prs.lines.edit")} onPress={() => setOpen(true)} /><TextButton c={c} title={tr("prs.lines.delete")} onPress={() => drop(act, n, tr)} /></Waits></View>;
}

function LineField({ ctx: { theme, compact }, value, onChange, placeholder, onEscape, code, busy, autoFocus = true }: { ctx: DetailCtx; /** What is typed now would go away with what is being kept. */ busy: boolean; autoFocus?: boolean; value: string; onChange: (v: string) => void; placeholder: string; onEscape: () => void; code?: boolean }) {
  const c = theme.colors;
  return <DictatedField theme={theme} compact={compact} multiline editable={!busy} autoFocus={autoFocus} nativeID={code ? "follow-up-line-code" : undefined} spellCheck={!code} value={value} onChangeText={onChange} placeholder={[placeholder]} accessibilityLabel={placeholder} onKeyPress={e => { if (e.nativeEvent.key === "Escape") onEscape(); }}
    style={{ minHeight: 72, ...(code ? { height: 20 + 20 * Math.min(16, Math.max(2, value.split("\n").length)) } : {}), borderWidth: 1, borderColor: c.border, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 8, color: c.foreground, backgroundColor: c.surface0, fontSize: compact ? 16 : code ? 12.5 : 14, lineHeight: 20, textAlignVertical: "top", ...(code ? { fontFamily: MONO } : {}) }} />;
}
/** The buttons under words that will wait for the review. */
export function Foot({ ctx: { theme, compact }, title, off, busy, onCancel, onGo }: { ctx: DetailCtx; title: string; off: boolean; busy: boolean; onCancel: () => void; onGo: () => void }) {
  const tr = useText();
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><Text style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: 12.5 }}>{tr("prs.lines.goesOut")}</Text>
    <Button theme={theme} compact={compact} kind="ghost" title={tr("prs.lines.cancel")} disabled={busy} onPress={onCancel} />
    <Button theme={theme} compact={compact} kind="primary" title={title} shortcut loading={busy} disabled={off || busy} onPress={onGo} /></View>;
}

/** Writing on lines. Esc puts it away with its words, which are there again on the same line; Cancel forgets them. */
function LineBox({ ctx, k, box, act, note, lost, onClose, grow }: { ctx: DetailCtx; k: string; box: Box; act: Act; note?: Mine; lost: boolean; onClose: () => void; grow: (by: 1 | -1) => (() => void) | null }) {
  const { theme, compact } = ctx, c = theme.colors, tr = useText(), l = box.line, was = l.code.join("\n");
  const [first] = useState<Draft>(() => note ? splitSuggestion(note.body) : EMPTY);
  const [kept, setD] = useKept<Draft>(draftKey(k, box), EMPTY), d = kept === EMPTY ? first : kept, [busy, setBusy] = useState(false);
  const off = lost || (d.code === null ? !d.words.trim() : d.code === was && !d.words.trim());
  const cancel = () => { setD(EMPTY); onClose(); };
  const go = () => {
    if (off || busy) return; setBusy(true);
    const { head, ...line } = l, body = d.code === null || d.code === was ? d.words.trim() : withSuggestion(d.words, d.code);
    void act(box.id ? { op: "edit", id: box.id, body, ...(box.own ? { line, head } : {}) } : { op: "add", line, head, body }).then(cancel, e => { setBusy(false); pushToast("error", tr("prs.lines.failed", { error: errorText(e) })); });
  };
  // Only the code as it is now can be replaced, and only where all of it was kept.
  const may = l.side === "new" && !lost && l.code.every(x => x.length < 2000), flip = () => { if (may) setD({ ...d, code: d.code === null ? was : null }); };
  const at = useRef<View>(null), [covered, setCovered] = useState(!WEB);
  // Heard on the page's own element: a text field keeps its keys from the views around it.
  const flipNow = useRef(flip); flipNow.current = flip;
  useEffect(() => {
    const me = at.current as unknown as Keys | null; if (!WEB || !me) return;
    const hear = (e: Key) => { if (e.key.toLowerCase() === "g" && (isMac() ? e.metaKey : e.ctrlKey)) { e.preventDefault(); flipNow.current(); } };
    me.addEventListener("keydown", hear); return () => me.removeEventListener("keydown", hear);
  }, []);
  // Opened near the screen's end it comes up whole. A phone's box covers the page: its lines go right above it, and are repeated in it only when they can't.
  useEffect(() => {
    if (!WEB) return;
    const me = at.current as unknown as Dom | null; if (!compact) { me?.scrollIntoView({ block: "nearest" }); return; }
    const look = () => {
      const on = web.document.querySelectorAll("[data-ln][data-on]"), last = on[on.length - 1], box = me && web.document.querySelectorAll('[data-testid="follow-up-line-box"]')[0]; if (!last || !box) { setCovered(true); return; }
      last.style.scrollMarginBottom = `${web.innerHeight - box.getBoundingClientRect().top + 12}px`; last.scrollIntoView({ block: "end" }); last.style.scrollMarginBottom = "";
      const r = last.getBoundingClientRect(); setCovered(r.bottom > box.getBoundingClientRect().top || r.top < 60);
    };
    const up = setTimeout(look, 320); web.visualViewport?.addEventListener("resize", look); return () => { clearTimeout(up); web.visualViewport?.removeEventListener("resize", look); };
  }, [compact, l.line]);
  const less = compact ? grow(-1) : null, more = compact ? grow(1) : null;
  const body = <View ref={at} collapsable={false} style={{ gap: 8, scrollMarginTop: 130, scrollMarginBottom: 72 } as object}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: compact ? 0 : 6 }}>
      <LinesOf c={c} l={l} size={compact ? 14 : 12.5} />
      {compact && <><IconButton theme={theme} compact icon="Minus" label={tr("prs.lines.less")} disabled={!less} onPress={() => less?.()} /><IconButton theme={theme} compact icon="Plus" label={tr("prs.lines.more")} disabled={!more} onPress={() => more?.()} /></>}
      <View style={{ flex: 1 }} />
      {may && <Button theme={theme} compact={compact} kind="ghost" icon={compact ? undefined : "PenLine"} title={tr(d.code === null ? "prs.lines.suggest" : "prs.lines.justComment")} keyHint={submitHint().replace("↵", "G")} onPress={flip} />}
    </View>
    {lost && <Text style={{ color: c.statusWarning, fontSize: 12.5 }}>{tr("prs.files.codeGone")}</Text>}
    {(lost || compact && covered && d.code === null) && l.code.length > 0 && <View style={{ borderRadius: 6, overflow: "hidden" }}><Code c={c} lines={l.code} /></View>}
    {d.code !== null && <View style={{ gap: 4 }}><Text style={{ color: c.foregroundMuted, fontSize: 12.5 }}>{tr("prs.lines.shouldBe")}</Text><LineField ctx={ctx} busy={busy} code value={d.code} onChange={code => setD({ ...d, code })} placeholder={tr("prs.lines.nothing")} onEscape={onClose} /></View>}
    <LineField key={d.code === null ? "a" : "b"} autoFocus={d.code === null} ctx={ctx} busy={busy} value={d.words} onChange={words => setD({ ...d, words })} placeholder={tr(d.code === null ? "prs.session.ask.comment" : "prs.lines.why")} onEscape={onClose} />
  </View>;
  const foot = <Foot ctx={ctx} title={tr(box.id ? "prs.lines.save" : "prs.lines.add")} off={off} busy={busy} onCancel={cancel} onGo={go} />;
  const scope = (inner: ReactNode) => <SubmitScope enabled={!off && !busy} onSubmit={go} compact={compact} style={{ gap: 8, ...(compact ? { flexShrink: 1, minHeight: 0 } : {}) }}>{inner}</SubmitScope>;
  if (compact) return <View testID="follow-up-line-box" style={{ flexShrink: 1, minHeight: 0, paddingHorizontal: 16, paddingTop: 8, borderTopWidth: 1, borderTopColor: c.border, backgroundColor: c.surface0, ...bottomInset(true) }}>{scope(<><ScrollView style={[STABLE_GUTTER, { maxHeight: 360, flexShrink: 1 }]} contentContainerStyle={{ padding: 3 }} keyboardShouldPersistTaps="handled">{body}</ScrollView>{foot}</>)}</View>;
  return <View testID="follow-up-line-box" style={{ padding: 12, borderWidth: 1, borderColor: c.accent, borderRadius: 8, backgroundColor: c.surface0 }}>{scope(<>{body}{foot}</>)}</View>;
}

/** What the developer wrote on this PR's code before: which got an answer, and whether its lines are still the same. */
export function LastTime({ ctx, s, threads }: { ctx: DetailCtx; s: PrSubject; threads: readonly ReviewThread[] }) {
  const c = ctx.theme.colors, { compact } = ctx, tr = useText(), me = s.me ?? [], own = (login: string) => isMe(login, me);
  const mine = threads.filter(t => !isMine(t) && t.comments[0] && own(t.comments[0].author)); if (!mine.length) return null;
  return <View testID="follow-up-pr-last-time" style={{ borderWidth: 1, borderColor: c.border, borderRadius: 8, overflow: "hidden" }}>
    <Text accessibilityRole="header" style={{ paddingHorizontal: 12, paddingVertical: 8, backgroundColor: c.surface1, color: c.foreground, fontSize: 13, fontWeight: "600" }}>{tr("prs.lines.lastTime")}</Text>
    {mine.map(t => {
      const last = t.comments[t.comments.length - 1]!, answer = own(last.author) ? null : last;
      const state = t.resolved ? tr("prs.files.resolved") : answer ? tr("prs.lines.answered", { who: reviewerName({ login: answer.author, name: answer.name }, me).split(" ")[0]! }) : tr("prs.lines.noAnswer");
      return <Pressable key={t.id} accessibilityRole="button" onPress={() => askLine(s.key, t.id)} style={x => ({ ...focusRing((x as { focused?: boolean }).focused, c, true), flexDirection: compact ? "column" : "row", gap: compact ? 2 : 16, paddingHorizontal: 12, paddingVertical: compact ? 10 : 7, borderTopWidth: 1, borderTopColor: c.border, backgroundColor: (x as { hovered?: boolean }).hovered ? withAlpha(c.foreground, 0.05) : undefined })}>
        {/* The answer stands in one column close to the words, however wide the page is. */}
        <Text numberOfLines={compact ? 2 : 1} style={{ ...(compact ? {} : { width: "50%", maxWidth: 640, minWidth: 0 }), color: t.resolved ? c.foregroundMuted : c.foreground, fontSize: compact ? 14 : 13 }}>{splitSuggestion(t.comments[0]!.body).words || tr("prs.lines.suggested")}</Text>
        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12.5, color: c.foregroundMuted }}><Text style={{ color: t.resolved ? c.foregroundMuted : answer ? c.statusSuccess : c.statusWarning }}>{state}</Text>{` · ${tr(t.outdated || t.line === null ? "prs.lines.changed" : "prs.lines.same")}`}</Text>
      </Pressable>;
    })}
  </View>;
}
