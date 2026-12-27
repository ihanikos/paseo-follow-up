import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { View } from "react-native";
import { useToast } from "@getpaseo/plugin/client/ui";
import { answerStillNeededRpc, stillNeededRpc } from "../shared/contracts";
import { BarBtn } from "./action-row";
import { useRoutedRpc as useRpc } from "./fleet";
import { useText } from "./i18n";
import { FoldRow, type Theme } from "./kit";
import { Line } from "./still-needed-line";
import { runAction } from "./toast-store";

/**
 * What Follow-up closed on a fact this week (an-ask-closes-only-on-a-fact), each with its reason and Undo; nothing when it
 * closed none. Under the open Still needed? row, and in Settings, Agents, since a list of closes alone never makes a row.
 */
export function ClosedAsks({ theme, compact, onUndone, inset }: { theme: Theme; compact: boolean; onUndone?: () => void; inset?: number }) {
  const tr = useText(), toast = useToast(), c = theme.colors;
  const read = useRpc(stillNeededRpc), answer = useRpc(answerStillNeededRpc);
  const list = useQuery({ queryKey: ["follow-up", "closed-asks"], queryFn: () => read({}), staleTime: 15_000 });
  const [open, setOpen] = useState(false), [back, setBack] = useState<readonly string[]>([]);
  const closed = (list.data?.closed ?? []).filter(x => !back.includes(x.id)), look = { theme, compact };
  if (!closed.length) return null;
  const undo = (id: string, name: string) => void runAction({ label: tr("needsYou.dismiss.undo"), toast, run: () => answer({ ask: id, answer: "undo" }), success: r => r.text, failure: tr("needsYou.dismiss.couldnTBringBack", { name }),
    optimistic: () => { setBack(s => [...s, id]); return { confirm() {}, drop: () => setBack(s => s.filter(x => x !== id)) }; },
    onSuccess: () => { void list.refetch(); onUndone?.(); } }, `closed-ask:${id}`);
  return <View style={{ marginLeft: inset }}>
    <FoldRow {...look} label={tr("app.stillNeeded.closedThisWeek", { n: closed.length })} open={open} onPress={() => setOpen(o => !o)} icon="CircleCheck" iconColor={c.foregroundMuted} />
    {open && closed.map(x => <Line key={x.id} c={c} compact={compact} stacked={false} first label={x.title} title={x.title} meta={x.reason}
      acts={<BarBtn c={c} compact={compact} small primary={false} disabled={false} b={{ name: tr("needsYou.dismiss.undo"), icon: "Undo2", key: null }} onPress={() => undo(x.id, x.title)} />} />)}
  </View>;
}
