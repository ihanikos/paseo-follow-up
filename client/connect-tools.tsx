// The one card that connects the developer's tools (docs/morning-brief.md#setup-by-conversation), the same in the
// Assistant's chat and in Settings → Connections. Connect opens claude.ai in the browser they use; the row turns green by
// itself once a test read answers, so nothing here asks for "I signed in". The one
// thing it can ask for is the address of a sign-in's last page that couldn't load (connect-through-mcp-proxy).
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Image, View } from "react-native";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { connectToolRpc, connectToolsRpc } from "../shared/contracts";
import { CONNECTORS_URL, type ConnectRow, type ConnectService, type ConnectView } from "../shared/connect-tools";
import { errorText } from "../shared/errors";
import { sourceFace } from "../shared/source-display";
import type { Tr } from "../shared/i18n";
import { BRAND_ICONS } from "./brand-icons";
import { useRoutedRpc } from "./fleet";
import { useText } from "./i18n";
import { Field } from "./field";
import { Button, text, type Theme } from "./kit";
import { Spinner } from "./motion";
import { canOpenInPaseo, openInPaseo, openLinkQuietly, openLinkSoon } from "./open-link";
import { recommendedById } from "../shared/works-well";
import { Pressable, Text } from "./text";
import type { Colors } from "./theme";

const connectKey = ["follow-up", "connect-tools"];
const BRAND = { linear: BRAND_ICONS.linear, slack: BRAND_ICONS.slack, calendar: BRAND_ICONS.googleCalendar, other: null } as const;

/** The row's mark: its product's, else what its server looks like in the Assistant's header, else a plus. */
function RowMark({ r, c }: { r: ConnectRow; c: Colors }) {
  const own = r.name ? sourceFace({ label: r.name, server: r.server, recipe: null }) : null;
  const brand = own ? own.brand && BRAND_ICONS[own.brand] : BRAND[r.service];
  return brand ? <Icon icon={brand} size={15} color={c.foreground} /> : <Icon name={own ? own.letter ? "Plug" : own.icon : "Plus"} size={15} color={c.foreground} />;
}

const nameOf = (r: ConnectRow, tr: Tr): string => r.name ?? tr(`settings.connectTools.name.${r.service}`);
const lineOf = (r: ConnectRow, tr: Tr): string => {
  switch (r.state) {
    case "on": return r.line ?? tr("settings.connectTools.connected");
    case "failed": return r.line ?? tr("settings.connectTools.failed");
    case "waiting": return r.url ? tr("settings.connectTools.signIn", { name: nameOf(r, tr) }) : r.service === "other" ? tr("settings.connectTools.waitingOther") : tr("settings.connectTools.waiting", { name: nameOf(r, tr) });
    case "testing": return tr("settings.connectTools.testing");
    case "found": return tr("settings.connectTools.found");
    case "off": return tr(`settings.connectTools.gives.${r.service}`);
  }
};

/** "Connect Slack and your calendar", from what is still missing of the three. */
function titleOf(rows: readonly ConnectRow[], tr: Tr): string {
  const left = rows.filter(r => r.service !== "other" && r.state !== "on").map(r => tr(`settings.connectTools.short.${r.service as Exclude<ConnectService, "other">}`));
  if (!left.length) return tr("settings.connectTools.allConnected");
  if (left.length === 1) return tr("settings.connectTools.connectOne", { one: left[0]! });
  if (left.length === 2) return tr("settings.connectTools.connectTwo", { one: left[0]!, two: left[1]! });
  return tr("settings.connectTools.connectThree", { one: left[0]!, two: left[1]!, three: left[2]! });
}

/** What the card says once under its rows: where Connect leads and who gets the connection, or why there is no Connect. */
function footOf(v: ConnectView, tr: Tr): string | null {
  if (v.through && v.mcpProxy?.state === "ready") return v.way === "claude" ? tr("settings.connectTools.throughMcpProxy") : tr("settings.connectTools.mcpProxyOnly");
  if (v.way === "claude") return tr("settings.connectTools.onlyClaude");
  if (!v.rows.some(r => r.state === "off")) return null;
  return v.way === "proxy" ? tr("settings.connectTools.throughProxy") : v.way === "none" ? tr(v.mcpProxy ? "settings.connectTools.noClaudeOrProxy" : "settings.connectTools.noClaude") : null;
}

/** A quiet action in the card's text: a whole-height target on a phone. */
function TextAction({ title, label, onPress, c, compact }: { title: string; label?: string; onPress: () => void; c: Colors; compact: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label ?? title} onPress={onPress} style={{ alignSelf: "flex-start", minHeight: compact ? 44 : 24, justifyContent: "center" }}>
    <Text style={[text(c, compact).meta, { color: c.foreground, textDecorationLine: "underline" }]}>{title}</Text>
  </Pressable>;
}

/**
 * "The last page didn't load?": one field for its address, which finishes the sign-in here. That page is on the computer
 * running Paseo, so on a phone or another computer this is how every sign-in in the usual browser ends. The address
 * carries a one-time code: it lives in this field only, and goes with it once the row stops waiting.
 */
function LastPage({ name, theme, c, compact, onFinish }: { name: string; theme: Theme; c: Colors; compact: boolean; onFinish: (address: string) => Promise<string | null> }) {
  const tr = useText(); const t = text(c, compact);
  const [open, setOpen] = useState(false); const [address, setAddress] = useState(""); const [busy, setBusy] = useState(false); const [wrong, setWrong] = useState<string | null>(null);
  const alive = useRef(true); useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const finish = async () => {
    if (busy || !address.trim()) return;
    setBusy(true); setWrong(null);
    const error = await onFinish(address.trim());
    if (alive.current) { setBusy(false); setWrong(error); }
  };
  if (!open) return <TextAction c={c} compact={compact} title={tr("settings.connectTools.pageDidNotLoad")} label={tr("settings.connectTools.pageDidNotLoadNamed", { name })} onPress={() => setOpen(true)} />;
  return <View style={{ gap: 6, paddingTop: 6 }}>
    <Text style={t.meta}>{tr("settings.connectTools.pageDidNotLoad")}</Text>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Field autoFocus accessibilityLabel={tr("settings.connectTools.pasteAddress")} placeholder={tr("settings.connectTools.pasteAddress")} placeholderTextColor={c.foregroundMuted} value={address} onChangeText={v => { setAddress(v); setWrong(null); }} editable={!busy} maxLength={8_192}
        autoCapitalize="none" autoCorrect={false} autoComplete="off" spellCheck={false} onSubmitEditing={() => void finish()} returnKeyType="go"
        style={[t.body, { flex: 1, minWidth: 0, minHeight: compact ? 44 : 32, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderColor: wrong ? c.statusWarning : c.border, color: c.foreground, backgroundColor: c.surface0 }]} />
      <Button theme={theme} compact={compact} title={tr("settings.connectTools.finish")} accessibilityLabel={tr("settings.connectTools.finishNamed", { name })} loading={busy} disabled={!address.trim()} onPress={() => void finish()} />
    </View>
    {!!wrong && <Text accessibilityLiveRegion="polite" style={[t.meta, { color: c.statusWarning }]}>{wrong}</Text>}
  </View>;
}

/** One tool as a row: its mark, name and line, and the one thing to do with it. The card and Settings draw the same. */
export function ConnectToolRow({ r, first, paseoTab, theme, c, compact, onPress, onCancel, onUsual, onFinish }: { r: ConnectRow; first: boolean; /** Connect opens a Paseo browser tab. */ paseoTab: boolean; theme: Theme | null; c: Colors; compact: boolean; onPress: () => void; onCancel: () => void; /** The sign-in in the developer's usual browser. */ onUsual: () => void; /** The address its last page ended on; answers what was wrong with it, or null. */ onFinish: (address: string) => Promise<string | null> }) {
  const tr = useText(); const t = text(c, compact);
  const name = nameOf(r, tr); const line = lineOf(r, tr);
  const can = !!r.by;
  const signIn = r.by === "mcp-proxy" && (r.state === "waiting" && !!r.url || paseoTab && (r.state === "off" || r.state === "failed" && !r.server));
  const action = r.state === "off" ? can ? tr("settings.connectTools.connect") : null
    : r.state === "found" ? tr("settings.connectTools.use") : r.state === "failed" && (can || r.server) ? tr("settings.connectTools.again") : null;
  // On a phone a waiting row is tall: its mark and Cancel (44 high) sit on the title's line, not in the middle of the text.
  const top = compact && r.state === "waiting"; const onTitle = (height: number) => top ? { marginTop: (t.label.lineHeight - height) / 2 } : null;
  return <View style={{ borderTopWidth: first ? 0 : 1, borderTopColor: c.border, paddingVertical: compact ? 12 : 10 }}>
    <View style={{ flexDirection: "row", alignItems: top ? "flex-start" : "center", gap: 12 }}>
    <View style={[onTitle(28), { width: 28, height: 28, borderRadius: 7, backgroundColor: c.surface2, alignItems: "center", justifyContent: "center" }]}>
      <RowMark r={r} c={c} />
    </View>
    <View accessible accessibilityLabel={`${name}. ${line}`} style={{ flex: 1, minWidth: 0, gap: 1 }}>
      <Text style={t.label}>{name}</Text>
      <Text numberOfLines={r.state === "failed" ? 4 : undefined} style={r.state === "failed" ? [t.meta, { color: c.statusWarning }] : t.meta}>{line}</Text>
      {!!theme && signIn && <TextAction c={c} compact={compact} title={tr(r.state === "waiting" && !paseoTab ? "settings.connectTools.openAgain" : "settings.connectTools.usualBrowser")} label={`${tr(r.state === "waiting" && !paseoTab ? "settings.connectTools.openAgain" : "settings.connectTools.usualBrowser")}: ${name}`} onPress={onUsual} />}
    </View>
    {r.state === "on" ? <Icon name="CircleCheck" size={18} color={c.statusSuccess} />
      : r.state === "waiting" || r.state === "testing" ? <View style={[onTitle(44), { flexDirection: "row", alignItems: "center", gap: 6, minHeight: top ? 44 : undefined }]}>
        <Spinner color={c.foregroundMuted} size={14} label={line} />
        {theme && r.state === "waiting" && <Button theme={theme} compact={compact} kind="ghost" title={tr("settings.connectTools.cancel")} accessibilityLabel={tr("settings.connectTools.cancelNamed", { name })} onPress={onCancel} />}
      </View>
      : theme && action ? <View><Button theme={theme} compact={compact} title={action} accessibilityLabel={`${action}: ${name}`} onPress={onPress} /></View> : null}
    </View>
    {!!theme && signIn && r.state === "waiting" && <View style={{ marginLeft: 40 }}><LastPage name={name} theme={theme} c={c} compact={compact} onFinish={onFinish} /></View>}
  </View>;
}

/** Under the rows: who a connection works for, and beside it the way to MCP Proxy and back (the choice is the worker's: `through`). */
export function ConnectFoot({ v, theme, c, compact, onThrough }: { v: ConnectView; theme: Theme | null; c: Colors; compact: boolean; onThrough: (through: boolean) => void }) {
  const tr = useText(); const foot = footOf(v, tr);
  if (!foot) return null;
  return <View style={{ borderTopWidth: 1, borderTopColor: c.border, paddingTop: 10, gap: compact ? 0 : 4 }}>
    <Text style={text(c, compact).meta}>{foot}</Text>
    {!!theme && v.way === "claude" && !!v.mcpProxy && !(v.through && v.mcpProxy.state === "installing") && <TextAction c={c} compact={compact} title={tr(!v.through ? "settings.connectTools.mcpProxyInstead" : v.mcpProxy.state === "ready" ? "settings.connectTools.backToClaude" : "settings.connectTools.notNow")} onPress={() => onThrough(!v.through)} />}
  </View>;
}

/** MCP Proxy's one-click install, by Paseo's own plugin install; what it is, and what it connects today. */
function InstallProxy({ v, theme, c, compact, busy, onInstall }: { v: NonNullable<ConnectView["mcpProxy"]>; theme: Theme | null; c: Colors; compact: boolean; busy: boolean; onInstall: () => void }) {
  const tr = useText(); const t = text(c, compact);
  const plugin = recommendedById("paseo-mcp-proxy")!;
  const installing = v.state === "installing" || busy;
  return <View testID="follow-up-connect-install" style={{ borderRadius: 8, backgroundColor: c.surface2, padding: 12, gap: 10 }}>
    <View style={{ flexDirection: "row", gap: 12, alignItems: "center" }}>
      <View style={{ width: 36, height: 36, borderRadius: 8, overflow: "hidden", backgroundColor: c.surface0, alignItems: "center", justifyContent: "center" }}>
        <Icon name={plugin.icon} size={18} color={c.foregroundMuted} /><Image source={{ uri: plugin.image }} style={{ position: "absolute", width: 36, height: 36 }} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text style={t.label}>{plugin.name}</Text>
        <Text style={t.meta}>{tr("settings.connectTools.mcpProxyIs", { by: plugin.by ?? "" })}</Text>
      </View>
    </View>
    {installing ? <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: compact ? 44 : 32 }}><Spinner color={c.foregroundMuted} size={14} label={tr("settings.connectTools.installing")} /><Text style={t.meta}>{tr("settings.connectTools.installing")}</Text></View> : <>
      {!!v.detail && <Text style={[t.meta, { color: c.statusWarning }]}>{tr("settings.connectTools.installFailed", { error: v.detail })}</Text>}
      {theme && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button theme={theme} compact={compact} kind="primary" icon="Download" title={tr(v.detail ? "settings.connectTools.again" : "settings.connectTools.install")} onPress={onInstall} />
        <Button theme={theme} compact={compact} kind="ghost" icon="ExternalLink" title={tr("settings.connectTools.source")} accessibilityLabel={tr("settings.connectTools.sourceNamed")} onPress={() => openLinkQuietly(plugin.url)} />
      </View>}
    </>}
  </View>;
}

/** What the card and Settings' rows are drawn from: the worker's view, and what each press does. */
function useConnect(onConnected?: () => void) {
  const toast = useToast();
  const cache = useQueryClient();
  const read = useRoutedRpc(connectToolsRpc); const press = useRoutedRpc(connectToolRpc);
  // Only while something is on its way does the card ask again by itself; else when it opens or comes back into view.
  const q = useQuery({ queryKey: connectKey, queryFn: () => read({ look: true }), staleTime: 0, refetchOnWindowFocus: true,
    refetchInterval: s => { const v = s.state.data; return !v ? false : v.looking || v.mcpProxy?.state === "installing" ? 1_500 : v.rows.some(r => r.state === "waiting" || r.state === "testing") ? 3_000 : false; } });
  const v = q.data;
  const on = v?.rows.filter(r => r.state === "on").length;
  const seen = useRef<number | undefined>(undefined);
  const connected = useRef(onConnected); connected.current = onConnected;
  useEffect(() => { if (on === undefined) return; if (seen.current !== undefined && on > seen.current) connected.current?.(); seen.current = on; }, [on]);
  const [installing, setInstalling] = useState(false);
  const ask = async (input: Parameters<typeof press>[0]): Promise<ConnectView | null> => {
    try { const next = await press(input) as ConnectView; cache.setQueryData<ConnectView>(connectKey, next); void q.refetch(); return next; } catch (e) { toast.error(errorText(e)); return null; }
  };
  const send = (service: ConnectService, cancel = false) => ask({ service, ...(cancel ? { cancel } : {}) });
  /** What was wrong is said under the field it was pasted in. */
  const finish = async (service: ConnectService, address: string): Promise<string | null> => {
    try { cache.setQueryData<ConnectView>(connectKey, await press({ service, address }) as ConnectView); void q.refetch(); return null; } catch (e) { return errorText(e); }
  };
  const tabIn = v?.mcpProxy?.tabIn ?? null; const paseoTab = canOpenInPaseo(tabIn);
  const install = async () => { setInstalling(true); try { await ask({ install: true }); } finally { setInstalling(false); } };
  /** MCP Proxy's sign-in: in a Paseo browser tab where there is one, or in their usual browser when they ask for it. */
  const signIn = async (r: ConnectRow, usual: boolean) => {
    if (r.state === "waiting" && r.url) { openLinkQuietly(r.url); return; }
    // A browser lets a page open only in the press itself: an empty tab now, the sign-in once MCP Proxy answers.
    const soon = usual || !paseoTab ? openLinkSoon() : null;
    const url = (await send(r.service))?.rows.find(x => x.id === r.id)?.url;
    if (!url) soon?.cancel(); else if (soon) soon.go(url); else if (!openInPaseo(url, tabIn)) openLinkQuietly(url);
  };
  const onPress = (r: ConnectRow) => {
    if (r.by === "mcp-proxy" && !r.server) { void signIn(r, false); return; }
    // In the press itself, so a browser lets the page open. A server that is there already is only tested.
    if (!r.server) openLinkQuietly(CONNECTORS_URL);
    void send(r.service);
  };
  /** Everything a row asks for but how it looks. */
  const row = (r: ConnectRow) => ({ r, paseoTab, onUsual: () => void signIn(r, true), onPress: () => onPress(r), onCancel: () => void send(r.service, true), onFinish: (address: string) => finish(r.service, address) });
  return { q, v, row, installing, install: () => void install(), through: (through: boolean) => void ask({ through }) };
}
type Connect = ReturnType<typeof useConnect>;

/** Under the rows: MCP Proxy's install while that is the way picked, and the one line that says who a connection works for. */
function ConnectEnd({ k, theme, c, compact }: { k: Connect; theme: Theme | null; c: Colors; compact: boolean }) {
  const { v } = k;
  if (!v) return null;
  return <>
    {!!v.way && v.through && v.mcpProxy && v.mcpProxy.state !== "ready" && <InstallProxy v={v.mcpProxy} theme={theme} c={c} compact={compact} busy={k.installing} onInstall={k.install} />}
    <ConnectFoot v={v} theme={theme} c={c} compact={compact} onThrough={k.through} />
  </>;
}

/**
 * Settings → Connections: the same rows, for what isn't connected yet (what is, is in the page's own list: `listed`, by
 * server). Without `only` it is Linear and the calendar, under Add; Slack's row and Another source hold their own.
 */
export function ConnectRows({ theme, compact, onConnected, only, listed, frame }: { theme: Theme; compact: boolean; onConnected?: () => void; only?: "slack" | "other"; listed?: ReadonlySet<string>; /** The page's own row around them. */ frame: (rows: ReactNode) => ReactNode }) {
  const c = theme.colors; const k = useConnect(onConnected); const { v } = k;
  if (!v?.way) return null;
  const missing = (...of: ConnectService[]) => v.rows.filter(r => of.includes(r.service) && r.state !== "on" && (r.by || r.state !== "off") && !(r.server && listed?.has(r.server)));
  const named = missing("linear", "calendar"), rows = only ? missing(only) : named;
  // Said once: beside Linear and the calendar, else where another source is added.
  const end = only ? only === "other" && !named.length : named.length > 0;
  if (!rows.length && !end) return null;
  return frame(<View>{rows.map((r, i) => <ConnectToolRow key={r.id} {...k.row(r)} first={i === 0} theme={theme} c={c} compact={compact} />)}{end && <ConnectEnd k={k} theme={theme} c={c} compact={compact} />}</View>);
}

/** The card. Without a theme (a peek) it only reads. */
export function ConnectTools({ theme, c, compact, onConnected }: { theme: Theme | null; c: Colors; compact: boolean; /** A row turned green while the card was on screen. */ onConnected?: () => void }): ReactNode {
  const tr = useText(); const t = text(c, compact);
  const k = useConnect(onConnected); const { q, v } = k;
  if (v && !v.rows.length) return null;
  return <View testID="follow-up-connect-tools" style={{ borderWidth: 1, borderColor: c.border, borderRadius: 10, backgroundColor: c.surface1, padding: compact ? 14 : 16, gap: 8 }}>
    <Text accessibilityRole="header" style={t.label}>{v?.way ? titleOf(v.rows, tr) : tr("settings.connectTools.title")}</Text>
    {!v?.way ? q.error ? <View style={{ gap: 8, alignItems: "flex-start" }}>
      <Text style={t.meta}>{errorText(q.error)}</Text>
      {theme && <Button theme={theme} compact={compact} title={tr("settings.connectTools.again")} onPress={() => void q.refetch()} />}
    </View> : <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><Spinner color={c.foregroundMuted} size={14} label={tr("settings.connectTools.looking")} /><Text style={t.meta}>{tr("settings.connectTools.looking")}</Text></View>
      : <View>{v.rows.map((r, i) => <ConnectToolRow key={r.id} {...k.row(r)} first={i === 0} theme={theme} c={c} compact={compact} />)}</View>}
    <ConnectEnd k={k} theme={theme} c={c} compact={compact} />
  </View>;
}
