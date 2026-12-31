import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { hoverWithinProps } from "./hover-within";
import { Platform, View } from "react-native";
import { usePaseo } from "@getpaseo/plugin/client";
import { ownerPaseoForAgent, useRoutedRpc as useRpc } from "./fleet";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import { Pressable, Text } from "./text";
import { Button, focusRing, type Theme } from "./kit";
import { Spinner } from "./motion";
import { RichText, monoFamily } from "./rich-text";
import { closesDialog } from "./pr-panel";
import { isLight, raised, runningColor, withAlpha, type Colors } from "./theme";
import { FloatingSurface } from "./floating-surface";
import { useMarked, useMarkedOnScreen } from "./on-screen";
import { PermissionBlock, useAgentLive } from "./agent-live";
import { agentTurnRpc } from "../shared/contracts";
import { isLoaded, refreshQuietly, type LoadSignals } from "../shared/agent-load";
import { errorText } from "../shared/errors";
import { answerLine } from "../shared/overseer";
import { since } from "../shared/now";
import { fitTurn, foldTurn, messageHead, NO_SAVED_TURN, runLabel, runSteps, turnPhase, turnSource, type Turn, type TurnItem, type TurnRow, type TurnSource, type TurnStep } from "../shared/turn";
import { CLAMP, overflows } from "../shared/turn-clamp";
import { PEEK_CLOSED, peekStep, peekWait, pointerWhere, questionOfPeek, questionPeekAllowed, timelineOnScreen, type PeekEvent } from "../shared/peek";
import { QuestionBody } from "./questions";
import type { ListQuestion, ListWorkspace } from "../shared/list";
import { QuestionTitle } from "./question-title";
import { SetupCardView } from "./source-setup";

/**
 * The agent's current turn, drawn the way its chat draws it (Chat Polish's look; shared/turn.ts says what is copied).
 * `TurnView` is the rows only: the peek here and the workspace view's Chat section both draw it, each with its own
 * header and footer. `useTurn` reads the turn without waking anyone (invariant a-peek-is-bounded-and-never-wakes):
 * a loaded agent's live timeline (a tail read and one subscription while mounted), an unloaded agent's saved
 * transcript through the server (follow.agent-turn), never the daemon's timeline.
 */

const TAIL = 60;
/** Live pushes re-read the tail at most this often (a turn streams many events a second). */
const COALESCE_MS = 400;
/** Hosts without timeline subscriptions: re-read while mounted. */
const POLL_MS = 2_000;

export type TurnState = { turn: Turn | null; source: TurnSource | null; at: string | null; running: boolean; error: string | null };
const NOTHING: TurnState = { turn: null, source: null, at: null, running: false, error: null };

type Entry = { seqStart: number; item: TurnItem };
type AgentHandle = ReturnType<ReturnType<typeof usePaseo>["agents"]["ref"]>;

/**
 * The last turn read per agent, for this app session (invariant 172, a-chat-section-keeps-what-it-read). The Chat section
 * remounts whenever the workspace view moves its card (Needs you appearing puts the agent card in the next column) and
 * reads nothing while folded; both used to start from nothing, so the steps collapsed to a spinner and loaded again.
 * Now a mount, an unfold or a switch back to an agent shows what was read at once and refreshes it quietly. Bounded:
 * the newest TURN_CACHE agents.
 */
const TURN_CACHE = 24;
const turnCache = new Map<string, TurnState>();
/** The cache key: the peek's bounded turn and the Chat section's full read-back are kept apart. */
const cacheKey = (agentId: string, full: boolean) => full ? `full:${agentId}` : agentId;
export function cachedTurn(agentId: string | null | undefined, full = false): TurnState {
  return (agentId && turnCache.get(cacheKey(agentId, full))) || NOTHING;
}
function cacheTurn(agentId: string, s: TurnState): void {
  turnCache.delete(agentId); turnCache.set(agentId, s);
  while (turnCache.size > TURN_CACHE) turnCache.delete(turnCache.keys().next().value!);
}
/** Tests: start from an empty cache. */
export function resetTurnCache(): void { turnCache.clear(); }

/**
 * The turn of `agentId` while `enabled`: live when loaded, else the saved transcript. Null id reads nothing. Disabled
 * (folded) reads nothing but keeps what it read; the cache (above) paints first, and a refresh replaces it without
 * passing through "nothing", so the rows never flash a spinner or jump in height. A failed refresh keeps the rows and
 * sets `error`.
 */
export function useTurn(agentId: string | null | undefined, enabled = true, turns?: number, epoch: string | number = 0): TurnState {
  // The live handle comes from the host that owns the agent (like useAgentLive): the mounted host's daemon doesn't know
  // another host's agent, so its handle never reads running and the turn fell back to the saved transcript (2026-12-15,
  // the two-host renders: the Assistant opened from host-b's route read "No saved chat" while host-a's read it live).
  const mounted = usePaseo();
  const paseo = (agentId ? ownerPaseoForAgent(agentId) : null) ?? mounted;
  const readSaved = useRpc(agentTurnRpc);
  // `turns` (the Chat section): that many turns back, every message in full (shared/turn.ts `full`); else the peek's turn.
  const full = turns !== undefined;
  // Keyed by agent, so a switch never draws the previous agent's turn for a frame.
  const [held, setHeld] = useState<{ agentId: string | null; s: TurnState }>(() => ({ agentId: agentId ?? null, s: cachedTurn(agentId, full) }));
  const state = held.agentId === (agentId ?? null) ? held.s : cachedTurn(agentId, full);
  useEffect(() => {
    if (!agentId || !enabled) return;
    let live = true;
    const setState = (next: TurnState | ((s: TurnState) => TurnState)) => {
      if (!live) return;
      const s = typeof next === "function" ? next(cachedTurn(agentId, full)) : next;
      cacheTurn(cacheKey(agentId, full), s);
      setHeld({ agentId, s });
    };
    const handle: AgentHandle = paseo.agents.ref(agentId);
    let off: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let poll: ReturnType<typeof setInterval> | null = null;
    let reading = false, again = false;
    const running = () => handle.status === "running";
    const readLive = async () => {
      if (reading) { again = true; return; }
      reading = true;
      try {
        const page = await handle.timeline.refetch({ direction: "tail", limit: TAIL * Math.min(turns ?? 1, 4) }) as unknown as { entries: Entry[] };
        if (!live) return;
        const items = [...page.entries].sort((a, b) => a.seqStart - b.seqStart).map(e => e.item);
        setState({ turn: foldTurn(items, running(), full ? { turns, full } : {}), source: "live", at: null, running: running(), error: null });
      } catch (e) { setState(s => ({ ...s, error: errorText(e) })); }
      finally { reading = false; if (again && live) { again = false; void readLive(); } }
    };
    const soon = () => { if (!timer) timer = setTimeout(() => { timer = null; void readLive(); }, COALESCE_MS); };
    const readSavedTurn = async () => {
      try {
        const r = await readSaved(full ? { agentId, turns } : { agentId });
        setState({ turn: r.turn, source: "saved", at: r.at, running: false, error: null });
      } catch (e) { setState(s => ({ ...s, running: false, error: errorText(e) })); }
    };
    // The snapshot says whether the agent is loaded; only then is its timeline read (reading loads an unloaded agent).
    void refreshQuietly(handle).then(() => {
      if (!live) return;
      const current = handle.current();
      if (!current || !isLoaded(current as unknown as LoadSignals)) { void readSavedTurn(); return; }
      void readLive();
      const timeline = handle.timeline as { subscribe?: AgentHandle["timeline"]["subscribe"] };
      if (timeline.subscribe) {
        const sub = timeline.subscribe(() => soon()) as unknown as (() => void) & { ready?: Promise<unknown> };
        off = () => sub();
        sub.ready?.catch(() => { if (live && !poll) poll = setInterval(soon, POLL_MS); });
      } else poll = setInterval(soon, POLL_MS);
    });
    return () => { live = false; off?.(); if (timer) clearTimeout(timer); if (poll) clearInterval(poll); };
  }, [paseo, readSaved, agentId, enabled, turns, full, epoch]);
  return state;
}

// ---------- rows ----------

const size = { verb: 13, mono: 12, icon: 14, slot: 18, row: 24 };

/**
 * The turn's rows, newest last, at most `maxRows` (older rows fold into one closed run). Header and footer are the caller's.
 * `full` (the Chat section): every row, and a long message or reply shows its first lines with Show more, which opens it in
 * place (no dead "…"); the peek stays clamped.
 */
export function TurnView({ turn, theme, maxRows, compact = false, full = false }: { turn: Turn; theme: Theme; maxRows?: number; compact?: boolean; full?: boolean }) {
  const c = theme.colors;
  const shown = maxRows && !full ? fitTurn(turn, maxRows) : turn;
  if (shown.empty) return <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17 }}>Nothing here yet. Its first steps show up as they happen.</Text>;
  return <View style={{ gap: 6 }}>
    {rowKeys(shown.rows).map(([r, key]) => <RowView key={key} r={r} c={c} compact={compact} full={full} />)}
  </View>;
}

/**
 * Keys that stay with their row when older turns are read in above it and new rows arrive below (an opened message
 * stays open): a run by its own key, a message by its kind, its opening words and which repeat of them it is.
 */
export function rowKeys(rows: readonly TurnRow[]): [TurnRow, string][] {
  const seen = new Map<string, number>();
  return rows.map((r, i) => {
    if (r.kind === "run") return [r, r.key];
    const base = r.kind === "setup" ? r.key : "text" in r ? `${r.kind}:${r.text.slice(0, 48)}` : `${r.kind}-${i}`;
    const n = seen.get(base) ?? 0; seen.set(base, n + 1);
    return [r, `${base}` + "#" + n];
  });
}


/** Text clamped to `lines`, with Show more / Show less under it when it runs longer. */
function Clamped({ text, lines, c, style, align = "flex-start" }: { text: string; lines: number; c: Colors; style: object; align?: "flex-start" | "flex-end" }) {
  const [open, setOpen] = useState(false);
  const long = overflows(text, lines);
  return <View style={{ gap: 2, alignItems: align }}>
    <RichText markdown={c} numberOfLines={open || !long ? undefined : lines} style={style} selectable>{text}</RichText>
    {long && <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={open ? "Show less" : "Show the whole message"} onPress={() => setOpen(!open)}
      hitSlop={8} style={state => ({ ...focusRing((state as { focused?: boolean }).focused, c), borderRadius: 4 })}>
      <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontWeight: "500", textDecorationLine: "underline" }}>{open ? "Show less" : "Show more"}</Text>
    </Pressable>}
  </View>;
}

function EnvelopeToggle({ full, hasRaw, compact, c, children }: { full: boolean; hasRaw: boolean; compact: boolean; c: Colors; children: (showRaw: boolean) => ReactNode }) {
  const [showRaw, setShowRaw] = useState(false);
  return <>
    {children(showRaw)}
    {full && hasRaw && <Pressable accessibilityRole="button" accessibilityState={{ expanded: showRaw }} accessibilityLabel={showRaw ? "Hide the original message" : "Show the original message"}
      onPress={() => setShowRaw(!showRaw)} hitSlop={8} style={state => ({ ...focusRing((state as { focused?: boolean }).focused, c), minHeight: compact ? 32 : undefined, justifyContent: "center", paddingHorizontal: 4, borderRadius: 4 })}>
      <Text style={{ color: c.foregroundMuted, fontSize: 11, lineHeight: 15, fontWeight: "500" }}>{showRaw ? "Hide original" : "Show original"}</Text>
    </Pressable>}
  </>;
}

/** "Linear connected, read 23 issues": what Follow-up told the Assistant during setup, never a message someone typed. */
export function ConnectedLine({ text, c }: { text: string; c: Colors }) {
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: size.row }}>
    <Icon name="CircleCheck" size={12} color={c.foregroundMuted} />
    <Text style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{text}</Text>
  </View>;
}

function RowView({ r, c, compact, full = false }: { r: TurnRow; c: Colors; compact: boolean; full?: boolean }) {
  const bubble = { color: c.foreground, fontSize: 13, lineHeight: 18 };
  switch (r.kind) {
    case "you": return <View style={{ alignSelf: "flex-end", maxWidth: "88%", backgroundColor: c.surface2, borderRadius: 14, borderTopRightRadius: 4, paddingHorizontal: 10, paddingVertical: 6 }}>
      {full ? <Clamped text={answerLine(r.text) ?? r.text} lines={CLAMP.message} c={c} style={bubble} /> : <RichText markdown={c} numberOfLines={2} style={bubble}>{answerLine(r.text) ?? r.text}</RichText>}
    </View>;
    case "message": {
      const clean = answerLine(r.text);
      const hasRaw = !!clean && clean !== r.text;
      return <View style={{ alignSelf: "flex-end", maxWidth: "88%", gap: 2, alignItems: "flex-end" }}>
        <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{messageHead(r)}</Text>
        <EnvelopeToggle full={full} hasRaw={hasRaw} compact={compact} c={c}>
          {showRaw => {
            const shown = hasRaw && !showRaw ? clean! : r.text;
            return <View style={{ backgroundColor: c.surface2, borderRadius: 14, borderTopRightRadius: 4, paddingHorizontal: 10, paddingVertical: 6 }}>
              {full ? <Clamped text={shown} lines={CLAMP.message} c={c} style={bubble} /> : <RichText markdown={c} numberOfLines={2} style={bubble}>{shown}</RichText>}
            </View>;
          }}
        </EnvelopeToggle>
      </View>;
    }
    case "reply": return full ? <Clamped text={r.text} lines={CLAMP.reply} c={c} style={{ color: c.foreground, fontSize: 13, lineHeight: 19 }} />
      : <RichText markdown={c} numberOfLines={8} style={{ color: c.foreground, fontSize: 13, lineHeight: 19 }}>{r.text}</RichText>;
    case "run": return <RunView r={r} c={c} compact={compact} />;
    case "tasks": return <View style={{ gap: 2 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: size.row }}>
        <View style={{ width: size.slot, alignItems: "center" }}><Icon name="ListChecks" size={size.icon} color={c.foregroundMuted} /></View>
        <Text style={{ color: c.foreground, fontSize: size.verb, fontWeight: "500" }}>Tasks</Text>
        <Text style={{ color: c.foregroundMuted, fontSize: size.mono, fontFamily: monoFamily }}>{`${r.done} / ${r.total}`}</Text>
        <View style={{ width: 56, height: 3, borderRadius: 2, backgroundColor: withAlpha(c.foregroundMuted, 0.25), overflow: "hidden" }}>
          <View style={{ width: `${r.total ? Math.round(100 * r.done / r.total) : 0}%`, height: 3, backgroundColor: c.foregroundMuted }} />
        </View>
      </View>
      {!!r.active && <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17, marginLeft: size.slot + 8 }}>{r.active}</Text>}
    </View>;
    case "notice": return <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: size.row }}>
      <View style={{ flex: 1, height: 1, backgroundColor: withAlpha(c.border, 0.8) }} />
      {r.live ? <Spinner color={c.foregroundMuted} size={12} label={r.text} /> : <Icon name="Minimize2" size={12} color={c.foregroundMuted} />}
      <RichText plain style={{ color: c.foregroundMuted, fontSize: 12 }}>{r.text}</RichText>
      <View style={{ flex: 1, height: 1, backgroundColor: withAlpha(c.border, 0.8) }} />
    </View>;
    case "connected": return <ConnectedLine text={r.text} c={c} />;
    // Setup by conversation: the Overseer's setup tool calls as Follow-up's own cards (client/source-setup.tsx).
    case "setup": return <SetupCardView card={r.card} c={c} compact={compact} />;
    case "error": return <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
      <View style={{ width: size.slot, alignItems: "center", paddingTop: 2 }}><Icon name="CircleAlert" size={size.icon} color={c.statusDanger} /></View>
      <RichText numberOfLines={3} style={{ flex: 1, color: c.statusDanger, fontSize: 13, lineHeight: 18 }}>{r.text}</RichText>
    </View>;
  }
}

/** A run of steps: Chat Polish's merged row (ListTree, the verb, "N steps", a chevron) over a ruled column. The live run starts open. */
function RunView({ r, c, compact }: { r: Extract<TurnRow, { kind: "run" }>; c: Colors; compact: boolean }) {
  const [open, setOpen] = useState<boolean | null>(null);
  const shown = open ?? r.live;
  const n = runSteps(r);
  const label = runLabel(r);
  return <View>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: shown }} accessibilityLabel={`${label}, ${n} ${n === 1 ? "step" : "steps"}`} onPress={() => setOpen(!shown)}
      style={state => ({ ...focusRing((state as { focused?: boolean }).focused, c), flexDirection: "row", alignItems: "center", gap: 8, minHeight: compact ? 44 : size.row, borderRadius: 4 })}>
      <View style={{ width: size.slot, alignItems: "center" }}><Icon name="ListTree" size={size.icon} color={r.failed > 0 ? c.statusDanger : c.foregroundMuted} /></View>
      <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: size.verb, fontWeight: "500" }}>{label}</Text>
      {/* One meta slot, Chat Polish's rule: failures first, else the step count. */}
      <Text style={{ flexShrink: 0, color: r.failed > 0 ? c.statusDanger : c.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"] }}>{r.failed > 0 ? `${r.failed} failed` : `${n} ${n === 1 ? "step" : "steps"}`}</Text>
      <Icon name={shown ? "ChevronDown" : "ChevronRight"} size={13} color={c.foregroundMuted} />
    </Pressable>
    {shown && <View style={{ marginLeft: 8, paddingLeft: 13, borderLeftWidth: 1, borderLeftColor: withAlpha(c.border, 0.6) }}>
      {r.hidden > 0 && <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: size.row }}>{`${r.hidden} earlier ${r.hidden === 1 ? "step" : "steps"}`}</Text>}
      {r.steps.map((s, i) => <StepView key={i} s={s} c={c} />)}
    </View>}
  </View>;
}

function StepView({ s, c }: { s: TurnStep; c: Colors }) {
  const color = s.status === "failed" ? c.statusDanger : c.foregroundMuted;
  const running = s.status === "running";
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: size.row }}>
    <View style={{ width: size.slot, alignItems: "center" }}>
      <Icon name={s.icon} size={size.icon} color={running ? runningColor(c) : color} />
    </View>
    {/* The running step keeps its icon; its label carries Chat Polish's sweep (its CSS keys on data-cp-running-label). */}
    <View {...(running ? { dataSet: { cpRunningLabel: "" } } as object : {})} accessibilityLabel={running ? `${s.verb} ${s.target ?? ""}, running` : undefined} style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Text style={{ flexShrink: 0, color: s.status === "failed" ? c.statusDanger : c.foreground, fontSize: size.verb, fontWeight: "500" }}>{s.verb}</Text>
      {!!s.target && <Text numberOfLines={1} ellipsizeMode="middle" style={{ flex: 1, minWidth: 0, color: running ? c.foreground : c.foregroundMuted, fontSize: s.mono ? size.mono : size.verb, fontFamily: s.mono ? monoFamily : undefined }}>{s.target}</Text>}
    </View>
  </View>;
}

// ---------- the peek ----------

/** A peek's rows: enough for the live run and the reply, short enough that the permission and Open chat stay in view. */
const PEEK_ROWS = 8;

type Permission = Parameters<typeof PermissionBlock>[0]["p"];

/** What a peek shows: the turn, a waiting permission (Allow / Deny at equal weight), and the footer the caller asks for. */
function PeekBody({ agentId, theme, compact, onAsking, footer }: { agentId: string; theme: Theme; compact: boolean; onAsking?: (asking: boolean) => void; footer: (s: TurnState, startedAt: string | null, asking: boolean) => ReactNode }) {
  const c = theme.colors;
  // The agent's own handle, refreshed and followed (Home's), for its waiting permissions and its turn's start.
  const { handle: live, permissions } = useAgentLive(agentId);
  const handle = live!;
  const s = useTurn(agentId);
  useEffect(() => { onAsking?.(permissions.length > 0); }, [permissions.length, onAsking]);
  const [busy, setBusy] = useState<string | null>(null);
  const respond = async (p: Permission, response: { behavior: "allow" | "deny"; selectedActionId?: string }) => {
    setBusy(p.id);
    try { await handle.respondToPermission({ requestId: p.id, response: response as never }); } catch { /* the card stays; the chat has the error */ } finally { setBusy(null); }
  };
  const startedAt = (handle.activeTurn as { startedAt?: string | null } | null)?.startedAt ?? null;
  return <View style={{ gap: 10 }}>
    {s.turn ? <TurnView turn={s.turn} theme={theme} maxRows={PEEK_ROWS} compact={compact} />
      : s.error ? <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{"Couldn't load this turn. Open chat to see it."}</Text>
      : turnPhase(s) === "none" ? <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{NO_SAVED_TURN}</Text>
      : <Spinner color={c.foregroundMuted} size={12} label="Reading the agent's turn" />}
    {permissions.map(p => <PermissionBlock key={p.id} agentId={agentId} p={p} theme={theme} compact={compact} busy={busy === p.id} primary={false} note={null} flat onRespond={r => void respond(p, r)} />)}
    {footer(s, startedAt, permissions.length > 0)}
  </View>;
}

/** The footer's one line: the state the agent is in now (waiting on you outranks working). Shared by desktop and the sheet. */
function peekCaption(s: TurnState, startedAt: string | null, asking: boolean): string {
  const took = s.running ? since(startedAt, Date.now()) : null;
  if (asking) return took ? `Waiting for you · ${took}` : "Waiting for you";
  if (s.running) return took ? `Working · ${took}` : "Working";
  return turnSource(s) ?? (s.turn ? "Idle" : "");
}

function DesktopFooter({ s, startedAt, asking, theme, onOpen }: { s: TurnState; startedAt: string | null; asking: boolean; theme: Theme; onOpen?: () => void }) {
  const c = theme.colors;
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: size.row, paddingTop: 6, borderTopWidth: 1, borderTopColor: withAlpha(c.border, 0.6) }}>
    {s.running && !asking && <Spinner color={runningColor(c)} size={12} label="Working" />}
    {asking && <Icon name="ShieldQuestion" size={12} color={c.statusWarning} />}
    <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: asking ? c.statusWarning : c.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"] }}>{peekCaption(s, startedAt, asking)}</Text>
    {/* A quiet exit: the eye should end on the live step, not the button. */}
    {onOpen && <Pressable accessibilityRole="button" accessibilityLabel="Open chat" onPress={onOpen}
      style={state => ({ ...focusRing((state as { focused?: boolean }).focused, c), flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 4, paddingVertical: 2, borderRadius: 4 })}>
      {state => { const hot = (state as { hovered?: boolean; focused?: boolean }).hovered || (state as { focused?: boolean }).focused;
        return <><Text style={{ color: hot ? c.foreground : c.foregroundMuted, fontSize: 12, fontWeight: "500" }}>Open chat</Text><Icon name="ArrowUpRight" size={12} color={hot ? c.foreground : c.foregroundMuted} /></>; }}
    </Pressable>}
  </View>;
}

/** How often an open peek re-checks a pointer at rest (the layout can move the line or the peek away from it). */
const POINTER_LOOK_MS = 400;
/** The peek's timers run on a monotonic clock: wall time can jump (or, in the harness, be frozen). */
const clock = () => (globalThis as { performance?: { now(): number } }).performance?.now() ?? Date.now();

type Api = { event(e: PeekEvent): void; node(id: string, get: () => unknown): void; sheet(id: string): void; enter(id: string): boolean };
/** What a question row's peek reads: the question from the list Home already holds (no read of its own). */
export type PeekQuestion = (workspaceId: string, questionId: string) => { workspace: ListWorkspace; question: ListQuestion } | null;
type Host = { api: Api; compact: boolean; chatBeside: string | null; questions: PeekQuestion | null; lines: boolean };
const PeekContext = createContext<Host | null>(null);
type Rect = { left: number; top: number; right: number; bottom: number; width: number; height: number };
const rectOf = (node: unknown): Rect | null => (node as { getBoundingClientRect?(): Rect } | null)?.getBoundingClientRect?.() ?? null;

export type PeekLineProps = { onHoverIn?: () => void; onHoverOut?: () => void; onFocus?: () => void; onBlur?: () => void; onPress?: () => void; onKeyDown?: (e: { key: string; altKey?: boolean; preventDefault?(): void }) => void };

/**
 * A line's peek handlers, or null where it doesn't peek: no host above it, no agent, or the agent's turn already on
 * screen (shared/peek.ts `timelineOnScreen`). `node` returns the line's element, for placing the peek. Desktop lines
 * get hover and focus intent; phone lines get a tap that opens the sheet (spread it over the line's own onPress).
 */
export function usePeekLine(agentId: string | null | undefined, node: () => unknown): PeekLineProps | null {
  const host = useContext(PeekContext);
  const on = useMarked(agentId);
  const ref = useRef(node); ref.current = node;
  return useMemo(() => {
    if (!host || !host.lines || !agentId || timelineOnScreen(agentId, { marked: on ? new Set([agentId]) : new Set(), chatBeside: host.chatBeside })) return null;
    const { api } = host;
    if (host.compact) return { onPress: () => api.sheet(agentId) };
    return {
      onHoverIn: () => { api.node(agentId, () => ref.current()); api.event({ type: "enter", id: agentId, t: clock() }); },
      onHoverOut: () => api.event({ type: "leave", t: clock() }),
      onFocus: () => { api.node(agentId, () => ref.current()); api.event({ type: "focus", id: agentId, t: clock() }); },
      onBlur: () => api.event({ type: "blur", t: clock() }),
      // The keyboard way in: → (or Alt+↓) moves focus into this line's open peek; Esc there closes it and returns here.
      onKeyDown: e => { if ((e.key === "ArrowRight" || (e.altKey && e.key === "ArrowDown")) && api.enter(agentId)) e.preventDefault?.(); },
    };
  }, [host, agentId, on]);
}

/**
 * Read on a question row (client/row-chips.tsx): opens that question's card where the host shows peeks, now, pinned
 * (shared/peek.ts "pin"): beside the row on desktop Home, the sheet on a phone and in the sidebar view. Null without a
 * host that can show questions; the caller then opens the row.
 */
export function usePeekOpen(): ((id: string, node: () => unknown) => void) | null {
  const host = useContext(PeekContext);
  return useMemo(() => {
    if (!host?.questions) return null;
    const { api } = host;
    return (id: string, node: () => unknown) => { if (host.compact) { api.sheet(id); return; } api.node(id, node); api.event({ type: "pin", id }); };
  }, [host]);
}

/** Closes this host's peek (a cut option's hover card opens beside the row, where the peek would sit). Null without a host. */
export function usePeekClose(): (() => void) | null {
  const host = useContext(PeekContext);
  return useMemo(() => host ? () => host.api.event({ type: "close" }) : null, [host]);
}

/** A question in the peek or the sheet: its id and title, then the card itself (the same QuestionBody as everywhere). */
function QuestionPeek({ id, theme, compact, questions, onGone }: { id: string; theme: Theme; compact: boolean; questions: PeekQuestion; onGone: () => void }) {
  const c = theme.colors;
  const at = questionOfPeek(id);
  const found = at ? questions(at.workspaceId, at.questionId) : null;
  // Answered (from the chips, the card itself or elsewhere), withdrawn or gone: the peek has nothing left to show.
  const gone = !found || !!found.question.answer || !!found.question.closed;
  useEffect(() => { if (gone) onGone(); }, [gone, onGone]);
  if (!found || gone) return null;
  const { workspace, question } = found;
  return <View style={{ gap: 10 }}>
    <QuestionTitle accessibilityRole="header" question={question} colors={c} style={{ color: c.foreground, fontSize: 14, lineHeight: 20, fontWeight: "600" }} />
    <QuestionBody workspace={workspace} question={question} theme={theme} compact={compact} dismissAt="foot" onClose={onGone} />
  </View>;
}

/**
 * Where lines peek: one peek at a time per surface, drawn in FloatingSurface's nonmodal mode inside this host's box.
 * `where`: "panel" opens under the line, the panel's width; "main" (Home) opens beside the row, 440 wide.
 * Not a portal: React Native Web's Modal traps focus (it moves focus into itself when it opens and pulls any outside
 * focus back), so a peek opened by hovering would take the cursor out of whatever the developer is typing in.
 * `names`: the line's title, for the phone sheet's header.
 */
export function PeekHost({ where, theme, compact, openAgent, names, chatBeside = null, enabled = true, questions = null, lines = true, children }: {
  where: "panel" | "main"; theme: Theme; compact: boolean; openAgent?: (agentId: string) => void; names?: (agentId: string) => string;
  chatBeside?: string | null; enabled?: boolean;
  /** A list with question rows (Home, the sidebar view): their peek and Read show the question card (shared/peek.ts questionPeekId). */
  questions?: PeekQuestion | null;
  /** false: only Read opens anything here (the sidebar view, Home on a phone): a row's own tap keeps opening the row. */
  lines?: boolean; children: ReactNode;
}) {
  const c = theme.colors;
  const [state, dispatch] = useReducer(peekStep, PEEK_CLOSED);
  const nodes = useRef(new Map<string, () => unknown>());
  const hostRef = useRef<View>(null);
  const peekRef = useRef<unknown>(null);
  const [sheet, setSheet] = useState<string | null>(null);
  const [line, setLine] = useState<{ top: number; bottom: number; right: number; boxLeft: number; boxWidth: number; room: number } | null>(null);
  const [height, setHeight] = useState(0);
  const openRef = useRef<string | null>(null);
  const api = useMemo<Api>(() => ({
    event: dispatch, node: (id, get) => { nodes.current.set(id, get); }, sheet: setSheet,
    enter: id => {
      if (openRef.current !== id) return false;
      const root = peekRef.current as { querySelector?(q: string): { focus?(): void } | null } | null;
      const target = root?.querySelector?.('button, [role="button"], [tabindex]:not([tabindex="-1"])');
      if (!target?.focus) return false;
      dispatch({ type: "peekEnter", t: clock() }); target.focus(); return true;
    },
  }), []);
  const value = useMemo<Host>(() => ({ api, compact, chatBeside, questions, lines }), [api, compact, chatBeside, questions, lines]);
  const close = useCallback(() => dispatch({ type: "close" }), []);
  // Esc (or a click outside) from inside the peek hands focus back to the line it came from.
  const closeAndReturn = useCallback(() => {
    const id = openRef.current;
    const doc = (globalThis as { document?: { activeElement?: unknown } }).document;
    const within = !!(peekRef.current as { contains?(n: unknown): boolean } | null)?.contains?.(doc?.activeElement);
    dispatch({ type: "close" });
    if (within && id) (nodes.current.get(id)?.() as { focus?(): void } | null)?.focus?.();
  }, []);
  // One timer: the next pending open or grace close. It ticks only once the deadline has passed on the clock: a timer
  // that fires early (browsers do, by up to ~1 ms) waits again for what is left, since an early tick would change
  // nothing and leave nothing armed (invariant 151).
  useEffect(() => {
    const first = peekWait(state, clock());
    if (first === null) return;
    let id: ReturnType<typeof setTimeout>;
    const fire = () => {
      const now = clock();
      const wait = peekWait(state, now);
      if (wait === null) return;
      if (wait > 0) { id = setTimeout(fire, wait); return; }
      dispatch({ type: "tick", t: now });
    };
    id = setTimeout(fire, first);
    return () => clearTimeout(id);
  }, [state]);
  // Place it when it opens (or another line takes over).
  useEffect(() => {
    if (!state.open) { setLine(null); setHeight(0); return; }
    const r = rectOf(nodes.current.get(state.open)?.());
    const box = rectOf(hostRef.current);
    if (!r || !box) { dispatch({ type: "close" }); return; }
    const vh = (globalThis as { innerHeight?: number }).innerHeight ?? box.bottom;
    setLine({ top: r.top, bottom: r.bottom, right: r.right, boxLeft: box.left, boxWidth: box.width, room: Math.min(box.bottom, vh) - r.bottom });
  }, [state.open, where]);
  // A click elsewhere or a scroll closes it (the line it hangs from moved).
  useEffect(() => {
    if (!state.open || Platform.OS !== "web") return;
    const doc = (globalThis as { document?: { addEventListener(t: string, f: (e: { target: unknown }) => void, o?: boolean): void; removeEventListener(t: string, f: (e: { target: unknown }) => void, o?: boolean): void } }).document;
    const inside = (t: unknown) => !!(peekRef.current as { contains?(n: unknown): boolean } | null)?.contains?.(t);
    const down = (e: { target: unknown }) => { if (!inside(e.target)) dispatch({ type: "close" }); };
    // Only a scroll that moves the line it hangs from: live lists and chats fire scroll events without moving it.
    const line = nodes.current.get(state.open)?.();
    const at = rectOf(line)?.top ?? null;
    const scroll = (e: { target: unknown }) => { const top = rectOf(line)?.top ?? null; if (!inside(e.target) && at !== null && (top === null || Math.abs(top - at) > 4)) dispatch({ type: "close" }); };
    doc?.addEventListener("pointerdown", down, true); doc?.addEventListener("scroll", scroll, true);
    return () => { doc?.removeEventListener("pointerdown", down, true); doc?.removeEventListener("scroll", scroll, true); };
  }, [state.open]);
  // Where the pointer is, read from the document while a peek is open or arming (invariant 151,
  // an-open-peek-closes-when-the-pointer-is-away): a hover event the line or the peek misses (a node replaced under
  // the pointer, React Native Web's nested-Pressable hover lock) must not keep it open, so the peek never waits on one
  // leave event. Each move is hit-tested against the open line, the arming line and the peek (at most once a
  // frame), and again every POINTER_LOOK_MS for a pointer at rest while the layout moves. Focus on the line or in the
  // peek holds it (keyboard entry): there the pointer decides nothing.
  const pendingId = state.pending?.id ?? null;
  useEffect(() => {
    if ((!state.open && !pendingId) || Platform.OS !== "web") return;
    type Listen = { addEventListener(t: string, f: (e: PointerLike) => void, o?: object): void; removeEventListener(t: string, f: (e: PointerLike) => void, o?: object): void };
    type PointerLike = { clientX: number; clientY: number; pointerType?: string; relatedTarget?: unknown; type: string };
    const g = globalThis as unknown as { document?: Listen & { activeElement?: unknown }; requestAnimationFrame?(f: () => void): number; cancelAnimationFrame?(id: number): void };
    const doc = g.document;
    if (!doc) return;
    const open = state.open;
    let at: { x: number; y: number } | null = null;
    let frame: number | null = null;
    const held = () => {
      const active = doc.activeElement;
      const line = open ? nodes.current.get(open)?.() as { contains?(n: unknown): boolean } | null : null;
      return !!active && (!!(peekRef.current as { contains?(n: unknown): boolean } | null)?.contains?.(active) || !!line?.contains?.(active));
    };
    const box = (node: unknown) => { const r = rectOf(node); return r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom } : null; };
    const look = () => {
      frame = null;
      if (!at || held()) return;
      dispatch({ type: "pointer", where: pointerWhere(at, { line: open ? box(nodes.current.get(open)?.()) : null, pending: pendingId ? box(nodes.current.get(pendingId)?.()) : null, peek: open ? box(peekRef.current) : null }), t: clock() });
    };
    const move = (e: PointerLike) => {
      if (e.pointerType === "touch") return;
      at = { x: e.clientX, y: e.clientY };
      if (frame === null) frame = g.requestAnimationFrame ? g.requestAnimationFrame(look) : (look(), null);
    };
    // The pointer left the window: away, wherever it was last seen.
    const out = (e: PointerLike) => { if (e.relatedTarget == null && e.pointerType !== "touch" && !held()) { at = null; dispatch({ type: "pointer", where: "away", t: clock() }); } };
    const opts = { capture: true, passive: true };
    doc.addEventListener("pointermove", move, opts); doc.addEventListener("pointerout", out, opts);
    const timer = open ? setInterval(look, POINTER_LOOK_MS) : null;
    return () => {
      doc.removeEventListener("pointermove", move, opts); doc.removeEventListener("pointerout", out, opts);
      if (timer) clearInterval(timer);
      if (frame !== null) g.cancelAnimationFrame?.(frame);
    };
  }, [state.open, pendingId]);
  // An agent whose turn comes on screen (its row was selected, say) loses its peek: one predicate, also for an open one.
  const marked = useMarkedOnScreen();
  const shown = state.open && !timelineOnScreen(state.open, { marked, chatBeside }) ? state.open : null;
  useEffect(() => { if (state.open && !shown) dispatch({ type: "close" }); }, [state.open, shown]);
  const onAsking = useCallback((on: boolean) => dispatch({ type: "asking", on, t: clock() }), []);
  const closeSheet = useCallback(() => setSheet(null), []);
  const coversRef = useRef(false);
  useEffect(() => { if (coversRef.current) dispatch({ type: "close" }); });
  const questionOpen = !!shown && !!questionOfPeek(shown);
  useEffect(() => { if (questionOpen) onAsking(true); }, [questionOpen, shown, onAsking]);
  if (!enabled) return <>{children}</>;
  const open = shown;
  openRef.current = open;
  // A question's peek is a form: once the pointer is in it, it stays (the permission rule), so typing a note never loses it.
  const asked = !!open && !!questionOfPeek(open);
  // Panel: under the line (above it when there's little room). Main: beside the row, level with it when it fits, else
  // ending at the row's bottom edge (never flipped a whole peek-height away from it).
  const vh = (globalThis as { innerHeight?: number }).innerHeight ?? 0;
  // Panel: below the line when the measured peek fits there, else wholly above it (never on top of the line).
  const below = (l: NonNullable<typeof line>) => ({ x: l.boxLeft + 8, y: !height || l.room >= height + 8 ? l.bottom + 4 : Math.max(8, l.top - 4 - height), width: where === "main" ? Math.min(440, l.boxWidth - 16) : Math.max(240, l.boxWidth - 16) });
  // Main with no room beside the row (a narrow pane): the panel's placement instead of covering the row.
  const beside = !!line && line.right + 8 + 440 <= line.boxLeft + line.boxWidth;
  const anchor = !line ? null : where === "main" && beside
    ? { x: line.right + 8, y: !height || line.top + height <= vh - 8 ? line.top : line.bottom, width: 440 }
    : below(line);
  // A question's card can be as tall as the window: off to the side it fits neither below nor above the row and would
  // land on it, so there it is capped to the larger side's room (the row and its chips stay in view).
  // No room beside the row: a question opened by a rest or focus would cover the rows below, so it shuts (Read reopens it).
  const covers = !!line && !questionPeekAllowed(state, { beside: where === "main" && beside });
  coversRef.current = covers;
  const sideRoom = asked && line && !(where === "main" && beside) ? Math.max(160, line.room - 16, line.top - 16) : null;
  const openChat = (id: string) => openAgent ? () => { dispatch({ type: "close" }); setSheet(null); openAgent(id); } : undefined;
  return <PeekContext.Provider value={value}>
    <View ref={hostRef} style={{ flex: 1, minHeight: 0 }}>
      {children}
      {open && anchor && !covers && <FloatingSurface modal={false} anchor={{ x: anchor.x, y: anchor.y }} width={anchor.width} onClose={closeAndReturn} role="region" label={asked ? "Question" : `${names?.(open) ?? "Agent"}: current turn`} contentRef={peekRef} onSize={sz => setHeight(h => Math.abs(h - sz.height) > 1 ? sz.height : h)}
        dataSet={{ followPeek: open }}
        style={{ backgroundColor: isLight(c) ? c.surface0 : c.surface1, borderRadius: 10, maxHeight: asked ? sideRoom ?? Math.max(320, vh - 32) : 520, ...raised(c), ...(Platform.OS === "web" ? { boxShadow: `${(raised(c) as { boxShadow: string }).boxShadow}, 0px 8px 24px rgba(0, 0, 0, ${isLight(c) ? 0.12 : 0.4})` } as object : {}) }}>
        {/* The peek's DOM hover (invariant 287): a Pressable's hover here ended as the pointer reached a button inside
            (Open chat, an option), and the peek started closing under it. */}
        <View {...(hoverWithinProps(inside => dispatch({ type: inside ? "peekEnter" : "peekLeave", t: clock() })) as object)} style={{ padding: 12 }}>
          {asked && questions ? <QuestionPeek key={open} id={open} theme={theme} compact={false} questions={questions} onGone={closeAndReturn} />
            : <PeekBody key={open} agentId={open} theme={theme} compact={false} onAsking={onAsking} footer={(s, startedAt, asking) => <DesktopFooter s={s} startedAt={startedAt} asking={asking} theme={theme} onOpen={openChat(open)} />} />}
        </View>
      </FloatingSurface>}
      {sheet && questions && questionOfPeek(sheet) && <Modal title={(() => { const at = questionOfPeek(sheet)!; const f = questions(at.workspaceId, at.questionId); return f ? f.question.title : "Question"; })()}
        open onOpenChange={closesDialog(() => setSheet(null))}>
        <Modal.Content contentContainerStyle={{ padding: compact ? 16 : 20 }}>
          <QuestionPeek key={sheet} id={sheet} theme={theme} compact questions={questions} onGone={closeSheet} />
        </Modal.Content>
      </Modal>}
      {compact && sheet && !questionOfPeek(sheet) && <Modal title={names?.(sheet) ?? "Agent"} open onOpenChange={o => { if (!o) setSheet(null); }}>
        <Modal.Content>
          <PeekBody key={sheet} agentId={sheet} theme={theme} compact footer={(s, startedAt, asking) => <>
            {!!peekCaption(s, startedAt, asking) && <Text style={{ color: asking ? c.statusWarning : c.foregroundMuted, fontSize: 13 }}>{peekCaption(s, startedAt, asking)}</Text>}
            {openChat(sheet) && <Button theme={theme} compact grow kind="primary" icon="ArrowUpRight" title="Open chat" onPress={openChat(sheet)!} />}
          </>} />
        </Modal.Content>
      </Modal>}
    </View>
  </PeekContext.Provider>;
}
