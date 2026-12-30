import { startTransition, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Animated, Platform, View, type LayoutChangeEvent } from "react-native";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { HostAway, usePrHost, usePrRpc } from "./prs-fleet";
import { prShown } from "./pr-panel";
import { Pressable, Text } from "./text";
import { bottomInset, Button, errorText, focusRing, IconButton, SubmitScope, text, type Theme, hovered, focused } from "./kit";
import { floating, isLight, withAlpha, type Colors } from "./theme";
import { BADGE_KEY, PRS_KEY } from "./prs-entry";
import { gestureNow } from "./gesture-clock";
import { newOneShot } from "./one-shot";
import { useText } from "./i18n";
import { forgetKept, readKept, useKept, writeKept } from "./kept";
import { keyIsMine, mayTakeFocus } from "./list-keys";
import { Disc, Newest, OutOfSight, Threads } from "./pr-detail";
import { railLine } from "./prs-stacks";
import { PrSites } from "./pr-sites";
import { KeysSheet } from "./catch-up";
import { whenWordsCame } from "./kept-device";
import { adopt, allMine, alsoTold, goOn, keep, readMine, stillThere, tooOld, typedHere, type From, type Mine } from "./review-words";
import { commentKey } from "../shared/prs-keys";
import { Unsent, asked, homeOf, landOn, newest, put as putView, reviewKey, summaryKey, useReview, Words as Field, type KeptSummary } from "./pr-review";
import { patchAllKey, WaitCount } from "./pr-files-all";
import { openBox, unadded } from "./open-words";
import { askLine, FIRST_OPEN } from "./thread-keys";
import { RichText } from "./rich-text";
import { STABLE_GUTTER } from "./scroll-gutter";
import { pushToast } from "./toast-store";
import { useFirstWidth } from "./first-width";
import { DisplaySplit } from "./display-split";
import { prChangedSinceRpc, prDetailRpc, prPatchRpc, prReviewActRpc, prReviewRpc } from "../shared/contracts";
import { fileTree } from "../shared/file-tree";
import { parsePrKey, prSites, prUrl, refOf } from "../shared/forge";
import { UNDO_MS } from "../shared/pr-undo";
import { age, ago, checksUrl, checksWords, PATCHES_PER_READ, prKey, reviewWords, SORTS, stackLabel, threadsWords, type InboxPr, type PrDetail, type Row, type SortKey, type Stack } from "../shared/pr-inbox";
import { placeOfNote, splitSuggestion } from "../shared/line-notes";
import { commentWhere, going, NEW_COMMITS, oldCode, reviewRefusal, unsent, type ReviewView } from "../shared/pr-review";
import { again, ASK_MS, askIn, back, decide, doneCount, forward, go, heard, joined, leftWhy, locked, nextTodo, queueOrder, SESSION_KEYS, sessionPress, settled, showsFirst, startReview, synced, todo, undoing, undone, type Mark, type ReviewSession, type Verdict } from "../shared/review-session";

/**
 * A review session (docs/prs.md, "A review session"): the PRs that need the developer's review, one after another. The
 * queue on the left, the PR on the right, the verdicts always in one place. A verdict moves on at once; the worker holds
 * it for Undo and sends it (invariant 1442), so leaving or closing the app changes nothing.
 */
/** A verdict right after a move is a finger still on the last PR's button. */
const GUARD_MS = 500;
/** A session left this long ago starts over. */
const KEEP_MS = 12 * 3600_000;
/** After leaving, the worker is asked what became of a verdict this often at most: what comes later the list's own read shows. Words typed and not saved yet are tried for as long as it takes; those that went with that verdict wait for the session to be opened again. */
const ASKS_AFTER = 5;
/** Words in an open box are saved with the worker this long after the last letter. */
const SAVE_MS = 1e3;
/** A verdict of another load of this page, this young, may be another window's that is being sent right now: it is asked about, not taken back. */
const YOUNG_MS = 20_000;
const HEADS = "review-session-heads", ROWS = "review-session-rows", NO_ROWS = new Map<string, Row>(), NONE: Record<string, string> = {};
/** What this page sent for a PR and hasn't heard back from, whichever view sent it. */
const flights = new Map<string, Promise<unknown>>();
/** The holds of the verdicts given here. */
const given = new Set<string>();
/**
 * The views of the session on screen, the one used last at the end; each entry takes up what is still open. Only `active`
 * writes and asks: the last one, also after it was left, until another is drawn or used, or is there when it closes.
 */
type Turn = { current: () => void };
const views: Turn[] = []; let active: Turn | null = null;
const QUEUE_W = 288, BAR_H = 64;
/** What a PR is drawn as, once it has a mark. */
type Look = Verdict | "met" | Exclude<Mark["kind"], "sent" | "sending">;
/** Each one's icon, colour and words, in the order the end lists them. Whole keys: a key built from parts ships a table of all it could be at every place. */
const LOOK = {
  approve: ["Check", "statusSuccess", "prs.session.done.approve"], request_changes: ["FileDiff", "statusWarning", "prs.session.done.request_changes"], comment: ["MessageSquare", "foregroundMuted", "prs.session.done.comment"],
  undoing: ["Undo2", "foregroundMuted", "prs.session.done.undoing"], unknown: ["CircleHelp", "statusWarning", "prs.session.done.unknown"], maybe: ["CircleHelp", "statusWarning", "prs.session.done.maybe"], failed: ["CircleAlert", "statusDanger", "prs.session.done.failed"],
  skipped: ["CornerDownRight", "foregroundMuted", "prs.session.done.skipped"], met: ["Check", "foregroundMuted", "prs.session.left.approved"], gone: ["GitMerge", "foregroundMuted", "prs.session.left.gone"],
} as const satisfies Record<Look, readonly unknown[]>;
/** A verdict's words: its button, what the box asks for, and beside Undo. */
const SAY = {
  comment: ["prs.session.verdict.comment", "prs.session.ask.comment", "prs.session.doing.comment", "C"],
  request_changes: ["prs.session.verdict.request_changes", "prs.session.ask.request_changes", "prs.session.doing.request_changes", "R"],
  approve: ["prs.session.verdict.approve", "prs.session.ask.approve", "prs.session.doing.approve", "A"],
} as const satisfies Record<Verdict, readonly unknown[]>;
const lookOf = (m: Mark): Look => m.kind === "sent" || m.kind === "sending" ? m.verdict : m.kind === "gone" && m.left === "approved" ? "met" : m.kind;
const LookIcon = ({ c, look, size = 13 }: { c: Colors; look: Look; size?: number }) => <Icon name={LOOK[look][0]} size={size} color={c[LOOK[look][1]]} />;
type Tr = ReturnType<typeof useText>;
/** Who opened a PR, as the list draws them (invariant 393). */
const Author = ({ theme, p, size = 18 }: { theme: Theme; p: InboxPr; size?: number }) => <Disc theme={theme} name={p.author.name} login={p.author.login} repo={p.repo} size={size} />;

/** A review Undo can still take back, until `until` by the gesture clock. `id`: the worker's name for it, this page's own. */
type Hold = { id: string; verdict: Verdict; until: number };
type Kept = ReviewSession & { savedAt: number };

export function ReviewSessionScreen({ theme, compact, now, rows, stacks, all, prs, logins, onSeen, sort, onSort, openLink, onOpen, onExit, pane }: {
  theme: Theme; compact: boolean; now: number; rows: readonly Row[]; stacks: Map<string, Stack>; all: Map<string, Row>;
  /** Every PR of the last read, listed or not, and the developer's logins: why one left. */ prs: readonly InboxPr[]; logins: readonly string[]; /** The PR on screen was read, as it was at `updatedAt`. */ onSeen: (key: string, updatedAt: number) => void;
  sort: SortKey; onSort: (s: SortKey) => void; openLink: (url: string) => void; /** The PR's own page. */ onOpen: (key: string) => void; onExit: () => void; pane: (row: Row, width: number, queue: { has: (key: string) => boolean; go: (key: string) => void }) => ReactNode;
}) {
  const c = theme.colors; const t = text(c, compact);
  const live = useMemo(() => queueOrder(rows, sort, stacks).map(r => r.key), [rows, sort, stacks]);
  const [kept, setKept] = useKept<Kept | null>("review-session", null);
  const tr = useText();
  const left = (k: string) => { const p = prs.find(p => prKey(p) === k), left = leftWhy(p, logins);
    return { left: p?.state === "OPEN" ? left : null, why: left === "approved" ? reviewWords({ ...p!, decision: left }, logins) : tr(`prs.session.left.${left ?? "gone"}`) }; };
  const [s, setS] = useState<ReviewSession>(() => kept && Date.now() - kept.savedAt < KEEP_MS && nextTodo(kept, null) ? synced(kept, live, left, stacks) : (forgetKept(HEADS), forgetKept(ROWS), startReview(live)));
  const [box, setBox] = useState<Verdict | null>(null), /** It opened by itself: the keyboard stays where it was. */ [alone, setAlone] = useState(false);
  const drafts = useSyncExternalStore(readMine, allMine, allMine);
  const [unsaved, setUnsaved] = useState<readonly string[]>([]);
  const [width, setWidth] = useState(0);
  const paneRef = useFirstWidth(width, setWidth);
  // The PR beside a divider being dragged is laid out by the browser alone; its columns are chosen anew once the drag rests.
  const resting = useRef<ReturnType<typeof setTimeout>>(undefined), rest = (w: number) => { clearTimeout(resting.current); if (width) resting.current = setTimeout(() => setWidth(w), 150); else setWidth(w); };
  useEffect(() => () => clearTimeout(resting.current), []);
  const [list, setList] = useState(false);
  const [keys, setKeys] = useState(false);
  const holds = useRef(new Map<string, Hold>());
  const [held, setHeld] = useState<string[]>([]);
  // The commit each PR was looked at on: one pushed to since says so whenever it is back on screen, and waits for a look.
  const [heads, setHeads] = useKept<Record<string, string>>(HEADS, NONE);
  // The PR on screen holds still while it is read, and one looked at keeps the commit it was read on; the others follow
  // the list. One that left keeps its last copy, also when the session is opened again: no list may have it by then.
  const [before] = useState(() => new Map([...readKept(ROWS, NO_ROWS)].filter(([k]) => !live.includes(k)))), seen = useRef(before);
  for (const r of rows) { const was = seen.current.get(r.key); if (!was || r.key !== s.at && (was.pr.headSha !== r.pr.headSha ? !heads[r.key] || heads[r.key] === r.pr.headSha : was.pr.updatedAt !== r.pr.updatedAt)) seen.current.set(r.key, r); }
  const at = s.at; const row = at ? seen.current.get(at) ?? null : null;
  const newer = at ? all.get(at) : undefined;
  // The one looked at; newer than the one on screen after a push that changed nothing of the PR's own.
  const head = row ? heads[row.key] ?? row.pr.headSha : "", pushed = !!row && !!newer && newer.pr.headSha !== head;
  /** What is known of it now, unless that is of commits not looked at yet. */
  const nowOf = (r: Row) => { const n = all.get(r.key); return n?.pr.headSha === (heads[r.key] ?? r.pr.headSha) ? n! : r; };
  const look = (r: Row) => { seen.current.set(r.key, r); setHeads(h => ({ ...h, [r.key]: r.pr.headSha })); };
  useEffect(() => { if (row && !heads[row.key]) look(row); }, [at, !row]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setKept({ ...s, savedAt: Date.now() }); writeKept(ROWS, seen.current, NO_ROWS); }, [s]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setS(x => synced(x, live, left, stacks)); }, [live, all]);

  // On screen for a second is read, as opening it from the list is.
  const see = useRef(onSeen); see.current = onSeen;
  const shown = row?.pr.updatedAt;
  useEffect(() => { if (!at || shown === undefined) return; const x = setTimeout(() => see.current(at, shown), 1e3); return () => clearTimeout(x); }, [at, shown]);

  const client = useQueryClient();
  const readDetail = usePrRpc(prDetailRpc), readPatch = usePrRpc(prPatchRpc), writeAt = usePrRpc(prReviewActRpc), changedSince = usePrRpc(prChangedSinceRpc);
  const askAt = usePrRpc(prReviewRpc), owner = usePrHost();
  // The newest: a retry set off while a computer was offline has to find it once it is back.
  const calls = useRef({ askAt, writeAt, owner }); calls.current = { askAt, writeAt, owner };
  /** The computer a PR's review is on: where what is kept here goes, else the one that last said something waits there. */
  const home = (key: string) => { const v = client.getQueryData<ReviewView>(reviewKey(key)); return allMine()[key]?.host ?? homeOf(v); };
  const ask: typeof askAt = i => asked(client, i.key, calls.current.askAt(i, home(i.key))), write: typeof writeAt = i => calls.current.writeAt(i, home(i.key));
  /** What the page has of the review its words belong to: another computer's says nothing about them. */
  const theirs = (key: string) => { const v = client.getQueryData<ReviewView>(reviewKey(key)), at = allMine()[key]?.host; return v?.host && at && v.host !== at ? undefined : v; };
  /** Kept with its computer: the one whose answer the words were written on. Only those typed before any answer have none yet. */
  const hosted = (key: string, m: Mine, took?: From) => { const host = allMine()[key]?.host ?? client.getQueryData<ReviewView>(reviewKey(key))?.host ?? calls.current.owner(key); keep(key, { ...m, ...(host ? { host } : {}) }, took); };
  // What the worker holds. `turns`: only the answer to the last thing done to a PR counts.
  const turns = useRef(new Map<string, number>()), asks = useRef(new Map<string, { timer: ReturnType<typeof setTimeout>; tries: number }>());
  /** A save is under way. */
  const saving = useRef(new Set<string>());
  const gone = useRef(false), me: Turn = useRef(() => undefined as void);
  /** What became of a PR's review, in this session or, once it is closed, in the one kept for the next time it opens. */
  const sign = (f: (x: ReviewSession) => ReviewSession) => {
    if (!gone.current) { setS(f); return; }
    const was = readKept<Kept | null>("review-session", null); if (was) writeKept<Kept | null>("review-session", { ...f(was), savedAt: was.savedAt }, null);
  };
  /** Whether the last thing done to a PR still is, in the newest view: only then its answer counts. */
  const still = (key: string) => { const n = turns.current.get(key); return () => active === me && turns.current.get(key) === n; };
  /** This view is used: it is the one that writes and asks from now on. */
  const take = () => { if (active === me) return; const i = views.indexOf(me); if (i >= 0) views.splice(i, 1); views.push(me); active = me; me.current(); };
  /** The worker's answer. A read that began before it is stopped: it would put back what was there then. */
  const put = (key: string, v: ReviewView) => { void client.cancelQueries({ queryKey: reviewKey(key) }); putView(client, key, v); };
  const turn = (key: string) => { const n = (turns.current.get(key) ?? 0) + 1; turns.current.set(key, n); clearTimeout(asks.current.get(key)?.timer); asks.current.delete(key); return n; };
  /** In the order they were pressed, which `way` keeps: Undo takes back the last one, however late an earlier one is answered or sent. */
  const show = () => { const at = (k: string) => allMine()[k]?.way?.at ?? 0; setHeld([...holds.current.keys()].sort((a, b) => at(a) - at(b))); };
  const drop = (key: string) => { if (holds.current.delete(key) && !gone.current) show(); };
  const hold = (key: string, h: Hold) => { holds.current.set(key, h); show(); };
  const later = (key: string, wait: number, tries: number, run: () => void) => {
    clearTimeout(asks.current.get(key)?.timer); asks.current.set(key, { tries, timer: setTimeout(() => { asks.current.delete(key); if (active === me) run(); }, wait) });
  };
  const askLater = (key: string, wait: number, tries: number) => { if (gone.current && tries > ASKS_AFTER) return; const mine = still(key); later(key, wait, tries, () => { if (mine()) void follow(key, tries); }); };
  /** The worker's word on a PR's review: still Undo's, on its way (asked again), gone out, or back with why. */
  const learn = (key: string, v: ReviewView, tries = 0) => {
    put(key, v);
    const h = v.held, m = allMine()[key]?.way;
    // Its own id is the proof that the worker has these words; any other review there says nothing about them.
    if (m && h?.id === m.id) { if (h.state === "sent" || h.state === "returned") over(key, h.state === "sent"); else forget(key, m.words); }
    if (h?.state === "held") { if (!gone.current && v.undoById) hold(key, { id: h.id, verdict: h.event, until: gestureNow() + h.left });
      // Its 8 seconds are over and others go first: asked less and less often.
      askLater(key, h.left ? Math.max(h.left, 300) : askIn(tries), h.left ? 0 : tries + 1); }
    else { drop(key); if (h?.state === "sending") askLater(key, askIn(tries), tries + 1); }
    sign(x => heard(x, key, h, v.summary));
    if (h?.state !== "sent" && h?.state !== "returned") return;
    for (const queryKey of [PRS_KEY, BADGE_KEY, ["follow-up", "pr-detail", key]]) void client.invalidateQueries({ queryKey });
  };
  /** The words the worker had when it was last heard. */
  const known = (key: string) => theirs(key)?.summary ?? "";
  /** The worker has these words, or had them last; anything typed since stays. `exact`: spaces count, as saved; a verdict's words went without the outer ones. */
  const forget = (key: string, sent: string, exact = false) => { const { text, way } = allMine()[key] ?? {}; keep(key, { ...(way ? { way } : {}), ...( text === undefined || (exact ? text : text.trim()) === sent ? {} : { text, base: sent }) }); };
  /** What became of the verdict on its way is known: the one place that ends it. `went`: its words did too, and only what was typed since is still unsent. */
  const over = (key: string, went: boolean) => {
    const { way, ...m } = allMine()[key] ?? {}; if (!way) return;
    if (!went) { keep(key, m); return; }
    const all = m.text?.trimStart(), after = way.words && all?.startsWith(way.words) ? all.slice(way.words.length) : null;
    // Only whole words that went are cut off: "Fix this." after "Fix this" is another text.
    const rest = after !== null && !/^\S/.test(after) ? after.trim() || undefined : m.text;
    // A save the verdict overtook put its words there again: they are emptied.
    const text = rest ?? (known(key) && m.told?.includes(known(key)) ? "" : undefined);
    keep(key, text === undefined ? {} : { text, base: known(key) });
  };
  /** Words typed before the worker's were read, or before this page was loaded, and what the worker has by now. */
  const join = (key: string, v: ReviewView) => {
    const m = allMine()[key]; if (!m || m.text === undefined || typedHere(m) === undefined || m.way || going(v) || !m.blind && !m.back) return;
    // Their save was never answered and they aren't there: a review since may have taken them along.
    if (m.back && !m.maybe && m.told?.includes(m.text) && v.summary !== m.text && (tooOld(m) || v.held?.state === "sent" && v.held.at >= m.at!)) { unsure(key, "comment", m.text); return; }
    const text = [m.text, m.base, ...m.told ?? []].includes(v.summary) ? m.text : [v.summary, m.text].filter(Boolean).join("\n\n");
    hosted(key, { text, ...(m.maybe ? { maybe: true } : {}) });
  };
  /** Others were written elsewhere since: both are kept, one under the other. */
  const also = (key: string, v: ReviewView) => { const { text, way } = allMine()[key] ?? {}; if (text) { keep(key, { ...(way ? { way } : {}), text, blind: true }); join(key, v); } else keep(key, way ? { way } : {}); };
  /** Nobody can tell any more whether a review went out. Its words are in its box again, and only the developer sends them. */
  const unsure = (key: string, verdict: Verdict, words: string) => {
    hosted(key, words ? { text: words, maybe: true } : { text: known(key), base: known(key), maybe: true });
    sign(x => settled(x, key, { kind: "maybe", verdict, ...(words ? { words } : {}) })); if (atNow.current === key && words && !gone.current) setBox(verdict);
  };
  const tell = (key: string, text: string) => { const m = goOn(allMine()[key]); hosted(key, { ...m, told: alsoTold(m.told ?? [m.base ?? known(key)], text) }); };
  // Back in a session: whatever was on its way when it was left has an answer by now, or is asked about again.
  me.current = () => {
    adopt();
    for (const k of new Set([...s.order, ...Object.keys(allMine())])) {
      const m = s.marks[k], w = allMine()[k];
      // One that a page before this one gave: until the worker says, it isn't known.
      if (w?.back && w.way) { const { id, verdict, words } = w.way; sign(x => settled(x, k, { kind: "unknown", verdict, id, ...(words ? { words } : {}) })); }
      if (w?.maybe) sign(x => settled(x, k, { kind: "maybe", verdict: "comment", words: w.text! }));
      if (w?.way || m?.kind !== "gone" && locked(m)) { turn(k); askLater(k, 0, 0); } else save(k);
    }
  };
  useEffect(() => {
    gone.current = false; take(); const off = whenWordsCame(() => { if (active === me) me.current(); });
    // Left: the last ones are still asked about, so the list behind shows them gone as soon as they are.
    return () => { off(); gone.current = true; views.splice(views.indexOf(me), 1); const next = views[views.length - 1]; if (active === me && next) { active = next; next.current(); } };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The next PR is drawn out of sight once it is read, so a verdict only swaps it in (web).
  const [ahead, setAhead] = useState<string | null>(null);
  // The next two PRs are read while this one is on screen: the detail, and the first files' diffs.
  useEffect(() => {
    let stop = false; let later: ReturnType<typeof setTimeout> | undefined;
    const draw = (key: string) => { if (Platform.OS === "web" && !stop) later = setTimeout(() => startTransition(() => setAhead(key)), 250); };
    void (async () => {
      let k = at;
      for (let i = 0; i < 2 && k; i++) {
        k = nextTodo(s, k); const r = k && k !== at ? seen.current.get(k) : null; if (!r || stop) return;
        const p = r.pr; const queryKey = ["follow-up", "pr-detail", prKey(p), p.headSha, p.updatedAt];
        await client.prefetchQuery({ queryKey, queryFn: () => readDetail({ key: r.key, head: p.headSha }), staleTime: 5 * 60_000 });
        // What waits on it, so its Approve needs no box when nothing does. After the detail: the worker knows only then what waits on GitHub.
        if (stop) return; void client.prefetchQuery({ queryKey: reviewKey(r.key), queryFn: async () => newest(client, r.key, await ask({ key: r.key })), staleTime: 30_000 });
        const d = client.getQueryData<PrDetail>(queryKey); if (!d || stop) return;
        const patchKey = (path: string) => patchAllKey({ key: r.key, headSha: p.headSha, base: d.base }, path);
        const files = fileTree(d.files, undefined, "").flatMap(x => x.kind === "file" ? [x.file.path] : []).slice(0, PATCHES_PER_READ).filter(path => !client.getQueryData(patchKey(path)));
        if (!files.length) { if (i === 0) draw(r.key); continue; }
        const { also, ...first } = await readPatch({ key: r.key, path: files[0]!, ...(files.length > 1 ? { also: files.slice(1) } : {}) });
        for (const x of [first, ...also ?? []]) client.setQueryData(patchKey(x.path), x);
        if (i === 0) draw(r.key);
      }
    })().catch(() => undefined);
    return () => { stop = true; clearTimeout(later); };
  }, [at]); // eslint-disable-line react-hooks/exhaustive-deps

  const { review, waits: waiting_, failed: noRead } = useReview({ key: at ?? "example/none#0", repo: row?.pr.repo ?? "", headSha: row?.pr.headSha ?? "" }, !!row, home);
  // Read from a computer that isn't the PR's any more, or wasn't while a read of the list missed one: nothing waits there, so the PR's own is asked.
  const from = (review as ReviewView | undefined)?.host, away = !!at && review?.key === at && !!from && (home(at) ?? owner(at)) !== from;
  useEffect(() => { if (away) void client.invalidateQueries({ queryKey: reviewKey(at!) }); }, [away, at]); // eslint-disable-line react-hooks/exhaustive-deps
  // Not known until the worker read this PR from GitHub: comments started there would go with any verdict.
  // Another computer handles this PR and its Follow-up can't hold a review for Undo: read here, reviewed on its own page.
  const older = !!at && review?.key === at && !review.undoById;
  const comments = review && !review.unread ? waiting_.length + review.onGithub : null;
  // One whose read failed is read again on a press, and again and again while the box is open, which says so.
  const [missed, setMissed] = useState<string | null>(null), [pressed, setPressed] = useState(0);
  const unread = review ? !!review.unread && review.key === at : noRead;
  useEffect(() => {
    if (!at || !row || !unread) { setMissed(null); return; }
    let on = true, tries = 0, timer: ReturnType<typeof setTimeout> | undefined, mine = still(at);
    const read = () => { mine = still(at); void (review ? readDetail({ key: at, head: row.pr.headSha }) : Promise.resolve()).then(() => ask({ key: at })).then(
      v => { if (!on) return; setMissed(null); if (mine()) put(at, v); else if (active === me) read(); },
      () => { if (!on) return; setMissed(at); if (box) timer = setTimeout(read, askIn(tries++)); }); };
    read();
    return () => { on = false; clearTimeout(timer); };
  }, [at, unread, !review, box === null, pressed]); // eslint-disable-line react-hooks/exhaustive-deps
  const saved = review?.summary ?? "", typedOn = at ? typedHere(drafts[at]) : undefined, had = typedOn ?? saved;
  // A Summary typed on the PR's own page and never sent is only drawn here, over what it was typed over or under what isn't its own; typing or a verdict takes it over, also when its words are in the box already (`a-kept-summary-opens-its-box`).
  const [page] = useKept<KeptSummary | null>(at && summaryKey(at), null), [went, setWent] = useState<KeptSummary | null>(null);
  const pages = page && review?.key === at && !drafts[at]?.over?.some(f => f.words === page.words) ? page : null, took = pages ? { key: summaryKey(at!), words: pages.words } : undefined, onPage = pages && pages !== went && !had.includes(pages.words.trim()) ? pages : null;
  const words = !onPage ? had : typedOn === undefined && onPage.seen.includes(saved) || onPage.words.includes(had.trim()) ? onPage.words : `${had}\n\n${onPage.words}`;
  const setWords = (v: string) => { if (!at) return; take(); const { back: _, maybe: __, ...m } = goOn(allMine()[at]), next: Mine = { ...m, text: v, ...(!review ? m.text === undefined ? { blind: true } : {} : m.base === undefined && !m.blind ? { base: review.summary } : {}) }; if (review) hosted(at, next, took); else keep(at, next); };
  useEffect(() => { if (at && review?.key === at && !away) join(at, review); }, [at, review]); // eslint-disable-line react-hooks/exhaustive-deps
  // Skipping one that maybe went out settles nothing: come back to, it still says so.
  const own = at ? s.marks[at] : undefined, unsaid = at ? drafts[at] : undefined;
  const mark: Mark | undefined = own?.kind === "skipped" && unsaid?.maybe ? { kind: "maybe", verdict: "comment", words: unsaid.text! } : own;
  // No verdict here now; also while one that another view gave is on its way.
  const way = !!at && !!drafts[at]?.way, shut = locked(mark) || way;
  const moved = useRef(-GUARD_MS), atNow = useRef(at); atNow.current = at;
  const root = useRef<View>(null);
  /**
   * Words typed and not sent are the PR's unsent review, on every device and on its own page too; never while they may
   * have gone. The copy here lives only until the worker has it, so it never covers newer words from elsewhere. One save
   * at a time: what was typed meanwhile, an emptied box too, goes after it, so the last thing typed is what stays.
   */
  const save = (key = at, tries = 0) => {
    if (!key) return; stillThere(key);
    const there = theirs(key); if (there) join(key, there);
    const m = allMine()[key], text = m?.text;
    if (active !== me || saving.current.has(key)) return;
    // Its verdict is on its way: asked about, by whoever sent it or else from here.
    if (m?.way) { if (!asks.current.has(key) && !flights.has(key)) askLater(key, askIn(tries), tries); return; }
    if (text === undefined || m!.maybe) return;
    const failed = (yes: boolean) => { if (!gone.current) setUnsaved(u => u.includes(key) === yes ? u : yes ? [...u, key] : u.filter(k => k !== key)); };
    // The worker would refuse them: they go once that review went or came back, which is asked about.
    if (going(there)) { if (!asks.current.has(key)) askLater(key, askIn(tries), tries); return; }
    // After a save nobody answered it isn't known what the worker has.
    if (there && text === there.summary && !m!.told) { forget(key, text, true); failed(false); return; }
    // A write makes every read that began before its answer an old one. What the worker has is read before the first.
    const head = seen.current.get(key)?.pr.headSha; if (there) { turn(key); tell(key, text); } const mine = still(key);
    saving.current.add(key);
    void (!there ? ask({ key }).then(v => { if (mine()) put(key, v); }) : write({ key, op: "summary", summary: text, seen: allMine()[key]!.told, ...(head ? { head } : {}) })).then(
      out => { saving.current.delete(key); const h = out?.review.held;
        // Overtaken by a verdict given here that went with these words: the worker has them as unsent again. Only what was typed since is.
        if (out && !mine() && h?.state === "sent" && h.id !== there?.held?.id && given.has(h.id)) { put(key, out.review); keep(key, { text: "", ...allMine()[key], base: text }); active?.current(); return; }
        if (out && mine()) { turn(key); put(key, out.review); if (out.unseen) also(key, out.review); else forget(key, text, true); failed(false); } save(key); },
      () => { saving.current.delete(key); if (!mine()) { save(key); return; } failed(true); later(key, askIn(tries), tries + 1, () => save(key, tries + 1)); });
  };
  const typed = at ? drafts[at]?.text : undefined;
  useEffect(() => { if (!box || typed === undefined) return; const x = setTimeout(() => save(at), SAVE_MS); return () => clearTimeout(x); }, [typed, at, box === null]); // eslint-disable-line react-hooks/exhaustive-deps
  const saves = useRef(save); saves.current = save;
  useEffect(() => () => saves.current(), []);
  const move = (f: (x: ReviewSession) => ReviewSession, sent = false) => { take(); if (!sent) save(); moved.current = gestureNow(); setBox(null); setAlone(false); setList(false); setS(f); };
  const closeBox = () => { take(); save(); setBox(null); setAlone(false); };
  useEffect(() => { if ((older || way) && box) closeBox(); }, [older, way]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Comments whose lines are gone wait for a look: the worker sends nothing before that. */
  const old = row && review?.key === at ? oldCode(waiting_, head) : null;
  // The PR's own changes are the same on the new commit: it takes the review, and the page stays as it is (`the-same-changes-need-no-second-look`).
  const { data: since } = useQuery({ queryKey: ["follow-up", "pr-changed-since", at, head, newer?.pr.headSha], queryFn: () => changedSince({ key: at!, was: head, now: newer!.pr.headSha }, home(at!)), enabled: pushed, retry: false, staleTime: 3600_000 });
  useEffect(() => { if (pushed && since?.files === 0) { moved.current = gestureNow(); setHeads(h => ({ ...h, [at!]: newer.pr.headSha })); } }, [pushed, since]); // eslint-disable-line react-hooks/exhaustive-deps
  // Comments on lines are moved to it by the page that shows it.
  useEffect(() => { if (box && old && newer && !pushed && row!.pr.headSha !== head) look(newer); }, [box, old, pushed]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Why no verdict can be given now, said where their buttons are. */
  const off = !row ? null : older ? tr("prs.session.older") : shut ? locked(mark) && mark!.kind !== "sending" ? notice(mark!, tr) : tr("prs.session.onItsWay")
    : pushed ? [tr("prs.session.newCommits"), ...since?.files ? [tr("prs.session.changedSince", { count: since.files })] : []].join("\n") : null;
  /** The developer's comments on a PR that no verdict took along yet. */
  const waits = (k: string) => { const m = s.marks[k], there = client.getQueryData<ReviewView>(reviewKey(k)); return m && lookOf(m) in SAY ? 0 : there ? unsent(there.comments).length : all.get(k)?.reviewing ?? 0; };
  const opened = useRef<string | null>(null);
  // It opens the box by itself, once a visit. One a press sent already, without an answer, may have gone out: the worker is asked first.
  useEffect(() => {
    if (!onPage || off) { opened.current = null; return; } if (opened.current === at) return; let on = true; const open = () => { if (on) { opened.current = at; setAlone(true); setBox(b => b ?? "comment"); } };
    if (onPage.seen.includes(onPage.words)) void ask({ key: at!, of: { id: head, body: onPage.words } }).then(v => { if (v.became !== "same") open(); else if (on) setWent(onPage); }, open); else open();
    return () => { on = false; };
  }, [at, onPage, !off]); // eslint-disable-line react-hooks/exhaustive-deps
  const why = (v: Verdict) => row ? reviewRefusal({ key: row.key, event: v, mine: row.mine, open: row.pr.state === "OPEN", pinned: "", head: "", comments: waiting_.length, onGithub: review?.onGithub ?? 0, summary: words }) ?? old : "";
  const submit = (verdict: Verdict) => {
    take();
    if (!row || !at || off) return;
    if (!review) { setPressed(n => n + 1); return; }
    if (why(verdict)) { setBox(verdict); return; }
    if (unadded(at, review.comments, tr)) { if (box) closeBox(); return; }
    if (stands(verdict)) { pushToast("info", tr("prs.session.already")); return; }
    const key = at, summary = words.trim(), id = newOneShot(); given.add(id); turn(key); const mine = still(key);
    if (took) setWords(words); tell(key, summary); keep(key, { ...allMine()[key], way: { id, verdict, words: summary, at: gestureNow() } }); hold(key, { id, verdict, until: gestureNow() + UNDO_MS });
    move(x => decide(x, verdict, summary, id), true);
    send(key, { key, head, op: "hold", hold: id, event: verdict, summary, seen: allMine()[key]!.told, listed: waiting_.map(x => x.id) }).then(out => { if (mine()) { learn(key, out.review); save(key); } },
      // The worker said no, or its answer was lost on the way: then it may hold the review all the same.
      () => { if (mine()) void follow(key); });
  };
  const send = (key: string, input: Parameters<typeof write>[0]) => {
    const it = write(input), end = () => { if (flights.get(key) === it) flights.delete(key); };
    // Why a verdict got no answer, or a no, is kept with it: the session may be closed by now.
    const failed = (e: unknown) => { end(); const m = allMine()[key]; if (m?.way && m.way.id === input.hold && !m.way.undo) keep(key, { ...m, way: { ...m.way, why: errorText(e), ...(e instanceof HostAway && input.op === "hold" ? { never: true as const } : {}) } }); };
    flights.set(key, it); void it.then(end, failed); return it;
  };
  /**
   * Asks what became of a PR's verdict. The worker knows ours by its id. When it doesn't, or an Undo was pressed, the
   * Undo that names it settles it: it can be sent again until it is answered, and its answer is the proof either way,
   * that review never goes (also when it arrives later) or it went. Then what was typed meanwhile is saved.
   */
  const follow = async (key: string, tries = 0): Promise<void> => {
    stillThere(key);
    const all = allMine()[key], m = all?.way, mine = still(key), words = m?.words ? { words: m.words } : {};
    drop(key);
    if (m?.never) { over(key, false); sign(x => settled(x, key, { kind: "failed", verdict: m.verdict, ...words, why: m.why! })); save(key); return; }
    try {
      if (!m?.undo) {
        const v = await ask({ key }); if (!mine()) return;
        if (!m || v.held?.id === m.id) { learn(key, v, tries); save(key); return; }
        const young = all!.back ? YOUNG_MS - (Date.now() - all!.at!) : 0;
        if (young > 0 && young <= YOUNG_MS) { askLater(key, young, tries); return; }
        // Sent before the last view closed and not answered yet: it may be about to arrive.
        if (flights.has(key) && tries < ASK_MS.length) { askLater(key, askIn(tries), tries + 1); return; }
      }
      const { review: v, undone: never = true } = await send(key, { key, op: "undo", hold: m.id }); if (!mine()) return;
      put(key, v);
      // Another window went on with it meanwhile: what it left is the newer one.
      stillThere(key); if (allMine()[key]?.way?.id !== m.id) { save(key); return; }
      const h = v.held, ours = h?.id === m.id, told = m.undo || m.why !== undefined;
      if (!never) {
        if (told && (!ours || h.state !== "returned")) pushToast("info", tr("prs.session.tooLate", { ref: refText(seen.current.get(key)) }));
        if (ours) { keep(key, { ...allMine()[key], way: { id: m.id, verdict: m.verdict, words: m.words, at: m.at } }); learn(key, v); }
        else { over(key, true); sign(x => settled(x, key, { kind: "sent", verdict: m.verdict, ...words })); }
      } else {
        over(key, false);
        if (all!.back && tooOld(all!)) { unsure(key, m.verdict, all!.text ?? m.words); save(key); return; }
        // Its words are the newest unless the worker has others by now, written on the PR's own page or elsewhere.
        const has = allMine()[key];
        if (v.summary && !has?.told?.includes(v.summary)) also(key, v); else if (m.words && has?.text === undefined) keep(key, { ...has, text: m.words, base: v.summary });
        sign(x => m.undo && m.why === undefined ? undone(x, key) : settled(x, key, { kind: "failed", verdict: m.verdict, ...words, why: m.why ?? tr("prs.session.lost") }));
        // Another window's verdict waits there: that one is left alone, and shown.
        if (going(v)) learn(key, v); else if (!gone.current && m.undo && m.words && atNow.current === key) setBox(m.verdict);
      }
      save(key);
    } catch {
      if (!mine()) return;
      if (m && (m.undo || m.why !== undefined) && !gone.current) { setS(x => settled(x, key, { kind: "unknown", verdict: m.verdict, ...words, id: m.id, ...(m.why !== undefined ? { why: m.why } : {}) })); if (atNow.current === key) setBox(null); }
      askLater(key, askIn(tries), tries + 1);
    }
  };
  /** Approve on a commit the developer already approved, with nothing to add: it would only go a second time. A list read since may say it was dismissed. */
  const stands = (verdict: Verdict) => verdict === "approve" && !words.trim() && !comments && review?.held?.state === "sent" && review.held.event === "approve"
    && review.held.head === head && (!newer || newer.pr.yourReview?.state === "approved" || newer.pr.updatedAt <= review.held.at);
  /** A verdict's button or key: with words or comments waiting out of sight it shows them first, never sends them unseen. `bar`: from the bar, which has the comments here in sight and nothing else. */
  const press = (verdict: Verdict, bar?: true) => {
    if (!row || gestureNow() - moved.current < GUARD_MS) return;
    if (off) { pushToast("info", off); return; }
    if (!box && (bar ? words.trim() || comments !== waiting_.length : !stands(verdict) && showsFirst(verdict, words, comments))) { setBox(verdict); return; }
    submit(verdict);
  };
  const undid = useRef(-GUARD_MS);
  const undo = (key = held[held.length - 1]) => {
    const h = key ? holds.current.get(key) : null; if (!key || !h || gestureNow() - undid.current < GUARD_MS) return;
    undid.current = gestureNow(); take();
    const m = s.marks[key], said = m && "words" in m && m.words || ""; turn(key);
    hosted(key, { ...allMine()[key], way: { id: h.id, verdict: h.verdict, words: said, at: gestureNow(), undo: true } });
    move(x => undoing(x, key, { id: h.id, verdict: h.verdict, ...(said ? { words: said } : {}) })); atNow.current = key; void follow(key);
  };
  // One held, going or come back that this session doesn't know of: finished before the app was closed, or by an agent. Also on a PR that left the list and still takes a verdict.
  useEffect(() => {
    const h = review?.held, m = at && s.marks[at]; if (!at || !h || h.state === "sent" || m && !(m.kind === "gone" && m.left) || drafts[at]?.way || review.key !== at) return;
    turn(at); learn(at, review);
  }, [at, review, s.marks]); // eslint-disable-line react-hooks/exhaustive-deps
  const skipped = s.order.filter(k => s.marks[k]?.kind === "skipped");
  const failed = s.order.filter(k => s.marks[k]?.kind === "failed");

  const nextFile = (step: 1 | -1) => {
    const el = (root.current as unknown as Dom | null)?.querySelector('[data-testid="follow-up-review-now"]'); if (!el) return;
    const heads = [...el.querySelectorAll('[data-testid="follow-up-pr-file"]')]; if (!heads.length) return;
    const line = (el.querySelector('[data-testid="follow-up-pr-sections"]')?.getBoundingClientRect().bottom ?? 0) + 16;
    const tops = heads.map(h => h.getBoundingClientRect().top - line);
    const to = step > 0 ? heads.find((_, i) => tops[i]! > 8) : [...heads].reverse().find((_, i) => tops[heads.length - 1 - i]! < -8);
    const sc = scrollerOf(root.current as unknown as Dom); if (to && sc) sc.scrollTop += to.getBoundingClientRect().top - line;
  };
  // Space and the up and down arrows scroll the PR from the moment it is on screen.
  useEffect(() => {
    if (Platform.OS !== "web" || compact || box) return;
    const go = requestAnimationFrame(() => { if (!mayTakeFocus(root.current as never, (globalThis as unknown as { document: never }).document)) return; const sc = root.current && scrollerOf(root.current as unknown as Dom); if (sc) { sc.setAttribute("tabindex", "-1"); sc.style.outline = "none"; sc.focus({ preventScroll: true }); } });
    return () => cancelAnimationFrame(go);
  }, [at, box === null, compact]);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const web = globalThis as unknown as { addEventListener(t: "keydown", f: (e: KeyEv) => void, c: boolean): void; removeEventListener(t: "keydown", f: (e: KeyEv) => void, c: boolean): void };
    const hear = (e: KeyEv) => {
      const el = e.target; if (!keyIsMine(el as never, root.current as never, (globalThis as unknown as { document: never }).document, true)) return;
      const typing = !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || !!el.isContentEditable);
      // A PR open beside the session takes Esc first, whichever of the two heard it first.
      if (e.key === "Escape" && !typing && prShown()) return;
      // A comment or a reply being written on the PR is a box too: a letter pressed beside it is for it (`a-typed-letter-is-never-a-verdict`).
      const field = (root.current as unknown as Dom | null)?.querySelector(box ? "textarea" : '[data-testid="follow-up-review-now"] textarea');
      // C on selected code or description text is the page's own comment on it.
      if (!box && commentKey(e, typing) && String((globalThis as { getSelection?: () => unknown }).getSelection?.() ?? "").trim()) return;
      const pen = !typing && !box && at ? openBox(at, review?.comments ?? []) : null;
      const k = sessionPress(e, { typing, box: !!box || !typing && !!(field || pen) });
      if (k === "close-box" && box) { closeBox(); e.preventDefault(); e.stopPropagation(); return; }
      if (k === "box" || k === "close-box") { e.preventDefault(); e.stopPropagation(); if (field) field.focus({}); else if (pen) askLine(at!, pen.at, true); return; }
      if (typing) return;
      // The keys window is read, not acted from: only its own key and Esc, which close it.
      if (keys && k !== "keys" && k !== "leave") { if (e.key.length === 1 && e.key !== " ") e.stopPropagation(); return; }
      // Space reads on, wherever focus is: on a verdict's button after a click it would press it again for the next PR.
      const page = e.key === " " ? (e.shiftKey ? -1 : 1) : e.key === "PageDown" ? 1 : e.key === "PageUp" ? -1 : 0;
      if (page && !e.metaKey && !e.ctrlKey && !e.altKey && !(e.key === " " && el?.matches?.(":focus-visible") && el.getAttribute?.("role") === "button")) {
        const sc = root.current && scrollerOf(root.current as unknown as Dom); if (!sc) return;
        e.preventDefault(); e.stopPropagation(); sc.scrollTop += page * (sc.clientHeight - 96); return;
      }
      if (!k || e.repeat && k !== "file" && k !== "file-back") return;
      if (k === "enter" && (at || el?.getAttribute?.("role") === "button")) return;
      e.preventDefault(); e.stopPropagation();
      if (k === "leave") { if (keys) setKeys(false); else if (list) setList(false); else onExit(); }
      else if (k === "skip") move(forward); else if (k === "back") move(back);
      else if (k === "undo") undo(); else if (k === "keys") setKeys(v => !v);
      else if (k === "site") { const to = row && prSites(row.pr)[+e.shiftKey]; if (to) openLink(to.url); }
      else if (k === "file") nextFile(1); else if (k === "file-back") nextFile(-1);
      else if (k === "enter") { if (failed.length || skipped.length) move(again); else onExit(); }
      else if (k === "approve-words") { if (off) pushToast("info", off); else if (row) setBox("approve"); }
      else press(k);
    };
    web.addEventListener("keydown", hear, true);
    return () => web.removeEventListener("keydown", hear, true);
  });

  const aheadRow = ahead && ahead !== at && nextTodo(s, at) === ahead ? seen.current.get(ahead) ?? null : null;
  const inQueue = { has: (k: string) => s.order.includes(k), go: (k: string) => { if (s.order.includes(k)) move(x => go(x, k)); else { const u = all.get(k)?.pr.url; if (u) openLink(u); } } };
  const live_ = useRef(inQueue); live_.current = inQueue;
  const steady = useRef({ has: (k: string) => live_.current.has(k), go: (k: string) => live_.current.go(k) });
  // One element per PR while the page around it holds still, so a swap redraws no diff.
  const drawn = useRef(new Map<string, { row: Row; w: number; pane: typeof pane; el: ReactNode }>());
  const paneOf = (r: Row, w: number) => {
    const was = drawn.current.get(r.key);
    if (was && was.row === r && was.w === w && was.pane === pane) return was.el;
    const el = pane(r, w, steady.current);
    if (drawn.current.size > 3) drawn.current.clear();
    drawn.current.set(r.key, { row: r, w, pane, el }); return el;
  };
  // The images of a PR load once it is on screen, never while it is drawn ahead.
  const [lit, setLit] = useState(at);
  useEffect(() => { startTransition(() => setLit(at)); }, [at]);
  const panes = (w: number) => row && [row, ...aheadRow ? [aheadRow] : []].map(r => <View key={r.key + r.pr.headSha} testID={r === row ? "follow-up-review-now" : undefined} aria-hidden={r !== row}
    style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, ...(r === row ? {} : { visibility: "hidden" }) } as object}><OutOfSight.Provider value={r.key !== lit}><Newest.Provider value={nowOf(r)}>{paneOf(r, w)}</Newest.Provider></OutOfSight.Provider></View>);
  const total = s.order.length, done = doneCount(s);
  const place = at ? s.order.indexOf(at) + 1 : total;
  const queue = <Queue theme={theme} compact={compact} s={s} all={all} rows={seen.current} stacks={stacks} now={now} sort={sort} onSort={v => { onSort(v); setS(x => ({ ...x, order: joined(x.order.filter(k => x.marks[k]), queueOrder([...seen.current.values()].filter(r => x.order.includes(r.key) && !x.marks[r.key]), v, stacks).map(r => r.key), stacks) })); }}
    onGo={k => move(x => go(x, k))} held={held} onUndo={undo} waits={waits} />;
  const pill = held.length > 0 && <UndoPill over={!compact && row && review && !off && waits(row.key) > 0 ? 60 : 0} key={held[held.length - 1]} theme={theme} compact={compact} hold={holds.current.get(held[held.length - 1]!)!} refText={refText(seen.current.get(held[held.length - 1]!))} onUndo={() => undo()} />;
  const verdicts = (dock: boolean) => off ? <View style={{ alignItems: "center", gap: 10, ...(dock ? { flex: 1 } : { flexDirection: "row", maxWidth: 480 }) }}>
    <Text numberOfLines={3} style={{ flexShrink: 1, color: pushed || older ? c.statusWarning : c.foregroundMuted, fontSize: dock ? 14 : 12.5, lineHeight: dock ? 19 : 17, fontWeight: "600", textAlign: dock ? "center" : "right" }}>{off}</Text>
    {(older || pushed) && <View style={dock ? { alignSelf: "stretch" } : undefined}><Button theme={theme} compact={dock} grow={dock} kind="primary" title={tr(older ? "prs.session.olderOpen" : "prs.session.showNew")} onPress={() => { if (older) { save(); onOpen(at!); } else { moved.current = gestureNow(); look(newer!); } }} /></View>}
  </View> : <View style={{ flexDirection: "row", alignItems: "center", gap: dock ? 8 : 6, ...(dock ? { flex: 1 } : {}) }}>
    {(Object.keys(SAY) as Verdict[]).map(v => <View key={v} style={dock ? { flex: v === "approve" ? 1.2 : 1 } : undefined}>
      <Button theme={theme} compact={dock} grow={dock} kind={v === "approve" ? "primary" : "secondary"} icon={dock ? undefined : LOOK[v][0]} title={tr(dock && v === "request_changes" ? "prs.session.changesShort" : SAY[v][0])} accessibilityLabel={tr(SAY[v][0])} keyHint={dock ? undefined : SAY[v][3]} onPress={() => press(v)} />
    </View>)}
  </View>;
  const arrows = <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
    <IconButton theme={theme} compact={compact} icon="ArrowLeft" label={tr(compact ? "prs.session.prevTouch" : "prs.session.prev")} disabled={place <= 1 && !!at} onPress={() => move(back)} />
    {at && <Button theme={theme} compact={compact} kind="ghost" title={tr(mark && !todo(mark) ? "prs.session.next" : "prs.session.skip")} icon="ArrowRight" keyHint={compact ? undefined : "J"} onPress={() => move(forward)} />}
  </View>;
  const words_ = box && row && !older && <Words theme={theme} compact={compact} verdict={box} quiet={alone} value={words} onChange={setWords} comments={review ? waiting_ : null} unread={comments === null} onGithub={review?.onGithub ? tr("prs.session.onGithub", { count: review.onGithub }) : null} old={old} onJump={cm => { const to = placeOfNote(cm); closeBox(); if (to) askLine(row.key, to); else landOn({ key: row.key, id: cm.id }); }} unsaved={unsaved.includes(row.key)} missed={missed === row.key} why={off ?? (review ? why(box) : missed === row.key ? null : tr("prs.session.notRead"))} onSend={() => press(box)} onClose={closeBox} />;
  const meta = row && <Meta theme={theme} compact={compact} row={row} count={newer?.pr ?? row.pr} now={now} brief={mark?.kind === "failed" || mark?.kind === "maybe"} openLink={openLink} />;
  const checks = row && <Checks c={c} compact={compact} p={nowOf(row).pr} openLink={openLink} />;
  const status = row && <Status c={c} mark={locked(mark) && mark!.kind !== "sending" ? undefined : mark} onLook={() => openLink(row.pr.url)} />;
  const end = !at && <End theme={theme} compact={compact} s={s} rows={seen.current} onGo={k => move(x => go(x, k))} onAgain={() => move(again)} onExit={onExit} openLink={openLink} waits={waits} away={Object.entries(drafts).flatMap(([k, m]) => m.maybe && !seen.current.has(k) ? [[k, m.text!] as const] : [])} />;
  const bar = row && review && !off && waits(row.key) > 0 && <Unsent ctx={{ theme, compact }} k={row.key} all={waiting_} onSubmit={() => press("comment", true)} />;

  if (compact) return <View ref={root} style={{ flex: 1, backgroundColor: c.surface0 }}>
    <View style={{ flexDirection: "row", alignItems: "center", paddingLeft: 16, paddingRight: 8, borderBottomWidth: 1, borderBottomColor: c.border, minHeight: 52 }}>
      <Pressable accessibilityRole="button" aria-expanded={list} accessibilityLabel={tr("prs.session.doneOf", { done, total })} onPress={() => setList(v => !v)} style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44 }}>
        <Text style={[t.title, { fontVariant: ["tabular-nums"] }]}>{at ? tr("prs.session.place", { place, total }) : tr("prs.session.title")}</Text><Icon name={list ? "ChevronUp" : "ChevronDown"} size={16} color={c.foregroundMuted} />
      </Pressable>
      {arrows}
      <IconButton theme={theme} compact icon="X" label={tr("prs.session.backToList")} onPress={onExit} />
    </View>
    <Progress c={c} s={s} />
    {list ? queue : <>
      {row && <View style={{ paddingHorizontal: 16, paddingTop: 10, paddingBottom: 8, gap: 3 }}>
        <Text numberOfLines={2} style={[t.title, { fontSize: 16, lineHeight: 21 }]}>{row.pr.title}</Text>{meta}{checks}{status}
      </View>}
      <View ref={paneRef} onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)} style={{ flex: 1, minHeight: 0 }}>{row ? width > 0 && panes(width) : end}{pill}</View>
      {!words_ && bar}{words_}{row && (!words_ || off) && <View style={{ flexDirection: "row", borderTopWidth: 1, borderTopColor: c.border, paddingHorizontal: 16, paddingTop: 10, ...bottomInset(true) }}>{verdicts(true)}</View>}
    </>}
  </View>;
  return <View ref={root} testID="follow-up-review-session" style={{ flex: 1, flexDirection: "row", backgroundColor: c.surface0 }}>
    <DisplaySplit theme={theme} field="review_pane_fraction" testID="follow-up-review-split" label={tr("home.catchUp.resizeTheQueue")} defaultFraction={w => w ? 1 - QUEUE_W / w : 0.8} minSide={560} minMain={220} main={<View style={{ flex: 1 }}>
      <View style={{ height: BAR_H, flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 10, paddingRight: 12 }}>
        <IconButton theme={theme} icon="ChevronLeft" label={tr("prs.session.backToListEsc")} onPress={onExit} />
        <Text accessibilityRole="header" style={[t.title, { flex: 1 }]}>{tr("prs.session.title")}</Text>
        <Text testID="follow-up-review-count" style={{ color: c.foregroundMuted, fontSize: 13, fontVariant: ["tabular-nums"] }}>{tr("prs.session.doneOf", { done, total })}</Text>
        <IconButton theme={theme} icon="Keyboard" label={tr("prs.session.keys.show")} onPress={() => setKeys(v => !v)} />
      </View>
      <Progress c={c} s={s} />
      {queue}
    </View>} side={<View ref={paneRef} style={{ flex: 1, minWidth: 0 }} onLayout={(e: LayoutChangeEvent) => rest(e.nativeEvent.layout.width)}>
      <View style={{ height: BAR_H, flexDirection: "row", alignItems: "center", gap: 16, paddingHorizontal: 20, borderBottomWidth: 1, borderBottomColor: c.border, zIndex: 5 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          {row && <><View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}><Text accessibilityRole="header" numberOfLines={1} style={[t.title, { flexShrink: 1, fontSize: 15, lineHeight: 20 }]}>{row.pr.title}</Text>{checks}</View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>{meta}{status}</View></>}
        </View>
        {arrows}
        {row && <View style={{ width: 1, height: 24, backgroundColor: c.border }} />}
        {row && verdicts(false)}
        {words_}
      </View>
      <View style={{ flex: 1, minHeight: 0 }}>{row ? width > 0 && panes(width) : end}{pill}{bar}</View>
    </View>} />
    {keys && <KeysSheet theme={theme} label={tr("prs.session.keys.title")} keyWidth={84} onClose={() => setKeys(false)} sections={[{ title: tr("prs.session.title"), keys: SESSION_KEYS.map(([key, what]) => ({ key, what: tr(what) })) }]} />}
  </View>;
}

type Rect = { top: number; bottom: number };
type Dom = { querySelector(q: string): Dom | null; querySelectorAll(q: string): Iterable<Dom>; getBoundingClientRect(): Rect; scrollTop: number; clientHeight: number; focus(o: object): void; setAttribute(n: string, v: string): void; style: { outline: string }; firstElementChild: Dom | null };
type KeyEv = { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; repeat: boolean; target: { tagName?: string; isContentEditable?: boolean; getAttribute?(n: string): string | null; matches?(q: string): boolean } | null; preventDefault(): void; stopPropagation(): void };
const scrollerOf = (root: Dom): Dom | null => root.querySelector('[data-testid="follow-up-review-now"] [data-testid="follow-up-pr-pane"]')?.firstElementChild ?? null;
const refText = (r: Row | undefined) => r ? refOf(r.pr.repo, r.pr.number) : "";

/** Who opened it, its number and facts, and the way to its page. `brief`: a notice stands beside it, so the facts give way. */
function Meta({ theme, compact, row, count, now, brief, openLink }: { theme: Theme; compact: boolean; row: Row; /** The list's own copy, for its comments: a Resolve shows at once. */ count: InboxPr; now: number; brief: boolean; openLink: (url: string) => void }) {
  const p = row.pr, c = theme.colors, sites = prSites(p), small = { color: c.foregroundMuted, fontSize: 12, lineHeight: 16 }; const tr = useText();
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: brief ? 0 : 1, minWidth: 0 }}><Author theme={theme} p={p} size={16} />{!brief && <Text numberOfLines={1} style={{ ...small, flexShrink: 99999 }}>{`${p.author.name} ·`}</Text>}<Text numberOfLines={1} style={{ ...small, flexShrink: 1, marginLeft: brief ? 0 : -3 }}>
    <Text accessibilityRole="link" onPress={() => openLink(sites[0]!.url)}>{refText(row)}</Text>{!brief && <>{` · ${tr("prs.session.files", { count: p.files })} · `}<Size c={c} row={row} />{` · ${tr("prs.session.lastCommit", { age: ago(now - p.pushedAt) })}`}</>}
  </Text>{!brief && <Threads c={c} p={count} compact={compact} onPress={() => askLine(row.key, FIRST_OPEN)} />}<PrSites theme={theme} compact={compact} sites={sites} openLink={openLink} inline /></View>;
}
/** Checks that failed or still run, beside the title: a verdict is allowed all the same, but never without seeing them. */
function Checks({ c, compact, p, openLink }: { c: Colors; compact: boolean; p: InboxPr; openLink: (url: string) => void }) {
  const tr = useText(), ck = p.checks, bad = ck.state === "failed";
  if (!bad && ck.state !== "running") return null;
  const color = bad ? c.statusDanger : c.foregroundMuted, words = tr("prs.session.checks", { words: checksWords({ ...ck, passed: 0, ...(bad ? { running: 0 } : {}) }) });
  return <Pressable testID="follow-up-review-checks" accessibilityRole="link" accessibilityLabel={words} hitSlop={compact ? 10 : 4} onPress={() => openLink(checksUrl(p))}
    style={x => ({ ...focusRing(focused(x), c, true), flexShrink: 0, maxWidth: compact ? "100%" : 320, alignSelf: compact ? "flex-start" : "center", flexDirection: "row", alignItems: "center", gap: 5, borderRadius: 4 })}>
    <Icon name={bad ? "CircleX" : "CircleDashed"} size={13} color={color} /><Text numberOfLines={1} style={{ flexShrink: 1, color, fontSize: 12.5, lineHeight: 18, fontWeight: "600" }}>{words}</Text>
  </Pressable>;
}
const Size = ({ c, row }: { c: Colors; row: Row }) => <><Text style={{ color: c.statusSuccess }}>{`+${row.pr.additions}`}</Text>{" "}<Text style={{ color: c.statusDanger }}>{`−${row.pr.deletions}`}</Text></>;

const markWords = (m: Mark, tr: Tr) => m.kind === "gone" ? m.why : tr(LOOK[lookOf(m)][2]);
/** The same with why, for the PR on screen. */
const notice = (m: Mark, tr: Tr) => m.kind === "failed" ? m.why === NEW_COMMITS ? m.why : tr("prs.session.notSentWhy", { why: m.why }) : m.kind === "unknown" ? tr("prs.session.unknownWhy") : m.kind === "maybe" ? tr("prs.session.maybeWhy") : markWords(m, tr);

/** What became of the PR on screen, beside its facts; nothing while it waits for a verdict, or while that stands where the verdicts are. */
function Status({ c, mark, onLook }: { c: Colors; mark: Mark | undefined; onLook: () => void }) {
  const tr = useText();
  return mark && <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1 }}><LookIcon c={c} look={lookOf(mark)} size={12} /><Text numberOfLines={2} style={{ flexShrink: 1, color: c[LOOK[lookOf(mark)][1]], fontSize: 12, lineHeight: 16, fontWeight: "600" }}>{notice(mark, tr)}
    {mark.kind === "maybe" && <>{" "}<Text accessibilityRole="link" onPress={onLook} style={{ color: c.foreground, textDecorationLine: "underline" }}>{tr("prs.session.look")}</Text></>}</Text></View>;
}

function Progress({ c, s }: { c: Colors; s: ReviewSession }) {
  const part = s.order.length ? doneCount(s) / s.order.length : 0;
  return <View style={{ height: 2, backgroundColor: c.border }}><View style={{ height: 2, width: `${part * 1e2}%`, backgroundColor: c.accent }} /></View>;
}

function Queue({ theme, compact, s, all, rows, stacks, now, sort, onSort, onGo, held, onUndo, waits }: { theme: Theme; compact: boolean; s: ReviewSession; all: Map<string, Row>; rows: Map<string, Row>; stacks: Map<string, Stack>; now: number; sort: SortKey; onSort: (v: SortKey) => void; onGo: (k: string) => void; held: string[]; onUndo: (k: string) => void; waits: (k: string) => number }) {
  const c = theme.colors; const tr = useText();
  const keys = Object.keys(SORTS) as SortKey[], small = { color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16 }, pad = compact ? 10 : 7;
  const stackOf = (k: string | undefined) => { const st = k ? stacks.get(k) : undefined; return st && s.order.filter(x => stacks.get(x)?.id === st.id).length > 1 ? st : undefined; };
  return <ScrollView style={[STABLE_GUTTER, { flex: 1 }]} contentContainerStyle={{ paddingVertical: 6, paddingBottom: 48 }}>
    <Pressable accessibilityRole="button" accessibilityLabel={tr("prs.session.order", { order: SORTS[sort] })} onPress={() => onSort(keys[(keys.indexOf(sort) + 1) % keys.length]!)}
      style={st => ({ ...focusRing(focused(st), c, true), flexDirection: "row", alignItems: "center", gap: 5, alignSelf: "flex-start", minHeight: compact ? 44 : 26, marginLeft: 8, paddingHorizontal: 8, borderRadius: 6, backgroundColor: hovered(st) ? c.surface1 : "transparent" })}>
      <Icon name="ArrowUpDown" size={11} color={c.foregroundMuted} /><Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{SORTS[sort]}</Text>
    </Pressable>
    {s.order.map((k, i) => {
      const r = rows.get(k); if (!r) return null;
      const m = s.marks[k], on = s.at === k, st = stackOf(k), n = (all.get(k) ?? r).pr;
      const first = !!st && stackOf(s.order[i - 1])?.id !== st.id, last = !!st && stackOf(s.order[i + 1])?.id !== st.id;
      return <View key={k}>
        {first && <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 16, paddingRight: 12, paddingTop: 10, paddingBottom: 2 }}>
          <Icon name="Layers" size={11} color={c.foregroundMuted} /><Text numberOfLines={1} style={{ flex: 1, color: c.foregroundMuted, fontSize: 11.5, fontWeight: "600" }}>{stackLabel(st.prs)}</Text>
        </View>}
        <Pressable accessibilityRole="button" accessibilityLabel={`${r.pr.title}${m ? `, ${markWords(m, tr)}` : ""}${n.threads.total ? `, ${threadsWords(n)}` : ""}`} aria-current={on ? "true" : undefined} onPress={() => onGo(k)}
          style={x => ({ ...focusRing(focused(x), c, true), flexDirection: "row", gap: 9, marginHorizontal: 8, paddingHorizontal: 8, paddingVertical: pad, borderRadius: 7, marginBottom: last ? 8 : 0,
            backgroundColor: on ? withAlpha(c.foreground, isLight(c) ? 0.08 : 0.12) : hovered(x) ? withAlpha(c.foreground, 0.05) : "transparent" })}>
          <View style={{ width: 14, alignItems: "center", paddingTop: 2 }}>
            {st && !first && <View style={{ position: "absolute", top: -pad, height: pad + 1, ...railLine(c) }} />}
            {m ? <LookIcon c={c} look={lookOf(m)} /> : <View style={{ width: 8, height: 8, marginTop: 3, borderRadius: 4, borderWidth: 1.5, borderColor: on ? c.foreground : withAlpha(c.foregroundMuted, 0.6), backgroundColor: on ? c.foreground : "transparent" }} />}
            {st && !last && <View style={{ position: "absolute", top: 17, bottom: -pad, ...railLine(c) }} />}
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
            <Text numberOfLines={2} style={{ color: m && !on ? c.foregroundMuted : c.foreground, fontSize: compact ? 15 : 13, lineHeight: compact ? 20 : 17 }}>{r.pr.title}</Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}><Author theme={theme} p={r.pr} size={16} /><Text numberOfLines={1} style={{ ...small, flexShrink: 1 }}>{r.pr.author.name.split(" ")[0]}{" · "}{!m && <><Size c={c} row={r} />{` · ${age(r.pr, now, "review")}`}</>}</Text>
              {m && <><Text numberOfLines={1} style={{ ...small, marginLeft: -2, flexShrink: 1, color: m.kind === "failed" ? c.statusDanger : c.foregroundMuted }}>{markWords(m, tr)}</Text>
              {held.includes(k) && <Pressable style={{ marginLeft: 5 }} accessibilityRole="button" accessibilityLabel={tr("prs.session.undoOf", { ref: refText(r) })} hitSlop={compact ? 14 : 6} onPress={e => { e.stopPropagation(); onUndo(k); }}><Text style={{ ...small, color: c.foreground, fontWeight: "600", textDecorationLine: "underline" }}>{tr("prs.session.undo")}</Text></Pressable>}</>}<Threads c={c} p={n} /></View>
          </View>
          {waits(k) > 0 && <View style={{ paddingTop: 1 }}><WaitCount c={c} n={waits(k)} /></View>}
        </Pressable>
      </View>;
    })}
  </ScrollView>;
}

/** The last verdict, still in hand: what is about to go, Undo, and the time left as a line that runs out. */
function UndoPill({ theme, compact, over, hold, refText: ref_, onUndo }: { theme: Theme; compact: boolean; /** What floats under it. */ over: number; hold: Hold; refText: string; onUndo: () => void }) {
  const c = theme.colors; const tr = useText();
  const left = useRef(new Animated.Value(Math.min(1, Math.max(0, hold.until - gestureNow()) / UNDO_MS))).current;
  useEffect(() => { const a = Animated.timing(left, { toValue: 0, duration: Math.max(0, hold.until - gestureNow()), useNativeDriver: false, easing: x => x }); a.start(); return () => a.stop(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, bottom: (compact ? 12 : 24) + over, alignItems: "center", zIndex: 10 }}>
    <View testID="follow-up-review-undo" style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 14, paddingRight: 6, minHeight: compact ? 48 : 40, borderRadius: 10, backgroundColor: c.surface0, overflow: "hidden", ...floating(c) }}>
      <LookIcon c={c} look={hold.verdict} size={14} />
      <Text style={{ color: c.foreground, fontSize: 13, lineHeight: 18 }}>{tr(SAY[hold.verdict][2], { ref: ref_ })}</Text>
      <View><Button theme={theme} compact={compact} kind="ghost" title={tr("prs.session.undo")} keyHint={compact ? undefined : "Z"} onPress={onUndo} /></View>
      <Animated.View style={{ position: "absolute", left: 0, bottom: 0, height: 2, backgroundColor: c.foregroundMuted, width: left.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] }) }} />
    </View>
  </View>;
}

/** The words that go with the verdict, under its buttons and beside the code: the diff still scrolls while it is open. */
function Words({ theme, compact, verdict, quiet, value, onChange, comments, unread, onGithub, old, onJump, unsaved, missed, why, onSend, onClose }: { theme: Theme; compact: boolean; verdict: Verdict; quiet: boolean; value: string; onChange: (v: string) => void; /** What goes along; null: not known yet. */ comments: ReviewView["comments"] | null; /** What waits on GitHub isn't known yet. */ unread: boolean; onGithub: string | null; /** Why nothing can be sent yet. */ old: string | null; onJump: (cm: ReviewView["comments"][number]) => void; unsaved: boolean; /** Reading what waits there failed. */ missed: boolean; why: string | null; onSend: () => void; onClose: () => void }) {
  const c = theme.colors; const tr = useText(); const ask = tr(SAY[verdict][1]);
  return <SubmitScope enabled={!why} onSubmit={onSend} compact={compact} style={{ gap: 10, padding: compact ? 16 : 12, backgroundColor: c.surface0, borderColor: c.border,
    ...(compact ? { borderTopWidth: 1 } : { position: "absolute", top: BAR_H - 6, right: 20, width: 440, borderRadius: 10, zIndex: 20, ...floating(c) } as const) }}>
    <Field theme={theme} compact={compact} value={value} onChange={onChange} ask={ask} least={96} autoFocus={!quiet} />
    {!!comments?.length && <View testID="follow-up-review-together" style={{ gap: 2 }}>
      <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600", paddingBottom: 2 }}>{tr("prs.lines.together")}</Text>
      <ScrollView style={[STABLE_GUTTER, { maxHeight: compact ? 160 : 300 }]}>{comments.map(cm => { const { words, code } = splitSuggestion(cm.body);
        return <Pressable key={cm.id} accessibilityRole="button" onPress={() => onJump(cm)} style={x => ({ ...focusRing(focused(x), c, true), gap: 1, marginHorizontal: -6, paddingHorizontal: 6, paddingVertical: compact ? 8 : 5, borderRadius: 6, backgroundColor: hovered(x) ? c.surface1 : "transparent" })}>
          <Text numberOfLines={1} ellipsizeMode="head" style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{cm.reply ? tr("prs.lines.reply") : commentWhere(cm)}</Text>
          <Text numberOfLines={2} style={{ color: c.foreground, fontSize: 13, lineHeight: 18 }}>{words || code !== null && tr("prs.lines.suggested")}</Text>
        </Pressable>; })}</ScrollView>
    </View>}
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: 12 }}>{old ? <Text style={{ color: c.statusWarning }}>{old}</Text> : missed ? tr("prs.session.readFailed") : unread ? tr("prs.session.notRead") : onGithub ?? ""}{unsaved && <Text style={{ color: c.statusWarning }}>{`${!unread && !onGithub ? "" : " "}${tr("prs.session.unsaved")}`}</Text>}</Text>
      <Button theme={theme} compact={compact} kind="ghost" title={tr("prs.session.close")} onPress={onClose} />
      <Button theme={theme} compact={compact} kind="primary" title={tr(SAY[verdict][0])} shortcut disabled={!!why} onPress={onSend} />
    </View>
  </SubmitScope>;
}

/** The end: what was decided, by verdict, and the skipped ones one press away. */
function End({ theme, compact, s, rows, onGo, onAgain, onExit, openLink, waits, away }: { theme: Theme; compact: boolean; s: ReviewSession; rows: Map<string, Row>; /** Words that maybe went out, on PRs no list has any more. */ away: readonly (readonly [string, string])[]; onGo: (k: string) => void; onAgain: () => void; onExit: () => void; openLink: (u: string) => void; waits: (k: string) => number }) {
  const c = theme.colors; const t = text(c, compact); const tr = useText(), held = s.order.filter(k => waits(k) > 0 && rows.has(k));
  const of = (...looks: Look[]) => s.order.filter(k => s.marks[k] && looks.includes(lookOf(s.marks[k]!)));
  const groups = (Object.keys(LOOK) as Look[]).map(look => ({ look, keys: of(look) })).filter(g => g.keys.length);
  const skipped = of("skipped").length, reviewed = of("approve", "request_changes", "comment").length;
  return <ScrollView style={[STABLE_GUTTER, { flex: 1 }]} contentContainerStyle={{ alignItems: "center", padding: compact ? 16 : 40, paddingBottom: 96 }}>
    <View testID="follow-up-review-end" style={{ width: "100%", maxWidth: 560, gap: 22 }}>
      <Text accessibilityRole="header" style={t.headline}>{skipped ? tr("prs.session.endSkipped", { reviewed, skipped }) : tr("prs.session.endAll", { reviewed })}</Text>
      <View style={{ flexDirection: "row", gap: 8 }}>
        {skipped > 0 && <Button theme={theme} compact={compact} kind="primary" title={tr("prs.session.goThrough", { count: skipped })} keyHint={compact ? undefined : "↵"} onPress={onAgain} />}
        <Button theme={theme} compact={compact} kind={skipped ? "secondary" : "primary"} title={tr("prs.session.backToList")} keyHint={compact || skipped ? undefined : "↵"} onPress={onExit} />
      </View>
      {away.length > 0 && <View testID="follow-up-review-end-maybe" style={{ gap: 8 }}>
        <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>{tr("prs.session.done.maybe")}</Text>
        {away.map(([k, words]) => { const { repo, number } = parsePrKey(k)!; return <View key={k} style={{ gap: 4 }}>
          <Text accessibilityRole="link" onPress={() => openLink(prUrl(repo, number))} style={{ color: c.foreground, fontSize: 12.5, textDecorationLine: "underline" }}>{refOf(repo, number)}</Text>
          <RichText plain selectable style={{ color: c.foreground, fontSize: 13.5, lineHeight: 19 }}>{words}</RichText>
          <View style={{ flexDirection: "row" }}><Button theme={theme} compact={compact} kind="ghost" title={tr("prs.lines.delete")} onPress={() => keep(k, {})} /></View></View>; })}
      </View>}
      {held.length > 0 && <View testID="follow-up-review-end-waits" style={{ gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7, paddingBottom: 4 }}><Icon name="Clock" size={13} color={c.statusWarning} /><Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>{tr("prs.lines.waitHere")}</Text></View>
        {held.map(k => <Pressable key={k} accessibilityRole="button" onPress={() => onGo(k)} style={x => ({ ...focusRing(focused(x), c, true), flexDirection: "row", alignItems: "center", gap: 12, minHeight: compact ? 44 : 30, paddingLeft: 20, paddingRight: 8, borderRadius: 6, backgroundColor: hovered(x) ? c.surface1 : "transparent" })}>
          <Author theme={theme} p={rows.get(k)!.pr} /><Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 13 }}>{rows.get(k)!.pr.title}</Text><Text style={{ color: c.statusWarning, fontSize: 12.5 }}>{tr("prs.lines.waiting", { count: waits(k) })}</Text>
        </Pressable>)}
      </View>}
      {groups.map(({ look, keys }) => <View key={look} style={{ gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7, paddingBottom: 4 }}><LookIcon c={c} look={look} /><Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>{tr(LOOK[look][2])}</Text><Text style={{ color: c.foregroundMuted, fontSize: 13 }}>{String(keys.length)}</Text></View>
        {keys.map(k => { const r = rows.get(k), m = s.marks[k]!; return r && <Pressable key={k} accessibilityRole="button" accessibilityLabel={r.pr.title} onPress={() => look === "gone" ? openLink(r.pr.url) : onGo(k)}
          style={x => ({ ...focusRing(focused(x), c, true), flexDirection: "row", gap: 10, paddingVertical: compact ? 10 : 5, paddingLeft: 20, paddingRight: 8, borderRadius: 6, backgroundColor: hovered(x) ? c.surface1 : "transparent" })}>
          <Author theme={theme} p={r.pr} /><View style={{ flex: 1, minWidth: 0 }}><Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13.5, lineHeight: 18 }}>{r.pr.title}</Text>
            {"words" in m && !!m.words && <RichText plain numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12.5 }}>{m.words}</RichText>}</View>
          <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{refText(r)}</Text>
        </Pressable>; })}
      </View>)}
    </View>
  </ScrollView>;
}
