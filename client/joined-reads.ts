import { useMemo } from "react";
import type { ZodType, output } from "zod";
import type { PluginRpcContract } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { readsRpc } from "../shared/contracts";
import { afterFirstPaint } from "../shared/first-paint";
import { ownerRpcFor, useRoutedRpc } from "./fleet";

/**
 * Reads that start together go as one call (reads-that-start-together-are-one-call): Paseo opens a connection of its own
 * for every plugin call, so six small reads at an app's start cost six. "now": what the first screen shows, joined with
 * the others of the same turn. "painted": what it doesn't, once that screen is drawn;
 * from then on it is "now" too, so Set up again or an update never waits. An answer that is missing or no good (an
 * older host, one read that failed) is asked for by itself, so a read ends as it did before.
 */
type When = "now" | "painted";
type Send = (input: { reads: { name: string; input: unknown }[] }) => Promise<{ answers: { output?: unknown }[] }>;
type Contract<O> = { name: string; output: { parse(value: unknown): O } };
type Waiting = { contract: Contract<unknown>; input: object; own: () => Promise<unknown>; done: (answer: Promise<unknown>) => void };
const lines: Record<When, Waiting[]> = { now: [], painted: [] };
/** The sidebar, Home and the row's own read mount a moment apart. */
const GATHER_MS = 200;
let started = false;
/** Tests: whether the app has started already (a surface mounted later reads at once). */
export const setAppStarted = (yes: boolean) => { started = yes; };

function flush(when: When, send: Send): void {
  const reads = lines[when]; lines[when] = [];
  if (reads.length < 2) { for (const r of reads) r.done(r.own()); return; }
  const all = send({ reads: reads.map(r => ({ name: r.contract.name, input: r.input })) }).then(r => r.answers);
  reads.forEach((r, i) => r.done(all.then(answers => r.contract.output.parse(answers[i]!.output)).catch(r.own)));
}

function joined<O>(when: When, send: Send, contract: Contract<O>, input: object, own: () => Promise<O>): Promise<O> {
  return new Promise<O>(done => {
    if (lines[when].push({ contract, input, own, done: done as never }) > 1) return;
    if (when === "now" || started) { queueMicrotask(() => flush(when, send)); return; }
    // A window that isn't shown paints no frame: a second at most.
    const go = () => { started = true; flush(when, send); };
    afterFirstPaint(() => setTimeout(go, GATHER_MS)); setTimeout(go, 5 * GATHER_MS);
  });
}

/** The same outside a component, through the plugin's own client. */
export const joinedRead = <I extends ZodType, O extends ZodType>(when: When, client: Pick<PluginClientContext, "rpc">, contract: PluginRpcContract<I, O>, input: object = {}): Promise<output<O>> =>
  joined(when, reads => client.rpc(readsRpc, reads as never) as never, contract as never, input, () => client.rpc(contract, input as never)) as never;

/** `useRoutedRpc` for a read of `JOINED_READS` (server/joined-reads.ts): joined on this host, straight to the owner on another. */
export const useJoinedRpc = ((contract: Contract<unknown>, when: When = "now") => {
  const own = useRoutedRpc(contract as never) as (input: object) => Promise<unknown>, send = useRoutedRpc(readsRpc) as unknown as Send;
  return useMemo(() => (input: object) => ownerRpcFor(input, contract) ? own(input) : joined(when, send, contract, input, () => own(input)), [own, send]); // eslint-disable-line react-hooks/exhaustive-deps
}) as unknown as <C extends Parameters<typeof useRoutedRpc>[0]>(contract: C, when?: When) => ReturnType<typeof useRoutedRpc<C["input"], C["output"]>>;
