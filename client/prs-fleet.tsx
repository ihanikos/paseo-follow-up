import * as sdk from "@getpaseo/plugin/client";
import { createContext, useCallback, useContext, useMemo, useRef, type ReactNode } from "react";
import { useRoutedRpc } from "./fleet";
import { assistantChoice, assistantRpc } from "./assistant-host";
import { settingsCopies } from "./settings-copies";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { textNow } from "./i18n";
import { prBatchRpc, prInboxRpc, prReviewActRpc, prReviewRpc, prSeenRpc, setPrSectionsRpc } from "../shared/contracts";
import { errorText } from "../shared/errors";
import { mergeInboxViews, mergedBoot, splitByOwner } from "../shared/prs-fleet";
import { prKey } from "../shared/pr-inbox";
import type { SidebarHost } from "../shared/sidebar-hosts";
import type { PrInboxView } from "../shared/pr-inbox";
import type { ReviewView } from "../shared/pr-review";

/**
 * one-pull-requests-page-over-every-host. With Follow-up on two hosts or more the Pull requests page reads every host's
 * copy and draws one merged view (shared/prs-fleet.ts); each action and each of the pane's reads goes to the PR's owner
 * (the host whose workspace tracks it, else the Assistant's host). One host: `createPrsFleet` returns null and the page
 * calls its own copy exactly as before.
 */
export type PrsCopy = { hostId: string; rpc: PluginClientContext["rpc"] };
type Call = <I, O>(contract: unknown, input: I) => Promise<O>;
const call = (c: PrsCopy) => c.rpc as unknown as Call;

type BatchInput = { action: string; keys: string[]; reviewers?: string[]; ack?: boolean };
type BatchReply = { results: { key: string; state: string; result: string; reviewers?: string[] }[]; refused: { key: string; why: string }[]; batch: string; boot: string };

export type PrsFleet = {
  /** The hosts it merges (sorted ids): part of the page's query key, so a merged read never shares a cache entry with one host's. */
  hosts: string;
  read(input: { fresh?: boolean; wait?: boolean; settle?: boolean }): Promise<PrInboxView>;
  batch(input: BatchInput): Promise<BatchReply>;
  seen(input: { key: string; updatedAt: number }): Promise<{ ok: boolean }>;
  saveSections(input: unknown): Promise<unknown>;
  /** The client of the host a PR's actions and pane reads go to. */
  rpcForKey(key: string, down?: Down): PluginClientContext["rpc"];
  /** The host whose workspace tracks a PR, by that workspace's id (Open workspace opens it there); null when unknown. */
  hostOfWorkspace(workspaceId: string): string | null;
};

/** Page batch ids start past any worker's own sequence, so a page batch reads as newer than what a worker ran before. */
let pageSeq = 1_000_000;

export function createPrsFleet(copies: readonly PrsCopy[], lead: () => string | null): PrsFleet | null {
  if (copies.length < 2) return null;
  let owners: Readonly<Record<string, string>> = {};
  let workspaceHosts = new Map<string, string>();
  const boots = new Map<string, string | undefined>();
  /** A host's batch id → the page's batch it was part of. */
  const aliases = new Map<string, string>();
  const leadId = () => { const l = lead(); return copies.some(c => c.hostId === l) ? l! : copies[0]!.hostId; };
  const copyOf = (hostId: string) => copies.find(c => c.hostId === hostId) ?? copies.find(c => c.hostId === leadId())!;
  return {
    hosts: copies.map(c => c.hostId).sort().join("|"),
    async read(input) {
      const replies = await Promise.allSettled(copies.map(c => call(c)<typeof input, PrInboxView>(prInboxRpc, input)));
      const views = copies.flatMap((c, i) => { const r = replies[i]!; return r.status === "fulfilled" ? [{ hostId: c.hostId, view: r.value }] : []; });
      if (!views.length) throw (replies[0] as PromiseRejectedResult).reason;
      for (const v of views) boots.set(v.hostId, v.view.boot);
      const merged = mergeInboxViews(views, leadId(), (h, b) => aliases.get(`${h}:${b}`) ?? b);
      owners = merged.owners;
      workspaceHosts = new Map(merged.view.prs.flatMap(p => p.workspace ? [[p.workspace, merged.owners[prKey(p)]!] as const] : []));
      return merged.view;
    },
    async batch(input) {
      const groups = [...splitByOwner(input.keys, owners, leadId())];
      const replies = await Promise.all(groups.map(([hostId, keys]) => call(copyOf(hostId))<BatchInput, BatchReply>(prBatchRpc, { ...input, keys }).then(r => ({ hostId, r }))));
      const id = `b${++pageSeq}-${Date.now()}`;
      for (const { hostId, r } of replies) { if (r.batch) aliases.set(`${hostId}:${r.batch}`, id); boots.set(hostId, r.boot); }
      return {
        results: replies.flatMap(x => x.r.results), refused: replies.flatMap(x => x.r.refused), batch: id,
        boot: mergedBoot([...boots].map(([hostId, boot]) => ({ hostId, boot }))),
      };
    },
    // Read marks go to every host, so whichever host's row is drawn next reads the same.
    async seen(input) {
      const r = await Promise.allSettled(copies.map(c => call(c)<typeof input, { ok: boolean }>(prSeenRpc, input)));
      return { ok: r.some(x => x.status === "fulfilled" && x.value.ok) };
    },
    // The page's sections are the Assistant's host's (one-host since invariant 481's table).
    saveSections: input => call(copyOf(leadId()))(setPrSectionsRpc, input),
    // A PR the lists don't hold (a merged one, a link to one) still goes to the host whose workspace tracks it.
    rpcForKey: (key, down) => owners[key] ? copyOf(owners[key]).rpc : prOwnerRpc(key, down) ?? copyOf(leadId()).rpc,
    hostOfWorkspace: id => workspaceHosts.get(id) ?? null,
  };
}

export function usePrsFleet(copies: readonly PrsCopy[], lead: string | null): PrsFleet | null {
  const sig = copies.map(c => c.hostId).join("|");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => createPrsFleet(copies, () => lead), [sig, lead]);
}

/**
 * The page's query key: PRS_KEY with one host, its own key while merged. The first read can run before another host's
 * copy has registered (one host's view); under one key that read stayed cached as fresh when the merge began, and the
 * Assistant's PR cards (one host's read) wrote the same key, so the page lost the other host's workspaces.
 */
export const prsPageKey = (base: readonly unknown[], fleet: PrsFleet | null): readonly unknown[] => fleet ? [...base, "fleet", fleet.hosts] : base;

const RouterContext = createContext<PrsFleet | null>(null);
export function PrsFleetRouter({ fleet, children }: { fleet: PrsFleet | null; children: ReactNode }) {
  return <RouterContext.Provider value={fleet}>{children}</RouterContext.Provider>;
}

/**
 * The page's owner rule for a PR read away from the page (a link's preview, the panel beside a view, a workspace's
 * sheet): the host whose workspace tracks it, the Assistant's host's first, else the Assistant's host. Read from what
 * each copy already holds, never by asking. Null with one host: this copy's own call. A `down` host's copy stays loaded
 * but answers nothing, so it is passed over: then the Assistant's host, or with that one down too the first that is up.
 */
export function prOwnerRpc(key: string, down: Down = NONE_DOWN): PluginClientContext["rpc"] | null {
  const copies = settingsCopies();
  if (copies.length < 2) return null;
  const lead = assistantChoice()?.hostId;
  const up = copies.filter(c => c.rpc && !down.has(c.knownHost() ?? "")), tracking = up.filter(c => c.tracksPr?.(key));
  return (tracking.find(c => !!lead && c.knownHost() === lead) ?? tracking[0])?.rpc ?? (lead && down.has(lead) ? up[0]?.rpc ?? null : assistantRpc());
}
/** The calls about a review not sent yet, which only the host it was written on has. Every other call about a PR stores
 * nothing on a host, so any host that is up can take it. */
const ON_DRAFTS: ReadonlySet<string> = new Set([prReviewRpc.name, prReviewActRpc.name]);
type Rpc = PluginClientContext["rpc"];
/** The host whose unsent review this client last showed for a PR (null: this copy's own). Its review calls stay there. */
const holders = new Map<string, Rpc | null>();
/** Paseo's own errors for a call its host never got. One that was sent and lost its answer may have been done: not this. */
const notSent = (error: unknown) => { const e = error as { code?: unknown; outcome?: unknown } | null; return e?.outcome !== "unknown" && (e?.code === "DAEMON_CONNECTION_LOST" || /^(Paseo host is disconnected|Transport not connected)/.test(errorText(error))); };
/** The hosts Paseo says it can't reach now. */
type Down = ReadonlySet<string>;
const NONE_DOWN: Down = new Set();
const useDownHosts = (): { current: Down } => {
  const hosts = (sdk as unknown as { useHosts?(): readonly SidebarHost[] }).useHosts?.() ?? [], down = useRef(NONE_DOWN);
  down.current = new Set(hosts.filter(h => h.status !== "online").map(h => h.serverId));
  return down;
};

/**
 * The fleet's routed `useRpc` (fleet-sources-route-to-the-owner), sent to the PR's owner over several hosts: inputs that
 * name a PR `key`, or every input when the caller says which PR it is about (`forKey`: an image in its words). A host that
 * never got the call is replaced by this copy's own, except for a review it holds: that one fails and says why.
 */
export function usePrRpc<C extends Parameters<typeof useRoutedRpc>[0]>(contract: C, forKey?: string): ReturnType<typeof useRoutedRpc<RpcIn<C>, RpcOut<C>>> {
  const plain = useRoutedRpc(contract) as unknown as (input: unknown) => Promise<unknown>;
  const fleet = useContext(RouterContext), down = useDownHosts();
  return useCallback(async (input: unknown) => {
    const key = forKey ?? (input as { key?: unknown } | null)?.key;
    if (typeof key !== "string") return plain(input);
    const ask = (rpc: Rpc | null) => rpc ? (rpc as unknown as Call)<unknown, unknown>(contract, input) : plain(input);
    const drafts = ON_DRAFTS.has((contract as { name: string }).name);
    let held = drafts && holders.has(key), at = held ? holders.get(key)! : null, out: unknown;
    if (held) try { out = await ask(at); } catch (error) {
      if (notSent(error)) throw new Error(textNow()("prs.beside.offline"));
      // Its copy was updated since: the new one is found as any PR's host is.
      if (!/^Plugin has stopped/.test(errorText(error))) throw error;
      held = false;
    }
    if (!held) {
      at = fleet ? fleet.rpcForKey(key, down.current) : prOwnerRpc(key, down.current);
      try { out = await ask(at); } catch (error) { if (!at || !notSent(error)) throw error; out = await ask(at = null); }
    }
    if (drafts) {
      const review = ((out as { review?: ReviewView } | null)?.review ?? out) as ReviewView | null;
      if (review?.comments?.length || review?.summary) holders.set(key, at); else holders.delete(key);
    }
    return out;
  }, [fleet, plain, contract, forKey, down]) as never;
}
type RpcIn<C> = C extends { input: infer I } ? I extends import("zod").ZodType ? I : never : never;
type RpcOut<C> = C extends { output: infer O } ? O extends import("zod").ZodType ? O : never : never;
