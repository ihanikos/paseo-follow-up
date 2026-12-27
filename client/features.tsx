import { useText } from "./i18n";
import { useSyncExternalStore } from "react";
import { View } from "react-native";
import { useLineRpc } from "./fleet";
import type { LineHost } from "./assistant-host";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { featuresRpc, setFeatureRpc } from "../shared/contracts";
import { featureById, featureOn, type FeatureId, type FeatureState } from "../shared/features.mjs";
import { displayValues } from "./display-store";
import { subscribeDisplay } from "./display-store";
import { errorText, type Theme } from "./kit";
import { SwitchRow } from "./settings-rows";

/**
 * The screens' side of the feature registry (shared/features.mjs, invariant 242 one-switch-per-big-feature).
 *
 * - `featureOnNow(id)` / `useFeatureOn(id)`: whether a feature is on, live. A Display-backed switch reads the Display
 *   feed this client already follows (`subscribeDisplay`), so a switch flipped anywhere (Settings, `set_feature`,
 *   another device) shows or hides its surfaces on the next push, with no reload and no read of its own. Unknown is on
 *   (invariant 7).
 * - `FeatureSwitch`: the one header switch every feature's settings section draws, writing through `follow.set-feature`
 *   (the RPC the usage page and the agent action `set_feature` use). Off, the settings under it stay as they are and can still be changed.
 */
export const featuresKey = ["follow-up", "features"];

export function featureOnNow(id: FeatureId): boolean {
  const f = featureById(id);
  if (!f || f.store !== "display") return true;
  return featureOn(id, displayValues());
}
export function useFeatureOn(id: FeatureId): boolean {
  return useSyncExternalStore(subscribeDisplay, () => featureOnNow(id), () => true);
}
/** Calls `on(value)` now and on every change of a Display-backed switch; returns the unsubscribe. For registrations. */
export function followFeature(id: FeatureId, on: (value: boolean) => void): () => void {
  let last = featureOnNow(id);
  on(last);
  return subscribeDisplay(() => { const now = featureOnNow(id); if (now !== last) { last = now; on(now); } });
}

/** Every switch's state (follow.features), re-read when the Display document changes. */
export function useFeatures(host: LineHost | null = null) {
  const tr = useText();
  const read = useLineRpc(featuresRpc, host); const write = useLineRpc(setFeatureRpc, host); const cache = useQueryClient(); const toast = useToast();
  // The Display feed's version: a push re-keys the query, so a switch flipped elsewhere reads back here.
  const version = useSyncExternalStore(subscribeDisplay, () => JSON.stringify(displayValues() ?? null), () => "null");
  const key = host ? [...featuresKey, version, host.hostId] : [...featuresKey, version];
  const query = useQuery({ queryKey: key, queryFn: () => read({}), staleTime: 30_000 });
  const change = useMutation({
    mutationFn: (input: { id: FeatureId; on: boolean }) => write(input),
    onSuccess: (value, input) => {
      cache.setQueryData(key, value);
      void cache.invalidateQueries({ queryKey: featuresKey });
      const f = value.features.find(x => x.id === input.id);
      if (f) toast.show(tr(input.on ? "app.features.enabled" : "app.features.disabled", { feature: f.label }), { variant: "success" });
    },
    onError: error => toast.error(errorText(error)),
  });
  return { query, change };
}

/** One feature's state from `useFeatures`, or its live Display value until that read lands. `host`: that host's switch, off until its read lands. `unread`: nothing has said yet whether it is on. */
export function useFeature(id: FeatureId, host: LineHost | null = null): { state: FeatureState | null; on: boolean; unread: boolean; busy: boolean; set: (on: boolean) => void } {
  const { query, change } = useFeatures(host);
  const here = useFeatureOn(id), live = host ? false : here;
  const state = query.data?.features?.find(f => f.id === id) ?? null;
  const pending = change.isPending && change.variables?.id === id ? change.variables.on : null;
  return { state, on: pending ?? state?.on ?? live, unread: query.isPending && (!!host || !displayValues()), busy: change.isPending, set: on => change.mutate({ id, on }) };
}

/**
 * The feature's switch, first in its settings section: its name, one line (what it does while on, what off stops while
 * off) and the switch. `label` overrides the row's words where the section already names the feature.
 */
export function FeatureSwitch({ id, label, host, look }: { id: FeatureId; label?: string; host?: LineHost | null; /** One row of a card, or an option of one (client/settings-rows.tsx). */ look: { theme: Theme; compact: boolean; lead?: boolean; /** Its name says it all. */ bare?: boolean } }) {
  const f = useFeature(id, host);
  const def = featureById(id)!;
  return <SwitchRow theme={look.theme} compact={look.compact} lead={look.lead} testID={`feature-switch-${id}`} label={label ?? def.label} hint={look.bare ? undefined : f.on ? def.does : def.off} value={f.on} onChange={f.set} />;
}
