import { patchNow } from "./pending-patches";
import { PASEO } from "../shared/optimistic-patches";
import { useCallback, useEffect, useRef, useState } from "react";
import { View, type TextInput as NativeTextInput } from "react-native";
import { Pressable, Text } from "./text";
import { useRoutedRpc as useRpc } from "./fleet";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { Modal } from "./modal";
import { useQueryClient } from "@tanstack/react-query";
import { renameStatusRpc, renameWorkspaceRpc } from "../shared/contracts";
import { checkName, nameLimits, nameRule, type RenameStatus } from "../shared/rename";
import { ago } from "../shared/attention";
import { errorText } from "../shared/errors";
import { Button, SubmitScope, text, type Theme } from "./kit";
import { overviewKey } from "./keys";
import { Spinner } from "./motion";
import { hasToastHost, pushToast, runAction } from "./toast-store";
import { createHostSlot } from "./host-slot";
import { Field } from "./field";
import { DialogFrame } from "./dialog-frame";

/**
 * Rename title with AI (docs/ai-roles.md#rename-title-with-ai): one dialog for every entry point (row menus, the panel's More
 * menu, ⌘K). It asks for a suggestion as it opens, shows it in an editable field, and renames only on Rename. The
 * toast after it carries Undo; for 24 hours the dialog also offers Undo last rename.
 */

export type RenameRequest = { workspaceId: string; title?: string | null };
const slot = createHostSlot<RenameRequest>();
/** Opens the dialog on the host on screen (Home, the panel, the sidebar view, Settings; new-opens-where-you-are). */
export function openRename(request: RenameRequest): void { slot.open(request, { navigate: null }); }
const close = () => slot.close();

export function RenameHost({ theme, compact }: { theme: Theme; compact: boolean }) {
  const { request, probe } = slot.useHost();
  if (!request) return probe;
  return <>{probe}<RenameDialog key={request.token} request={request} theme={theme} compact={compact} onClose={close} /></>;
}

/** Shown after a rename: what it's called now, with Undo for 10 s (held while the pointer or focus is on it). */
export const RENAME_UNDO_MS = 10_000;

type Phase = "suggesting" | "ready" | "error";

export function RenameDialog({ request, theme, compact, onClose }: { request: RenameRequest; theme: Theme; compact: boolean; onClose: () => void }) {
  const c = theme.colors; const t = text(c, compact);
  const status = useRpc(renameStatusRpc); const rename = useRpc(renameWorkspaceRpc);
  const toast = useToast(); const cache = useQueryClient();
  const [info, setInfo] = useState<RenameStatus | null>(null);
  const [phase, setPhase] = useState<Phase>("suggesting");
  const [error, setError] = useState<string | null>(null);
  const [jobFailed, setJobFailed] = useState(false);
  const [name, setName] = useState("");
  const [edited, setEdited] = useState(false);
  const [details, setDetails] = useState(false);
  const run = useRef(0);
  // Typing while the model runs wins: the suggestion only fills a field nobody has touched.
  const typed = useRef(false);
  const input = useRef<NativeTextInput>(null);

  const suggest = useCallback(async () => {
    const mine = ++run.current;
    setPhase("suggesting"); setError(null); setJobFailed(false); setDetails(false); typed.current = false; setEdited(false); setName("");
    // The quick read first (the name now, the Undo link), so the dialog is never blank while the model runs.
    status({ workspaceId: request.workspaceId }).then(s => { if (mine === run.current) setInfo(prev => prev ?? s); }).catch(() => undefined);
    try {
      const s = await status({ workspaceId: request.workspaceId, suggest: true });
      if (mine !== run.current) return;
      setInfo(s); if (!typed.current) setName(s.suggestion ?? ""); setPhase("ready");
    } catch (e) {
      if (mine !== run.current) return;
      setJobFailed(/Couldn't suggest a name:/i.test(errorText(e)));
      setError(errorText(e).replace(/^Couldn't suggest a (usable )?name[:.]?\s*/i, "").replace(/\s*Try again, or type one\.?$/i, "") || null); setPhase("error");
      setTimeout(() => input.current?.focus(), 0);
    }
  }, [request.workspaceId, status]);
  useEffect(() => { void suggest(); return () => { run.current++; }; }, [suggest]);

  const now = info?.current ?? request.title ?? "";
  // The developer's limits (Settings → Agents → Summaries) arrive with the first status read; the defaults until then.
  const limits = nameLimits(info?.limits);
  const check = checkName(name, { keys: info?.keys ?? [], current: now || null, limits });
  const invalidHint = (edited || phase === "ready") && !check.ok && !!name.trim();
  const hintColor = edited ? c.statusDanger : c.statusWarning;
  const canRename = check.ok && (phase !== "suggesting" || edited);
  const refresh = () => { void cache.invalidateQueries({ queryKey: overviewKey }); void cache.invalidateQueries({ queryKey: ["follow-up"] }); };

  // a-click-draws-in-its-frame (invariant 1143): the new name is on Paseo's row in Follow-up's lists on the click
  // (client/pending-patches.ts), and Undo's old one too; a refusal puts the name back.
  const named = (workspaceId: string, name: string) => () => patchNow(workspaceId, "name", { name }, undefined, PASEO);
  const undo = (workspaceId: string, was: string) => void runAction({ label: "Undo rename", toast, optimistic: was ? named(workspaceId, was) : undefined, run: () => rename({ workspaceId, undo: true }),
    success: r => `Name back to ${r.title}`, onSuccess: refresh, failure: "Couldn't undo the rename" }, `rename:${workspaceId}`);

  const apply = () => {
    if (!check.ok) return;
    const title = check.name; const workspaceId = request.workspaceId;
    onClose();
    const was = now;
    void runAction({ label: "Rename", toast, optimistic: named(workspaceId, title), run: () => rename({ workspaceId, title }), onSuccess: refresh, failure: "Couldn't rename the workspace",
      success: r => {
        if (!hasToastHost()) return `Renamed to ${r.title}`;
        pushToast("success", `Renamed to ${r.title}`, [{ label: "Undo", onPress: () => undo(workspaceId, was) }], { durationMs: RENAME_UNDO_MS, keep: true });
        return null;
      } }, `rename:${workspaceId}`);
  };

  const field = { minHeight: compact ? 44 : 34, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, color: c.foreground, backgroundColor: c.surface1, fontSize: compact ? 16 : 14,
    borderColor: invalidHint ? hintColor : c.border };
  const counter = name.trim().length;
  // Only near the limit: the reason text covers the rest (words, keys, branch names).
  const showCounter = counter > limits.chars - 15;
  const waiting = phase === "suggesting" && !name;
  return <Modal title="Rename title with AI" icon={<Icon name="Sparkles" size={18} color={c.foregroundMuted} />} open onOpenChange={next => { if (!next) onClose(); }}>
    {/* Rename and Undo stay under the body in a short window (invariant 43, DialogFrame). */}
    <DialogFrame compact={compact} edge={c.border} scope={inner => <SubmitScope enabled={canRename} onSubmit={apply}>{inner}</SubmitScope>}
      contentContainerStyle={{ padding: compact ? 16 : 20, gap: compact ? 16 : 14, maxWidth: 520 }}
      footer={<View style={{ gap: compact ? 16 : 14, maxWidth: 520, paddingHorizontal: compact ? 16 : 20, paddingBottom: compact ? 16 : 20 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
          {/* After a failed suggestion with nothing typed, Try again is the likely next step, so it leads. */}
          {phase === "error" && !canRename
            ? <Button theme={theme} compact={compact} kind="primary" icon="RefreshCw" title="Try again" onPress={() => void suggest()} />
            : <>
              <Button shortcut={canRename} theme={theme} compact={compact} kind="primary" icon="Check" title="Rename" disabled={!canRename} onPress={apply} />
              <Button theme={theme} compact={compact} kind="ghost" icon="RefreshCw" title={phase === "error" ? "Try again" : "Suggest another"} disabled={phase === "suggesting"} onPress={() => void suggest()} />
            </>}
        </View>
        {info?.last && <View style={{ borderTopWidth: 1, borderTopColor: c.border, paddingTop: compact ? 12 : 10, flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <Text style={[t.small, { flex: 1, minWidth: 160 }]} numberOfLines={2}>Renamed from {info.last.from} {ago(info.last.at)}</Text>
          <Button theme={theme} compact={compact} kind="ghost" icon="Undo2" title="Undo last rename" onPress={() => { onClose(); undo(request.workspaceId, info.last!.from); }} />
        </View>}
      </View>}>
        <View style={{ gap: 2 }}>
          <Text style={t.small}>Now</Text>
          <Text numberOfLines={2} style={t.body}>{now || "…"}</Text>
        </View>
        <View style={{ gap: 6 }}>
          <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
            <Text style={t.label}>New name</Text>
            {showCounter && <Text style={[t.small, { fontVariant: ["tabular-nums"] }, counter > limits.chars ? { color: c.statusDanger } : null]}>{counter}/{limits.chars}</Text>}
          </View>
          <View>
            <Field ref={input} accessibilityLabel="New name" accessibilityHint="Suggested from the Summary, PRs and linked items" value={name} autoFocus={!compact} selectTextOnFocus
              placeholder={waiting ? "" : "Type a name"} placeholderTextColor={c.foregroundMuted}
              onChangeText={v => { typed.current = true; setName(v); setEdited(true); }} autoCapitalize="sentences" maxLength={limits.chars + 20} style={field} />
            {waiting && <View pointerEvents="none" accessibilityLiveRegion="polite" style={{ position: "absolute", left: 10, top: 0, bottom: 0, flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Spinner color={c.foregroundMuted} size={12} />
              <Text style={[t.meta, { color: c.foregroundMuted }]}>Suggesting a name…</Text>
            </View>}
          </View>
          {phase === "error" && !edited && <View accessibilityRole="alert" style={{ flexDirection: "row", gap: 6 }}>
            <View style={{ paddingTop: 2 }}><Icon name="TriangleAlert" size={13} color={c.statusWarning} /></View>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={[t.meta, { color: c.statusWarning }]}>{jobFailed ? "Couldn't suggest a name. Type one, or try again." : error || "Couldn't load this workspace. Type a name, or try again."}</Text>
              {jobFailed && !!error && (details
                ? <Text selectable style={t.small}>{error}</Text>
                : <Pressable accessibilityRole="button" onPress={() => setDetails(true)} style={{ alignSelf: "flex-start" }}><Text style={[t.small, { textDecorationLine: "underline" }]}>Details</Text></Pressable>)}
            </View>
          </View>}
          {invalidHint && !check.ok && <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", gap: 6 }}>
            <View style={{ paddingTop: 1 }}><Icon name="CircleAlert" size={13} color={hintColor} /></View>
            <Text style={[t.small, { flex: 1, color: hintColor }]}>{check.reason}</Text>
          </View>}
          {(!edited || !name.trim()) && !invalidHint && phase !== "error" && <Text style={t.small}>{nameRule(limits)}</Text>}
          {phase === "ready" && !edited && !!info?.notice && <Text accessibilityLiveRegion="polite" style={[t.small, { color: c.statusWarning }]}>{info.notice}</Text>}
        </View>
    </DialogFrame>
  </Modal>;
}
