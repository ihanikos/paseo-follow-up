import * as sdk from "@getpaseo/plugin/client";
import { createContext, useCallback, useContext, useMemo, useRef, type ReactNode } from "react";
import { textNow } from "./i18n";
import { useRoutedRpc } from "./fleet";
import { assistantChoice, assistantRpc } from "./assistant-host";
import { copyHost } from "./last-known";
import { settingsCopies } from "./settings-copies";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { prBatchRpc, prInboxRpc, prReviewActRpc, prReviewRpc, prSeenRpc, setPrSectionsRpc } from "../shared/contracts";
import { errorText } from "../shared/errors";
import { mergeInboxViews, mergedBoot, splitByOwner } from "../shared/prs-fleet";
import { prKey } from "../shared/pr-inbox";
import type { SidebarHost } from "../shared/sidebar-hosts";
import type { PrInboxView } from "../shared/pr-inbox";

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
  /**
   * Takes the owners of the list the page draws. It is often not this instance's own read: the query cache's, the list
   * kept from the last session, or another instance's (the page mounted again, the Assistant's host chosen).
   */
  adopt(view: PrInboxView): void;
  /** The host a PR's actions and pane reads go to, and its client. */
  hostForKey(key: string): string;
  rpcForKey(key: string): PluginClientContext["rpc"];
  /** One host's client; null: it isn't connected. */
  rpcOf(hostId: string): PluginClientContext["rpc"] | null;
};

/** Page batch ids start past any worker's own sequence, so a page batch reads as newer than what a worker ran before. */
let pageSeq = 1_000_000;
/** Each host's last known boot, and its batch id → the page's batch it was part of: they outlive an instance, as the cached list does. */
const boots = new Map<string, string | undefined>();
const aliases = new Map<string, string>();
const ownersOf = (view: PrInboxView): Record<string, string> => Object.fromEntries(view.prs.flatMap(p => p.host ? [[prKey(p), p.host]] : []));

export function createPrsFleet(copies: readonly PrsCopy[], lead: () => string | null): PrsFleet | null {
  if (copies.length < 2) return null;
  let owners: Readonly<Record<string, string>> = {};
  let adopted: PrInboxView | null = null;
  const leadId = () => { const l = lead(); return copies.some(c => c.hostId === l) ? l! : copies[0]!.hostId; };
  const copyOf = (hostId: string) => copies.find(c => c.hostId === hostId) ?? copies.find(c => c.hostId === leadId())!;
  const hostForKey = (key: string) => copyOf(owners[key] ?? leadId()).hostId;
  return {
    hosts: copies.map(c => c.hostId).sort().join("|"),
    async read(input) {
      const replies = await Promise.allSettled(copies.map(c => call(c)<typeof input, PrInboxView>(prInboxRpc, input)));
      const views = copies.flatMap((c, i) => { const r = replies[i]!; return r.status === "fulfilled" ? [{ hostId: c.hostId, view: r.value }] : []; });
      if (!views.length) throw (replies[0] as PromiseRejectedResult).reason;
      for (const v of views) boots.set(v.hostId, v.view.boot);
      const merged = mergeInboxViews(views, leadId(), (h, b) => aliases.get(`${h}:${b}`) ?? b);
      owners = merged.owners;
      return merged.view;
    },
    async batch(input) {
      const groups = [...splitByOwner(input.keys, owners, leadId())];
      const replies = await Promise.all(groups.map(([hostId, keys]) => call(copyOf(hostId))<BatchInput, BatchReply>(prBatchRpc, { ...input, keys }).then(r => ({ hostId, r }))));
      const id = `b${++pageSeq}-${Date.now()}`;
      for (const { hostId, r } of replies) { if (r.batch) aliases.set(`${hostId}:${r.batch}`, id); boots.set(hostId, r.boot); }
      return {
        results: replies.flatMap(x => x.r.results), refused: replies.flatMap(x => x.r.refused), batch: id,
        boot: mergedBoot(copies.flatMap(({ hostId }) => boots.has(hostId) ? [{ hostId, boot: boots.get(hostId) }] : [])),
      };
    },
    // Read marks go to every host, so whichever host's row is drawn next reads the same.
    async seen(input) {
      const r = await Promise.allSettled(copies.map(c => call(c)<typeof input, { ok: boolean }>(prSeenRpc, input)));
      return { ok: r.some(x => x.status === "fulfilled" && x.value.ok) };
    },
    // The page's sections are the Assistant's host's (one-host since invariant 481's table).
    saveSections: input => call(copyOf(leadId()))(setPrSectionsRpc, input),
    adopt(view) { if (view !== adopted) { adopted = view; owners = ownersOf(view); } },
    hostForKey,
    rpcForKey: key => copyOf(hostForKey(key)).rpc,
    rpcOf: hostId => copies.find(c => c.hostId === hostId)?.rpc ?? null,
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

const RouterContext = createContext<{ fleet: PrsFleet | null; alone?: string | undefined }>({ fleet: null });
/** The merged page's fleet, on the page and in a panel opened from it; null elsewhere and with one host. */
export const usePageFleet = () => useContext(RouterContext).fleet;
/** Goes around the page's KeyboardRoom: that draws the panel a PR opens in, whose calls go where the page's own do.
 * `alone`: the host the page calls while no other is online; with a fleet there are others. */
export function PrsFleetRouter({ fleet, alone, children }: { fleet: PrsFleet | null; alone?: string | undefined; children: ReactNode }) {
  const route = useMemo(() => ({ fleet, alone: fleet ? undefined : alone }), [fleet, alone]);
  return <RouterContext.Provider value={route}>{children}</RouterContext.Provider>;
}
/**
 * The client of the copy of Follow-up on a host, for a view that knows no fleet: from the registry every copy joins
 * (`registerSettingsCopy`, on `globalThis`). `one`: one copy is running. That means "this is the only
 * computer" only while this view's own isn't known: a copy that is gone leaves the registry too.
 */
function copyOn(hostId: string): { one: boolean; rpc: PluginClientContext["rpc"] | undefined } {
  const copies = settingsCopies();
  return { one: copies.length < 2, rpc: copies.find(c => c.knownHost() === hostId)?.rpc };
}
/** Nothing was sent: the host it is for isn't connected. */
export class HostAway extends Error {}
/** A computer's name as Paseo shows it; its id while Paseo doesn't list it. */
export function useHostName(): (hostId: string) => string {
  const hosts = (sdk as { useHosts?(): readonly { serverId: string; label: string }[] }).useHosts?.() ?? [];
  return hostId => hosts.find(h => h.serverId === hostId)?.label.trim() || hostId;
}
/** The host a PR's calls go to now; undefined: not known (one host). */
export function usePrHost(): (key: string) => string | undefined {
  const { fleet, alone } = useContext(RouterContext);
  return useCallback((key: string) => fleet ? fleet.hostForKey(key) : alone, [fleet, alone]);
}

/** A pane read's own row (a PR the list doesn't hold, opened by its link) with the host that read it, whose workspace it names. */
export const withHost = <T,>(reply: T, host: string): T => {
  const { pr, review } = (reply ?? {}) as { pr?: object; review?: object };
  return pr ? { ...reply, pr: { ...pr, host } } : review ? { ...reply, review: { ...review, host } } : reply;
};

/**
 * The page's owner rule for a PR read away from the page (a link's preview, the panel beside a view, a workspace's
 * sheet): the host whose workspace tracks it, the Assistant's host's first, else the Assistant's host. Read from what
 * each copy already holds, never by asking. Null with one host: this copy's own call. A `down` host's copy stays loaded
 * but answers nothing, so it is passed over: then the Assistant's host, or with that one down too (none chosen yet: with this copy's own down) the first that is up.
 */
function prOwner(key: string, down: Down): { rpc: PluginClientContext["rpc"]; host: string | null } | null {
  const copies = settingsCopies();
  if (copies.length < 2) return null;
  const lead = assistantChoice()?.hostId ?? null;
  const up = copies.filter(c => c.rpc && !down.has(c.knownHost() ?? "")), tracking = up.filter(c => c.tracksPr?.(key));
  const own = tracking.find(c => !!lead && c.knownHost() === lead) ?? tracking[0] ?? (down.has(lead ?? copyHost() ?? "") ? up[0] : undefined), assistant = assistantRpc();
  return own?.rpc ? { rpc: own.rpc, host: own.knownHost() } : assistant && !(lead && down.has(lead)) ? { rpc: assistant, host: lead } : null;
}
/** The calls about a review not sent yet: it is kept on the host it was written on (a-review-stays-on-its-computer), so
 * these never move with the PR's owner. Nor does a check added to repairs: its batch is this host's. */
const ON_DRAFTS: ReadonlySet<string> = new Set([prReviewRpc.name, prReviewActRpc.name]);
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
 * The fleet's routed `useRpc` (fleet-sources-route-to-the-owner), sent to the PR's owner while the page is merged
 * over several hosts, in a panel opened from it too (inputs that name a PR: `key`, or a check added to repairs). `at`: only that host, whoever owns the
 * PR by the newest read of the list, which may have missed a host or been made without it (a-review-stays-on-its-computer).
 * Outside the page (a workspace's PR sheet, a PR link's preview, the panel beside a view) no router says which hosts there
 * are: a call goes to the PR's owner (`prOwner`), a review's to this copy's own host, one for another host to the copy
 * there or nowhere, and every answer still says whose it is. `forKey`: the PR a call is about that names none (an image
 * in its words). A host that never got the call is replaced by this copy's own, or with that one away too by another that is up, except for `at` and a review's calls.
 */
export function usePrRpc<C extends Parameters<typeof useRoutedRpc>[0]>(contract: C, forKey?: string): (input: Parameters<ReturnType<typeof useRoutedRpc<RpcIn<C>, RpcOut<C>>>>[0], at?: string) => ReturnType<ReturnType<typeof useRoutedRpc<RpcIn<C>, RpcOut<C>>>> {
  const plain = useRoutedRpc(contract) as unknown as (input: unknown) => Promise<unknown>;
  const { fleet, alone } = useContext(RouterContext), down = useDownHosts();
  return useCallback(async (input: unknown, at?: string) => {
    const named = input as { key?: unknown; repairCheck?: { prKey?: unknown } } | null;
    const key = forKey ?? named?.key ?? named?.repairCheck?.prKey;
    if (typeof key !== "string") return plain(input);
    const stays = !!at || !!named?.repairCheck || ON_DRAFTS.has((contract as { name: string }).name), own = alone ?? copyHost();
    const owner = stays || fleet || alone !== undefined ? null : prOwner(key, down.current);
    const host = at ?? (fleet ? fleet.hostForKey(key) : owner ? owner.host : own);
    if (!host && !owner) return plain(input);
    const there = fleet || owner || host === own || alone !== undefined ? null : copyOn(host!);
    const rpc = (owner ? owner.rpc : fleet ? fleet.rpcOf(host!) : host === own || !own && there?.one ? (_: unknown, i: unknown) => plain(i) : there?.rpc) as Call | null | undefined;
    if (!rpc) throw new HostAway(textNow()("prs.session.away"));
    const from = (r: unknown, h: string | null | undefined) => !h ? r : contract as unknown === prReviewRpc ? { ...r as object, host: h } : withHost(r, h);
    try { return from(await rpc(contract, input), host); }
    catch (error) {
      if (stays || alone !== undefined || !notSent(error)) throw error;
      const mine = copyHost(), away = !!mine && (mine === host || down.current.has(mine)), other = away ? prOwner(key, new Set([...down.current, host ?? ""])) : null;
      if (away && !other) throw error;
      return other ? from(await other.rpc(contract as never, input as never), other.host) : from(await plain(input), mine);
    }
  }, [fleet, alone, plain, contract, forKey, down]) as never;
}
type RpcIn<C> = C extends { input: infer I } ? I extends import("zod").ZodType ? I : never : never;
type RpcOut<C> = C extends { output: infer O } ? O extends import("zod").ZodType ? O : never : never;
