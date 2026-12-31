// An agent's live state (pending permissions, status) and the block that answers a permission. Shared by Home's
// detail pane, Catch up, the workspace view and the peek, so none of them imports Home for it (invariant 357).
import { useEffect, useMemo, useState } from "react";
import { Platform, View } from "react-native";
import { CopyBlock } from "./copy-text";
import { Text } from "./text";
import { usePaseo } from "@getpaseo/plugin/client";
import { ownerPaseoForAgent } from "./fleet";
import { Icon } from "@getpaseo/plugin/client/ui";
import { clipText } from "../shared/clip-text";
import { refreshQuietly } from "../shared/agent-load";
import { Button, text, type Theme } from "./kit";
import { withAlpha, isLight } from "./theme";
import { ItemReplyForm, ItemReplyLink, useDenyReply } from "./item-reply";
import { monoFamily } from "./rich-text";


export type Permission = { id: string; name: string; title?: string; description?: string; detail?: Record<string, unknown>; input?: Record<string, unknown>; actions?: { id: string; label: string; behavior: "allow" | "deny"; variant?: string }[] };

/** The selected agent's live state: pending permissions and status, from its own handle (never the whole list). */
export function useAgentLive(agentId: string | null) {
  // With two hosts or more, an agent another host owns is read and answered on that host (invariant 363).
  const mounted = usePaseo();
  const paseo = (agentId ? ownerPaseoForAgent(agentId) : null) ?? mounted;
  const handle = useMemo(() => agentId ? paseo.agents.ref(agentId) : null, [paseo, agentId]);
  const [, bump] = useState(0);
  useEffect(() => {
    if (!handle) return;
    let live = true;
    void refreshQuietly(handle).then(() => { if (live) bump(n => n + 1); });
    const off = handle.subscribe(() => { if (live) bump(n => n + 1); });
    return () => { live = false; off(); };
  }, [handle]);
  return { handle, permissions: (handle?.pendingPermissions ?? []) as unknown as Permission[], status: handle?.status ?? null };
}

function permissionText(p: Permission): string {
  const d = p.detail ?? {};
  const v = [d.command, d.filePath, d.path, d.url, p.input?.command, p.input?.file_path].find(x => typeof x === "string" && x.trim());
  return typeof v === "string" ? v : p.description ?? "";
}

/** `note`: the line under the command; null drops it (the peek has no reply box to point at). `flat`: no card of its own (inside the peek). */
export function PermissionBlock({ p, theme, compact, busy, primary, onRespond, note, flat, agentId }: { p: Permission; theme: Theme; compact: boolean; busy: boolean; primary: boolean; note?: string | null; flat?: boolean; /** Who asked: its "Deny and reply" goes there. */ agentId?: string | null; onRespond: (r: { behavior: "allow" | "deny"; selectedActionId?: string; message?: string }) => void }) {
  const c = theme.colors; const t = text(c, compact);
  const command = permissionText(p);
  const title = p.title || `Wants to use ${p.name}`;
  const reply = useDenyReply(agentId, { id: p.id, title: clipText(title, 400) });
  const say = reply && <ItemReplyLink reply={reply} theme={theme} compact={compact} disabled={busy} />;
  // Provider-defined choices ("Always for this session") show as extra secondaries; Allow and Deny always exist.
  // Paseo's agent data reaches the client unvalidated (no RPC contract parses it): an action without a label is skipped,
  // never trimmed (one-card-never-takes-the-view-down, invariant 189).
  const extra = (p.actions ?? []).filter(a => typeof a?.label === "string" && !!a.label.trim() && !/^(allow|deny|reject)$/i.test(a.label.trim()));
  return <View accessibilityRole="alert" style={flat ? { gap: 8 } : { padding: 14, gap: 10, borderRadius: 10, borderWidth: 1, borderColor: withAlpha(c.statusWarning, 0.5), backgroundColor: withAlpha(c.statusWarning, isLight(c) ? 0.06 : 0.08) }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Icon name="ShieldQuestion" size={15} color={c.statusWarning} />
      <Text style={[t.label, { color: c.statusWarning, flex: 1 }]}>{title}</Text>
    </View>
    {!!command && <CopyBlock text={command} colors={c} style={{ borderRadius: 7, backgroundColor: flat ? c.surface2 : c.surface0 }}><Text selectable style={[t.body, { fontFamily: monoFamily }, Platform.OS === "web" ? { whiteSpace: "pre-wrap", overflowWrap: "anywhere", wordBreak: "break-all" } as object : null]}>{command}</Text></CopyBlock>}
    {compact ? <>
      {note !== null && <Text style={t.meta}>{note ?? "Allow runs it once. Deny stops it."}</Text>}
      {extra.map(a => <Button key={a.id} theme={theme} compact grow title={a.label} disabled={busy} onPress={() => onRespond({ behavior: a.behavior, selectedActionId: a.id })} />)}
      <View style={{ flexDirection: "row", gap: 8 }}>
        <View style={{ flex: 1 }}><Button theme={theme} compact grow title="Deny" disabled={busy} onPress={() => onRespond({ behavior: "deny" })} /></View>
        <View style={{ flex: 1 }}><Button theme={theme} compact grow kind={primary ? "primary" : "secondary"} icon={primary ? "Check" : undefined} title="Allow" loading={busy} onPress={() => onRespond({ behavior: "allow" })} /></View>
      </View>
      {say}
    </> : <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
      {note === null ? <View style={{ flex: 1 }} /> : <Text style={[t.meta, { flex: 1, minWidth: 180 }]}>{note ?? "Allow runs it once. Deny stops it."}</Text>}
      {say}
      <Button theme={theme} compact={compact} title="Deny" disabled={busy} onPress={() => onRespond({ behavior: "deny" })} />
      {extra.map(a => <Button key={a.id} theme={theme} compact={compact} title={a.label} disabled={busy} onPress={() => onRespond({ behavior: a.behavior, selectedActionId: a.id })} />)}
      <Button theme={theme} compact={compact} kind={primary ? "primary" : "secondary"} icon={primary ? "Check" : undefined} title="Allow" loading={busy} onPress={() => onRespond({ behavior: "allow" })} />
    </View>}
    {reply && <ItemReplyForm reply={reply} theme={theme} compact={compact} />}
  </View>;
}
