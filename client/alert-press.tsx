import { useEffect, useState, type ReactNode } from "react";
import { View } from "react-native";
import { useRoutedRpc as useRpc } from "./fleet";
import { useToast } from "@getpaseo/plugin/client/ui";
import { alertActRpc } from "../shared/contracts";
import { FIELD_VALUE_MAX, pressShape, type AlertField } from "../shared/alerts";
import { Field } from "./field";
import { openLinkSoon } from "./open-link";
import { onFieldValue } from "./field-handoff";
import { resyncLists } from "./live-copies";
import { runAction } from "./toast-store";
import { useText } from "./i18n";
import type { Theme } from "./kit";

/**
 * Another plugin's button, with what its action declares (shared/alerts.ts, invariant 262): `opens: "link"` opens the
 * https link the plugin answers (a browser tab opens on the click and follows the link when it comes, so popup
 * blockers let it through; the desktop app and phones open it through Paseo's own path), and `field` is one input
 * before the button whose value goes with that one press. The value lives in this row's state only: it is cleared
 * after every press and never kept, logged or shown back. Home's rows (AlertRows) and a workspace's Needs-you rows
 * both draw it, each with its own button shape (`button`).
 */
export function AlertAction({ theme, compact, id, action, workspaceId, button, after }: {
  theme: Theme; compact: boolean;
  /** `<source>/<key>`. */
  id: string;
  action: { label: string; opens?: "link"; field?: AlertField };
  /** The workspace a loopback link belongs to (Paseo's own browser), if any. */
  workspaceId?: string | null;
  /** The row's own button shape: `label` and `link` (draw the link icon) follow the field (shared/alerts.ts pressShape). */
  button: (press: () => void, busy: boolean, shape: { label: string; link: boolean; submits: boolean }) => ReactNode;
  /** After the press answered: `gone` when the row had already left Needs you. */
  after: (reply: { ok: boolean; gone?: boolean }) => void;
}) {
  const tr = useText();
  const c = theme.colors;
  const act = useRpc(alertActRpc);
  const toast = useToast();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  // A key typed in the row's Reply lands here (client/item-reply.tsx).
  const takes = !!action.field;
  useEffect(() => takes ? onFieldValue(id, setValue) : undefined, [id, takes]);
  // Empty, the button is the action (and opens its link); with text, it submits the field.
  const shape = pressShape(action, value, tr("app.alertRows.submit"));
  const press = () => {
    if (busy) return;
    const typed = shape.submits ? value : undefined;
    // In the click itself: a tab opened later is a popup the browser blocks.
    const link = shape.link ? openLinkSoon({ workspaceId }) : null;
    setBusy(true);
    void runAction({ label: shape.label, toast, run: () => act({ id, ...(typed !== undefined ? { value: typed } : {}) }),
      // A link that opened needs no toast: the browser is the answer.
      success: r => r.ok ? (r.url ? null : r.text) : null,
      onSuccess: r => {
        if (r.url) { if (link) link.go(r.url); else openLinkSoon({ workspaceId }).go(r.url); } else link?.cancel();
        // Only what this press sent: a key moved here from the Reply meanwhile stays.
        if (r.ok && typed !== undefined) setValue(now => now === typed ? "" : now);
        if (r.gone) resyncLists();
        if (!r.ok) toast.show(r.text, { variant: r.gone ? "info" : "warning" });
        after(r);
      },
      onError: () => link?.cancel(),
      failure: tr("app.alertRows.couldnTRun", { actionLabel: shape.label }) }, `alert:${id}`).finally(() => setBusy(false));
  };
  if (!action.field) return <>{button(press, busy, shape)}</>;
  const f = action.field;
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
    <Field accessibilityLabel={f.label} value={value} onChangeText={setValue} placeholder={f.placeholder || f.label} placeholderTextColor={c.foregroundMuted}
      secureTextEntry={!!f.secret} autoCapitalize="none" autoCorrect={false} autoComplete="off" spellCheck={false} editable={!busy} maxLength={FIELD_VALUE_MAX}
      onSubmitEditing={press} returnKeyType="go"
      style={{ flexShrink: 1, minWidth: 0, width: compact ? undefined : 176, flexGrow: compact ? 1 : 0, minHeight: compact ? 40 : 28, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderColor: c.border, color: c.foreground, backgroundColor: c.surface1, fontSize: 13 }} />
    {/* The field gives way, never the button: a narrow panel or a phone still reads the whole label. */}
    <View style={{ flexShrink: 0 }}>{button(press, busy, shape)}</View>
  </View>;
}
