// Setup by conversation (docs/morning-brief.md#setup-by-conversation): the Overseer's setup tools draw as these cards
// in its chat (shared/turn.ts folds each call into a `setup` row), never as raw tool output. The panel provides what a
// card's buttons need (SetupProvider); anywhere else (a peek) a card is read-only.
//
// Invariant 340 setup-changes-config-only-after-confirm: Apply is the developer's click on the exact command shown.
// Invariant 341 sign-in-callback-is-local-and-single-use: the pasted address goes to the server, which checks it.
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useRoutedRpc } from "./fleet";
import { Platform, View, type TextStyle } from "react-native";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { regenerateDayRpc, setCompassRpc, sourceConnectRpc, sourceSetupStartRpc, sourceSetupStateRpc, sourceSignInRpc } from "../shared/contracts";
import { errorText } from "../shared/errors";
import { CONNECTORS_URL, EXPLAIN_FOOT, signInButtons, stateInline, VALUE_LINES, VALUE_MORE_FROM, type SetupCard } from "../shared/source-setup";
import { Button, IconButton, Switch, text, type Theme } from "./kit";
import { Field } from "./field";
import { CopyButton } from "./copy-text";
import { Pressable, Text } from "./text";
import { openLinkQuietly } from "./open-link";
import { withAlpha, type Colors } from "./theme";

const stateKey = ["follow-up", "source-setup-state"];

// Opening the Overseer panel from anywhere (Settings, New, Home's invite): index.client.tsx registers how.
let openPanel: () => void = () => undefined;
export function registerOpenOverseer(open: () => void): () => void { openPanel = open; return () => { if (openPanel === open) openPanel = () => undefined; }; }
export const openOverseerPanel = () => openPanel();
// The Assistant's real chat with today's panel beside it (docs/assistant-cards.md, Part 2); false where Paseo can't.
let openChat: () => boolean = () => false;
export function registerOpenAssistantChat(open: () => boolean): () => void { openChat = open; return () => { if (openChat === open) openChat = () => false; }; }
export const openAssistantChat = () => openChat();
// Setup's state moved (a start, an Apply, Build today's message): every reader reads it again. No query client needed
// by the writers, so a surface outside one (New's dialog in its tests) can start setup too.
const moved = new Set<() => void>();
const stateMoved = () => { for (const f of moved) f(); };
export type SetupStateView = { startedAt: string | null; finishedAt: string | null; active: boolean; tested: Record<string, string>; applied: Record<string, string> };

/** Setup's own state: whether it is running (the panel's layout), each server's tested line, what Apply added. */
export function useSetupState(enabled = true): SetupStateView | null {
  const read = useRoutedRpc(sourceSetupStateRpc);
  const q = useQuery({ queryKey: stateKey, queryFn: () => read({}), enabled, staleTime: 15_000 });
  const refetch = q.refetch;
  useEffect(() => { if (!enabled) return; const f = () => void refetch(); moved.add(f); return () => { moved.delete(f); }; }, [enabled, refetch]);
  return q.data ?? null;
}

/**
 * Set up (the invite, Settings → Sources, New's Linear line, the message's footer): starts the Overseer if needed (the
 * click is the consent), asks it to set up the developer's sources, then opens its panel.
 */
export function useStartSetup(open: () => void = openOverseerPanel): { start: () => Promise<void>; starting: boolean } {
  const call = useRoutedRpc(sourceSetupStartRpc);
  const toast = useToast();
  const [starting, setStarting] = useState(false);
  const start = async () => {
    if (starting) return;
    setStarting(true);
    try { await call({}); stateMoved(); open(); }
    catch (e) { toast.error(errorText(e)); }
    finally { setStarting(false); }
  };
  return { start, starting };
}

type SetupCtx = { theme: Theme; send: (words: string) => Promise<void> };
const Ctx = createContext<SetupCtx | null>(null);
/** The Overseer panel: what a setup card's buttons do (tell the Overseer what happened, so it carries on). */
export function SetupProvider({ theme, send, children }: SetupCtx & { children: ReactNode }) {
  return <Ctx.Provider value={{ theme, send }}>{children}</Ctx.Provider>;
}

const mono = "ui-monospace, Menlo, monospace";
/** Every setup card's frame: the panel scrolls the newest one into view (web). */
export const SETUP_CARD_ID = "follow-up-setup-card";
const clock = (iso: string) => { try { return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); } catch { return ""; } };

function Frame({ c, compact, icon, title, tone, children }: { c: Colors; compact: boolean; icon: string; title: string; tone?: string; children?: ReactNode }) {
  const t = text(c, compact);
  return <View testID={SETUP_CARD_ID} style={{ borderWidth: 1, borderColor: tone ?? c.border, borderRadius: 10, backgroundColor: c.surface1, padding: compact ? 14 : 12, gap: 10 }}>
    <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
      <View style={{ width: 24, height: 24, borderRadius: 6, backgroundColor: c.surface2, alignItems: "center", justifyContent: "center" }}><Icon name={icon} size={13} color={c.foreground} /></View>
      <Text accessibilityRole="header" style={[t.label, { flex: 1 }]}>{title}</Text>
    </View>
    {children}
  </View>;
}

// A long token (a URL, a JSON blob) breaks instead of widening the card (web; native wraps on its own).
const breaks: TextStyle = Platform.OS === "web" ? { overflowWrap: "anywhere", wordBreak: "break-word" } as unknown as TextStyle : {};
const breaksAll: TextStyle = Platform.OS === "web" ? { whiteSpace: "pre-wrap", overflowWrap: "anywhere", wordBreak: "break-all" } as unknown as TextStyle : {};

/** A small text toggle under a value: More / Less, Details / Hide details. */
function Toggle({ c, open, label, openLabel, onPress }: { c: Colors; open: boolean; label: string; openLabel: string; onPress: () => void }) {
  return <Pressable accessibilityRole="button" aria-expanded={open} accessibilityLabel={open ? openLabel : label} onPress={onPress} hitSlop={8}
    style={{ alignSelf: "flex-start", minHeight: 24, justifyContent: "center" }}>
    <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontWeight: "600", textDecorationLine: "underline" }}>{open ? openLabel : label}</Text>
  </Pressable>;
}

/** A value that wraps (long tokens break), clamped to VALUE_LINES lines with More once it is long. */
function LongText({ c, style, children }: { c: Colors; style: TextStyle | TextStyle[]; children: string }) {
  const [open, setOpen] = useState(false);
  const long = children.length > VALUE_MORE_FROM;
  return <View style={{ gap: 2, minWidth: 0 }}>
    <Text selectable numberOfLines={long && !open ? VALUE_LINES : undefined} style={[...(Array.isArray(style) ? style : [style]), breaks]}>{children}</Text>
    {long && <Toggle c={c} open={open} label="More" openLabel="Less" onPress={() => setOpen(v => !v)} />}
  </View>;
}

/**
 * One server's row on a setup card. The name never shrinks: a short state sits on the right; a long one (an error)
 * goes under the name, wrapped and clamped (stateInline). `more` is a failure's whole message, behind Details.
 */
function Line({ c, compact, name, via, state, tone, detail, more }: { c: Colors; compact: boolean; name: string; via?: string | null; state: string; tone: "ok" | "warn" | "off"; detail?: string | null; more?: string | null }) {
  const t = text(c, compact);
  const [details, setDetails] = useState(false);
  const col = tone === "ok" ? c.statusSuccess : tone === "warn" ? c.statusWarning : c.foregroundMuted;
  const inline = stateInline(state);
  return <View accessible accessibilityLabel={[name, via, detail, state].filter(Boolean).join(", ")} style={{ flexDirection: "row", gap: 10, alignItems: "flex-start", paddingVertical: 4 }}>
    <View style={{ height: compact ? 20 : 18, justifyContent: "center" }}><Icon name={tone === "ok" ? "CircleCheck" : tone === "warn" ? "CircleAlert" : "CircleDashed"} size={14} color={col} /></View>
    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
      <View style={{ flexDirection: "row", gap: 10, alignItems: "flex-start" }}>
        <Text style={[t.body, breaks, { flex: 1, minWidth: 0 }]}>{name}{via ? <Text style={t.meta}>{`  ${via}`}</Text> : null}</Text>
        {inline && !!state && <Text style={[t.meta, { color: col, flexShrink: 0, lineHeight: compact ? 20 : 18 }]}>{state}</Text>}
      </View>
      {!!detail && <LongText c={c} style={t.meta}>{detail}</LongText>}
      {!inline && <LongText c={c} style={[t.meta, { color: col }]}>{state}</LongText>}
      {!!more && <Toggle c={c} open={details} label="Details" openLabel="Hide details" onPress={() => setDetails(v => !v)} />}
      {!!more && details && <View style={{ padding: 8, borderRadius: 6, backgroundColor: c.surface2 }}>
        <Text selectable style={[t.small, { fontFamily: mono }, breaksAll]}>{more}</Text>
        <View style={{ flexDirection: "row", justifyContent: "flex-end" }}><CopyButton text={more} colors={c} compact={compact} /></View>
      </View>}
    </View>
  </View>;
}

/** One setup tool call as its card. */
export function SetupCardView({ card, c, compact }: { card: SetupCard; c: Colors; compact: boolean }) {
  const t = text(c, compact);
  switch (card.kind) {
    case "found": return <View style={{ gap: 12 }}>
      {card.explain && <Frame c={c} compact={compact} icon="Sparkles" title="What connecting gives you">
        {card.explain.map(e => <View key={e.kind} style={{ gap: 1 }}><Text style={t.label}>{e.kind}</Text><Text style={t.meta}>{e.gives}</Text></View>)}
        <Text style={t.meta}>{EXPLAIN_FOOT}</Text>
      </Frame>}
      <Frame c={c} compact={compact} icon="Search" title="What I found on this machine">
        {card.found.length ? card.found.map(f => <Line key={f.server} c={c} compact={compact} name={f.label} via={f.via} detail={f.tested ?? f.kind ?? null} state={f.state} tone={f.tone} />)
          : <Text style={t.meta}>No servers yet. Tell me which tools you use and I'll connect them.</Text>}
        {!!card.github && (() => { const [state, ...rest] = card.github.split(": "); return <Line c={c} compact={compact} name="GitHub" state={rest.length ? state : ""} detail={rest.length ? rest.join(": ") : card.github} tone={/^Already on/.test(card.github) ? "ok" : "off"} />; })()}
      </Frame>
    </View>;
    case "test": return <Frame c={c} compact={compact} icon="FlaskConical" title={`Tested ${card.label} with one read`}>
      <Line c={c} compact={compact} name={card.label} state={card.line} tone={card.ok ? "ok" : "warn"} more={card.ok ? null : card.detail} />
    </Frame>;
    case "connect": return <ConnectCard card={card} c={c} compact={compact} />;
    case "applied": return <Frame c={c} compact={compact} icon="CircleCheck" title={`${card.name} added${card.line ? ` · ${card.line}` : ""}`}>
      <Text selectable style={t.meta}>{`Applied ${clock(card.at)} · ${card.command}`}</Text>
    </Frame>;
    case "sign-in": return <SignInCard card={card} c={c} compact={compact} />;
    case "ready": return <ReadyCard card={card} c={c} compact={compact} />;
  }
}

function ConnectCard({ card, c, compact }: { card: Extract<SetupCard, { kind: "connect" }>; c: Colors; compact: boolean }) {
  const t = text(c, compact);
  const ctx = useContext(Ctx);
  const state = useSetupState(!!ctx);
  const apply = useRoutedRpc(sourceConnectRpc);
  const toast = useToast();
  const [busy, setBusy] = useState<"apply" | "cancel" | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const added = state?.applied[card.name] ?? null;
  const onApply = async () => {
    if (!ctx || busy) return; setBusy("apply");
    try {
      await apply(card.change as never);
      stateMoved();
      await ctx.send(`I applied it: ${card.name} is added.`);
    } catch (e) { toast.error(errorText(e)); } finally { setBusy(null); }
  };
  const onCancel = async () => {
    if (!ctx || busy) return; setBusy("cancel");
    try { await ctx.send(`Cancel that: don't add ${card.name}.`); setCancelled(true); } catch (e) { toast.error(errorText(e)); } finally { setBusy(null); }
  };
  return <Frame c={c} compact={compact} icon="FilePen" title={`Connect ${card.name}`}>
    <View style={{ backgroundColor: c.surface0, borderRadius: 6, borderWidth: 1, borderColor: c.border, padding: 10 }}>
      <Text selectable style={{ fontFamily: mono, fontSize: 12, lineHeight: 18, color: c.foreground }}>{card.command}</Text>
      <View style={{ flexDirection: "row", justifyContent: "flex-end" }}><CopyButton text={card.command} colors={c} compact={compact} /></View>
    </View>
    <Text style={t.meta}>{`Changes your Claude Code settings: ${card.scope}. Nothing is read until you turn it on.`}</Text>
    {added ? <Line c={c} compact={compact} name="Added" state={clock(added)} tone="ok" />
      : cancelled ? <Text style={t.meta}>Cancelled. Nothing changed.</Text>
      : ctx ? <View style={{ flexDirection: "row", gap: 8 }}>
        <Button theme={ctx.theme} compact={compact} kind="primary" icon="Check" title="Apply" accessibilityHint={`Runs ${card.command}`} loading={busy === "apply"} disabled={!!busy} onPress={() => void onApply()} />
        <Button theme={ctx.theme} compact={compact} title="Cancel" loading={busy === "cancel"} disabled={!!busy} onPress={() => void onCancel()} />
      </View> : null}
  </Frame>;
}

function SignInCard({ card, c, compact }: { card: Extract<SetupCard, { kind: "sign-in" }>; c: Colors; compact: boolean }) {
  const t = text(c, compact);
  const ctx = useContext(Ctx);
  const finish = useRoutedRpc(sourceSignInRpc);
  const toast = useToast();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [signed, setSigned] = useState(card.done);
  if (signed) return <Frame c={c} compact={compact} icon="KeyRound" title={`${card.label} is signed in`}>
    <Line c={c} compact={compact} name={card.label} state={card.line ?? "Signed in"} tone="ok" />
  </Frame>;
  const url = card.connector ? CONNECTORS_URL : card.url;
  const shownUrl = url.replace(/^https?:\/\//, "");
  // the sign-in card shows only the button that applies: Finish sign-in once an address is pasted, else I signed in.
  const buttons = signInButtons(card, typed);
  const onSigned = async () => {
    if (!ctx || busy) return; setBusy(true);
    try { await ctx.send(`I signed in to ${card.label}.`); } catch (e) { toast.error(errorText(e)); } finally { setBusy(false); }
  };
  const onFinish = async () => {
    if (!ctx || busy) return; setBusy(true);
    try {
      await finish({ server: card.server, callback: typed.trim() });
      setSigned(true); setTyped("");
      await ctx.send(`I signed in to ${card.label}.`);
    } catch (e) { toast.error(errorText(e)); } finally { setBusy(false); }
  };
  return <Frame c={c} compact={compact} icon="KeyRound" title={`${card.label} needs a sign-in`} tone={withAlpha(c.statusWarning, 0.55)}>
    <Text style={t.body}>{card.connector
      ? `Sign in on claude.ai from any browser: open Connectors, find ${card.label} and connect it.`
      : `This machine has no browser. Open this link on your laptop or phone and sign in to ${card.label} there:`}</Text>
    {compact ? <View style={{ gap: 6 }}>
      {ctx && <View style={{ flexDirection: "row", gap: 8 }}>
        <Button theme={ctx.theme} compact icon="ExternalLink" title="Open sign-in page" onPress={() => openLinkQuietly(url)} />
        <Button theme={ctx.theme} compact icon="Copy" title="Copy link" onPress={() => void copyText(url).then(() => toast.show("Link copied"), () => undefined)} />
      </View>}
      <Text selectable numberOfLines={1} style={t.meta}>{shownUrl}</Text>
    </View> : <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
      <Text accessibilityRole="link" numberOfLines={1} onPress={() => openLinkQuietly(url)} style={[t.body, { color: c.accent, textDecorationLine: "underline", flexShrink: 1 }]}>{shownUrl}</Text>
      {ctx && <IconButton theme={ctx.theme} compact={compact} icon="Copy" label="Copy link" onPress={() => void copyText(url).then(() => toast.show("Link copied"), () => undefined)} />}
    </View>}
    {card.paste && ctx && <View style={{ gap: 6 }}>
      <Text style={t.meta}>Sign-in ended on a page that didn't load? Paste its address here:</Text>
      <Field accessibilityLabel="The address the sign-in ended on" value={typed} onChangeText={setTyped} autoCapitalize="none" autoCorrect={false}
        placeholder="http://localhost:…/callback?code=…" placeholderTextColor={c.foregroundMuted}
        style={{ minHeight: compact ? 44 : 32, borderWidth: 1, borderColor: c.border, borderRadius: 6, paddingHorizontal: 10, backgroundColor: c.surface0, color: c.foreground, fontSize: compact ? 14 : 13 }} />
    </View>}
    {ctx && <View style={{ flexDirection: "row" }}>
      {buttons.includes("finish")
        ? <Button theme={ctx.theme} compact={compact} kind="primary" icon="Check" title="Finish sign-in" loading={busy} onPress={() => void onFinish()} />
        : <Button theme={ctx.theme} compact={compact} icon="RefreshCw" title="I signed in" accessibilityHint="Tells the Assistant, which tests the source again" loading={busy} onPress={() => void onSigned()} />}
    </View>}
  </Frame>;
}

function ReadyCard({ card, c, compact }: { card: Extract<SetupCard, { kind: "ready" }>; c: Colors; compact: boolean }) {
  const t = text(c, compact);
  const ctx = useContext(Ctx);
  const state = useSetupState(!!ctx);
  const setOn = useRoutedRpc(setCompassRpc);
  const regenerate = useRoutedRpc(regenerateDayRpc);
  const finish = useRoutedRpc(sourceSetupStateRpc);
  const toast = useToast();
  const [on, setOnState] = useState<Record<string, boolean>>(() => Object.fromEntries(card.rows.map(r => [r.id, r.on])));
  const [busy, setBusy] = useState(false);
  const [builtHere, setBuilt] = useState(false);
  // a redraw or a reopened panel keeps "built": the server records when setup finished.
  const built = builtHere || (!!state?.finishedAt && (!state.startedAt || state.finishedAt >= state.startedAt));
  const onBuild = async () => {
    if (!ctx || busy) return; setBusy(true);
    try {
      await setOn({ inputs: { on } });
      await regenerate({});
      await finish({ finish: true });
      stateMoved();
      setBuilt(true);
      toast.show("Building today's message", { variant: "success" });
    } catch (e) { toast.error(errorText(e)); } finally { setBusy(false); }
  };
  return <Frame c={c} compact={compact} icon="ToggleRight" title="Ready: what your day reads">
    {card.rows.map(r => {
      const tested = r.id.startsWith("mcp:") ? state?.tested[r.id.slice(4)] ?? null : null;
      return <View key={r.id} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <View style={{ flex: 1, minWidth: 0 }}><Text style={t.label}>{r.label}</Text>{!!tested && <Text style={t.meta}>{tested}</Text>}</View>
        {ctx && !built ? <Switch theme={ctx.theme} compact={compact} label="" accessibilityLabel={r.label} value={!!on[r.id]} onChange={v => setOnState(s => ({ ...s, [r.id]: v }))} />
          : <Text style={t.meta}>{on[r.id] ? "On" : "Off"}</Text>}
      </View>;
    })}
    {ctx && (built ? <Line c={c} compact={compact} name="Today's message" state="Building" tone="ok" />
      : <View style={{ flexDirection: "row" }}><Button theme={ctx.theme} compact={compact} kind="primary" icon="Sparkles" title="Build today's message" loading={busy} onPress={() => void onBuild()} /></View>)}
  </Frame>;
}

/** Settings → Sources' top card: setup's entry point there. */
export function SetupEntryCard({ theme, compact, open = openOverseerPanel }: { theme: Theme; compact: boolean; open?: () => void }) {
  const c = theme.colors; const t = text(c, compact);
  const { start, starting } = useStartSetup(open);
  return <View style={{ borderWidth: 1, borderColor: withAlpha(c.accent, 0.5), backgroundColor: withAlpha(c.accent, 0.07), borderRadius: 10, padding: 14, gap: 8 }}>
    <Text accessibilityRole="header" style={t.label}>Let the Assistant connect your tools</Text>
    <Text style={t.meta}>It finds what your agents can already reach, tests each with one read, and connects what's missing after you OK each change.</Text>
    <View style={{ flexDirection: "row" }}><Button theme={theme} compact={compact} kind="primary" icon="MessagesSquare" title="Start setup" loading={starting} onPress={() => void start()} /></View>
  </View>;
}
