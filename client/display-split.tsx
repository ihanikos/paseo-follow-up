// Every draggable divider in Follow-up (every-divider-is-saved): a ResizableSplit whose share is a Display field in
// SPLIT_FIELDS, saved per developer on the host when a drag ends and restored on load. Home's detail pane, Catch up's
// queue rail, the Pull requests page's pane and the workspace view's index use it (invariant 357 keeps it apart from
// the screens that draw it).
import { type ReactNode, useEffect, useState } from "react";
import { useSettings } from "@getpaseo/plugin/client";
import { useRoutedRpc as useRpc } from "./fleet";
import { useToast } from "@getpaseo/plugin/client/ui";
import { errorText } from "../shared/errors";
import type { Theme } from "./kit";
import { ResizableSplit } from "./split";
import { displayPreferences, displayRpc, writeDisplay, type DisplayClient } from "../shared/display";
import { SPLIT_FIELDS, splitFraction, type SplitField } from "../shared/split";
import { readSplitSeed, writeSplitSeed } from "../shared/settings-nav";
import { subscribeDisplay } from "./display-store";

export type SplitState = { fraction: number | undefined; commit: (next: number) => void };

/**
 * A divider's saved share and its one writer. A screen that sizes its side pane's content by the share (the Pull
 * requests pane) reads it here and hands the same state to DisplaySplit.
 */
export function useSplitFraction(field: SplitField): SplitState {
  const settings = useSettings(displayPreferences);
  const readDisplay = useRpc(displayRpc.read); const saveDisplay = useRpc(displayRpc.write);
  const toast = useToast();
  // The host's settings read paints once ready; the Display feed (an agent's set_display, another device) and this
  // device's own saves replace it. undefined = never set (the default); null = nothing pushed yet. Before either, this
  // device's last share draws, so a reload never draws the default and then jumps.
  const [pushed, setPushed] = useState<number | undefined | null>(null);
  const [seed] = useState(() => readSplitSeed(field));
  useEffect(() => subscribeDisplay(values => setPushed(values[field])), [field]);
  const host = settings.status === "ready" ? settings.values[field] : undefined;
  const fraction = splitFraction({ pushed, ready: settings.status === "ready", host, seed });
  // The host's value becomes this device's seed, so the next load's first frame draws it.
  useEffect(() => { if (fraction !== undefined && fraction !== seed) writeSplitSeed(field, fraction); }, [field, fraction, seed]);
  const commit = (next: number) => {
    setPushed(next);
    writeSplitSeed(field, next);
    const client: DisplayClient = { rpc: (contract, input) => (contract as unknown) === displayRpc.read ? readDisplay(input as never) : saveDisplay(input as never) };
    void writeDisplay(client, { [field]: next })
      .then(ok => { if (!ok) toast.error("Couldn't save the pane's width. It resets when this screen reopens."); })
      .catch(e => toast.error(errorText(e)));
  };
  return { fraction, commit };
}

type DisplaySplitProps = {
  theme: Theme; main: ReactNode; side: ReactNode; field: SplitField;
  /** The screen's own useSplitFraction(field), when it reads the share too, so the share is read once per mount. */
  state?: SplitState;
  defaultFraction: number | ((total: number) => number); minSide: number; minMain: number; label: string; testID: string;
  mainTestID?: string; sideTestID?: string; /** ResizableSplit's. */ full?: boolean;
};

/** A resizable side pane whose share is the Display field `field`, clamped to SPLIT_FIELDS[field]. */
export function DisplaySplit(props: DisplaySplitProps) {
  return props.state ? <SavedSplit {...props} state={props.state} /> : <OwnSplit {...props} />;
}
function OwnSplit(props: DisplaySplitProps) {
  return <SavedSplit {...props} state={useSplitFraction(props.field)} />;
}
function SavedSplit({ theme, main, side, field, state, defaultFraction, minSide, minMain, label, testID, mainTestID, sideTestID, full }: DisplaySplitProps & { state: SplitState }) {
  return <ResizableSplit theme={theme} main={main} side={side} testID={testID} full={full} mainTestID={mainTestID} sideTestID={sideTestID} label={label}
    fraction={state.fraction} defaultFraction={defaultFraction} range={[...SPLIT_FIELDS[field]]} minSide={minSide} minMain={minMain} onCommit={state.commit} />;
}
