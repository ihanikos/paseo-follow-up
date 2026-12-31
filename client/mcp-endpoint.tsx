import { useEffect, useRef, useState, type ReactNode } from "react";
import { View } from "react-native";
import { SettingsRow } from "@getpaseo/plugin/client/ui";
import { Field } from "./field";
import { useRoutedRpc } from "./fleet";
import { useText } from "./i18n";
import { inTurn, pasted } from "./in-turn";
import { Text } from "./text";
import { Button, errorText, text, type Theme } from "./kit";
import { Disclosure } from "./settings-shell";
import { readable } from "./theme";
import { endpointKeyRpc } from "../shared/contracts";
import type { SourcesChange, SourcesView } from "../shared/brief-sources";

/** A pasted key is checked by itself, this long after the paste; a typed one on Enter or Save. */
const CHECK_MS = 350;
const DEFAULT_HEADER = "Authorization";

/**
 * The MCP endpoint (server/http-mcp.ts, docs/morning-brief.md#the-mcp-endpoint), under Connections: one Streamable
 * HTTP MCP endpoint sources are read from first. A fold (the one Disclosure, so Settings search finds its rows and
 * opens it, invariant 268); its line says whether reads go through it and how many, or why it couldn't serve.
 *
 * Two fields: the address and the key, in a masked box. A key pasted once the address is there is checked at that
 * address and kept by the worker; its box is emptied with the answer, except when nothing answered there. It is sent
 * with a plain call: React Query would keep a mutation's variables. It never goes out because the address changed, only
 * on a paste or a press: a half-typed address could be someone else's. A key file of the developer's own, and the
 * header, are one fold down; that setting is also `set_compass` `inputs.endpoint` (agent parity).
 */
export function EndpointFold({ data, busy, onChange, onView, warn, theme, compact }: { data: SourcesView; busy: boolean; onChange: (change: SourcesChange) => void; onView: (view: SourcesView) => void; warn: (line: string) => ReactNode; theme: Theme; compact: boolean }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const send = useRoutedRpc(endpointKeyRpc);
  const hosts = data.hosts;
  const set = hosts?.endpoint ?? null, own = !!set && !!hosts?.ownKey;
  const savedFile = own ? "" : set?.keyFile ?? "";
  const [url, setUrl] = useState(set?.url ?? ""); const [keyFile, setKeyFile] = useState(savedFile); const [header, setHeader] = useState(set?.header ?? DEFAULT_HEADER);
  useEffect(() => { setUrl(set?.url ?? ""); setKeyFile(savedFile); setHeader(set?.header ?? DEFAULT_HEADER); }, [set?.url, savedFile, set?.header]);
  const [key, setKey] = useState(""); const [checking, setChecking] = useState(false);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  // What the newest check should send, for one that waited its turn; the key is gone once the fold is.
  const held = useRef({ url, key: "", header }); held.current = { url, key: held.current.key, header };
  const hold = (next: string) => { held.current.key = next; setKey(next); };
  const check = async () => {
    const now = held.current;
    if (!now.key.trim() || !now.url.trim()) return;
    setChecking(true); setSaid(null);
    try {
      const { answer, view } = await send({ url: now.url.trim(), key: now.key, header: now.header.trim() || DEFAULT_HEADER });
      if (!answer.retry) hold("");
      setSaid({ ok: answer.ok, text: answer.problem ?? tr("compass.endpoint.keyWorks") });
      onView(view as SourcesView);
    } catch (e) { setSaid({ ok: false, text: errorText(e) }); } finally { setChecking(false); }
  };
  const checkNow = useRef(check); checkNow.current = check;
  const [turns] = useState(() => inTurn<"key">(() => checkNow.current(), CHECK_MS));
  useEffect(() => () => { turns.stop(); held.current.key = ""; }, [turns]);
  const line = !set ? tr("compass.endpoint.off") : hosts?.served === "http" ? tr("compass.endpoint.readsThrough", { count: hosts.reads.http }) : null;
  const box = [t.body, { minWidth: 220, borderWidth: 1, borderColor: c.border, borderRadius: 6, paddingHorizontal: 8, paddingVertical: compact ? 10 : 6, color: c.foreground, fontFamily: "monospace" as const }];
  // Each field in the type scale, so it follows Interface size.
  const input = (label: string, value: string, onText: (v: string) => void, placeholder?: string) => <Field accessibilityLabel={label} value={value} onChangeText={onText} autoCapitalize="none" autoCorrect={false} placeholder={placeholder} placeholderTextColor={c.foregroundMuted} style={box} />;
  // Our own key stays with its address (server/brief-sources.ts): a new address needs it pasted again.
  const moved = own && url.trim() !== set!.url;
  const file = keyFile.trim() || (own && !moved ? set!.keyFile : "");
  const save = () => key.trim() ? turns.now("key") : onChange({ endpoint: { url: url.trim(), keyFile: file, header: header.trim() || DEFAULT_HEADER } });
  return <View style={{ gap: 6 }}>
    {hosts?.endpointError ? warn(hosts.endpointError) : line && <Text style={t.meta}>{line}</Text>}
    <Disclosure id="brief.endpoint" title={tr("compass.endpoint.title")} defaultOpen={false} theme={theme} compact={compact}>
      {/* Settings rows with static labels: Settings search finds each one and opens this fold (invariant 268). */}
      <SettingsRow label={tr("compass.endpoint.url")}>{input(tr("compass.endpoint.url"), url, setUrl, "https://…/mcp")}</SettingsRow>
      <SettingsRow label={tr("compass.endpoint.key")} hint={tr(moved ? "compass.endpoint.keyAgain" : own ? "compass.endpoint.keySaved" : "compass.endpoint.keyHint")}>
        <Field accessibilityLabel={tr("compass.endpoint.key")} value={key} onChangeText={v => { setSaid(null); turns.later("key", pasted(key, v) && !!url.trim()); hold(v); }} onSubmitEditing={() => turns.now("key")}
          secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" spellCheck={false} editable={!checking} maxLength={16_000} placeholder={own && !moved ? "••••••••" : undefined} placeholderTextColor={c.foregroundMuted} style={[...box, said && !said.ok ? { borderColor: c.statusDanger } : null]} />
      </SettingsRow>
      <View accessibilityLiveRegion="polite" testID="endpoint-key-answer">
        {(checking || said) && <Text style={[t.meta, { paddingHorizontal: 16, paddingBottom: 8 }, said && !checking ? { color: readable(said.ok ? c.statusSuccess : c.statusDanger, c) } : null]}>{checking ? tr("compass.endpoint.checking") : said!.text}</Text>}
      </View>
      <Disclosure id="brief.endpoint.file" title={tr("compass.endpoint.other")} defaultOpen={false} theme={theme} compact={compact} framed={false}>
        <SettingsRow label={tr("compass.endpoint.keyFile")} hint={tr("compass.endpoint.keyFileHint")}>{input(tr("compass.endpoint.keyFile"), keyFile, setKeyFile)}</SettingsRow>
        <SettingsRow label={tr("compass.endpoint.header")} hint={tr("compass.endpoint.headerHint")}>{input(tr("compass.endpoint.header"), header, setHeader)}</SettingsRow>
      </Disclosure>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, padding: 16 }}>
        <Button title={tr("compass.endpoint.save")} kind="secondary" theme={theme} compact={compact} loading={busy || checking} disabled={!url.trim() || !(key.trim() || file)} onPress={save} />
        {set && <Button title={tr("compass.endpoint.stop")} kind="ghost" theme={theme} compact={compact} disabled={busy || checking} onPress={() => { hold(""); setSaid(null); onChange({ endpoint: null }); }} />}
      </View>
    </Disclosure>
  </View>;
}
