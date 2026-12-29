import { useEffect, useState, type ReactNode } from "react";
import { View, type ViewStyle } from "react-native";
import { Text } from "./text";
import { useText } from "./i18n";
import { Button, focusSoon, SubmitScope, type Theme } from "./kit";
import { archiveAllConfirm } from "../shared/finish";
import type { Workstream } from "../shared/home";

/**
 * Home's Ready to archive header with Archive N (finished workspaces leave, invariant 087): one press opens one
 * confirm under the header, in the words of the row menu's archive confirm (shared/finish.ts archiveAllConfirm); the
 * confirm's Archive N runs `follow.archive-finished` for these rows (the agent tool archive_finished runs the same
 * handler). No agent is messaged; Paseo's own archive runs, never forced.
 */
export function ArchiveAllHeader({ head, rows, theme, touch, dense, onArchiveAll }: {
  head: ReactNode; rows: readonly Workstream[]; theme: Theme; touch: boolean; dense: boolean;
  onArchiveAll: (rows: readonly Workstream[]) => Promise<void>;
}) {
  const tr = useText();
  const c = theme.colors;
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const count = rows.length;
  const run = async () => {
    setBusy(true);
    try { await onArchiveAll(rows); setConfirming(false); } finally { setBusy(false); }
  };
  return <View>
    <View style={{ flexDirection: "row", alignItems: "center" }}>
      <View style={{ flex: 1 }}>{head}</View>
      {!confirming && <View style={{ marginRight: touch ? 16 : dense ? 8 : 16, marginTop: touch ? 8 : dense ? 4 : 8 }}>
        <Button testID="follow-up-archive-all" theme={theme} compact icon="Archive" title={tr("home.homeList.archiveAll", { count })}
          accessibilityLabel={tr("home.homeList.archiveAllLabel", { count })} onPress={() => setConfirming(true)} />
      </View>}
    </View>
    {confirming && <ArchiveConfirm testID="follow-up-archive-all" theme={theme} big={!touch} count={count} busy={busy} title={tr("home.homeList.archiveAll", { count })}
      style={{ marginHorizontal: touch ? 16 : dense ? 8 : 16, marginTop: 6 }} onGo={() => void run()} onCancel={() => setConfirming(false)} />}
  </View>;
}

/** The confirm before several workspaces are archived in one press: Archive N's, and the weekly archive review's. */
export function ArchiveConfirm({ testID, theme, big, count, title, question: asks, lines: says, busy, style, onGo, onCancel }: {
  testID: string; theme: Theme; /** Touch-sized buttons. */ big: boolean; count: number; title: string; /** Its own question, over what archiving does. */ question?: string; /** What it does, said for this one, in place of the words for several. */ lines?: readonly string[]; busy?: boolean; style?: ViewStyle; onGo: () => void; onCancel: () => void;
}) {
  const tr = useText();
  const c = theme.colors;
  // The button that opened it is gone and focus with it: Cancel takes it, so the keys work and a second Enter archives nothing.
  useEffect(() => { focusSoon(`${testID}-cancel`); }, []);
  const [question, ...lines] = archiveAllConfirm(count).split("\n");
  return <View testID={`${testID}-confirm`} style={{ marginBottom: 8, borderRadius: 8, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1, ...style }}><SubmitScope enabled={!busy} onSubmit={onGo} style={{ padding: 12, gap: 6 }}>
    <Text style={{ color: c.foreground, fontSize: 13, lineHeight: 18, fontWeight: "600" }}>{asks ?? question}</Text>
    {(says ?? lines).map(line => <Text key={line} style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17 }}>{line}</Text>)}
    <View style={{ flexDirection: "row", gap: 8, marginTop: 6, flexWrap: "wrap" }}>
      <Button testID={`${testID}-go`} theme={theme} kind="primary" shortcut compact={big} icon="Archive" loading={busy} disabled={busy} title={title} onPress={onGo} />
      <Button nativeID={`${testID}-cancel`} theme={theme} compact={big} disabled={busy} title={tr("home.homeList.cancel")} onPress={onCancel} />
    </View>
  </SubmitScope></View>;
}
