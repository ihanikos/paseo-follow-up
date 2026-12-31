import { mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { bundleForNode } from "./support/node-bundle.ts";

/**
 * The real client stores (the live list, Needs you, Home's extras, the Display preferences), bundled for Node with
 * React Native and the host's UI kit stubbed, plus a fake host that counts RPCs and serves subscriptions the test can
 * close, refuse or push into. Used by tests/idle-rpc.test.ts and tests/feed-recovery.test.ts.
 */
const root = join(import.meta.dirname, "..");

export type Stores = {
  createLiveStore(client: never): { stop(): void; all(): { id: string; title: string }[]; get(id: string): unknown };
  acceptWorkspace(w: unknown): void;
  publishDisplay(values: Record<string, unknown>): void;
  createInboxStore(client: never): { stop(): void };
  createHomeExtras(client: never): { stop(): Promise<void>; sort(): string; priorities(): { id: string }[]; usage(): { accounts: unknown[] }; queue(): { needs: { key: string }[]; revision: string }; compass(): Record<string, string> };
  contributeDisplay(client: never, context: never): () => void;
  contributeNewRow(client: never, key: never, enter: never): () => void;
  contributeCatchUpRow(client: never, sources: never, screenId: string, open: () => void): () => void;
  contributePrsRow(client: never, enter: never): () => void;
  prsEntryShown(featureOn: boolean): boolean;
  prsOffered(): boolean | undefined;
  notePrsOffered(next: boolean): void;
  resetSharedReads(): void;
  startLastKnownClient(): () => void;
  keepLastKnown(now?: number): void;
  clearLastKnown(): void;
  noteLastKnownHost(id: string | null | undefined): void;
  noteFleetHost(id: string | null | undefined): void;
  expectDeviceRecords(on: boolean): void;
  loadDeviceRecords(records: Record<string, string>): void;
  setDeviceSaver(save: ((records: Record<string, string>) => void) | null): void;
  resetDeviceRecords(): void;
  registerKeptSidebar(): () => void;
  noteBuiltSidebar(model: unknown): void;
  resetKeptSidebar(): void;
  storesFilled(sources: unknown): boolean;
  createPaseoWorkspaces(client: never, hooks?: { onAdd?: (id: string) => void; onRemove?: (id: string) => void }): { stop(): Promise<void>; all(): { id: string; name: string; pr?: { title: string } | null; background?: boolean }[]; get(id: string): { id: string; name: string; background?: boolean } | undefined; markHelpers(ids: readonly string[]): void; adopt(state: unknown, hostId?: string | null): () => void; details(id: string): void; whole(): void; listed(): boolean };
};

let bundled: Promise<Stores> | null = null;
export function bundleStores(): Promise<Stores> {
  return bundled ??= (async () => {
    const dir = join(root, "node_modules", ".cache", "follow-client-stores");
    await mkdir(dir, { recursive: true });
    // Anything the UI modules import from React Native or the host's UI kit: inert components and an always-active app.
    // Named exports are listed (esbuild's CommonJS interop copies own keys), read from the client's own imports.
    const names = new Set<string>();
    for (const f of (await readdir(join(root, "client"))).filter(f => /\.tsx?$/.test(f))) {
      const src = await readFile(join(root, "client", f), "utf8");
      for (const m of src.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*"(react-native|@getpaseo\/plugin\/client(?:\/ui)?)"/g)) for (const n of m[1].split(",")) { const name = n.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]; if (name) names.add(name); }
    }
    const stubSource = `const app = { currentState: "active", addEventListener: () => ({ remove() {} }) };
const special = { AppState: app, Platform: { OS: "web", select: o => o.web ?? o.default }, StyleSheet: { create: s => s, hairlineWidth: 1 } };
const deep = new Proxy(function Stub() { return null; }, { get: (_t, k) => k === "then" || k === Symbol.toPrimitive ? undefined : deep, apply: () => deep, construct: () => deep });
for (const name of ${JSON.stringify([...names])}) exports[name] = special[name] ?? deep;`;
    bundledFile = await bundleForNode({ dir, name: "stores", stub: stubSource, options: stub => ({
      stdin: { contents: `export { createLiveStore, acceptWorkspace } from "./client/live"; export { createInboxStore } from "./client/inbox-store"; export { createHomeExtras } from "./client/home-view"; export { contributeDisplay } from "./client/display"; export { contributeNewRow } from "./client/new-entry"; export { contributeCatchUpRow } from "./client/sidebar-rows"; export { contributePrsRow, prsEntryShown, prsOffered, notePrsOffered } from "./client/prs-entry"; export { resetSharedReads } from "./client/shared-read"; export { publishDisplay } from "./client/display-store"; export { startLastKnownClient, keepLastKnown, clearLastKnown, noteLastKnownHost, noteFleetHost, expectDeviceRecords, loadDeviceRecords, setDeviceSaver, resetDeviceRecords } from "./client/last-known"; export { createPaseoWorkspaces } from "./client/home-data"; export { registerKeptSidebar, noteBuiltSidebar, resetKeptSidebar, storesFilled } from "./client/kept-sidebar";`, resolveDir: root, loader: "ts" },
      bundle: true, format: "esm", platform: "node", logLevel: "silent", jsx: "automatic",
      alias: { "react-native": stub, "@getpaseo/plugin/client/ui": stub, "@getpaseo/plugin/client": stub },
      external: ["react", "react/*", "zod", "@tanstack/*", "@getpaseo/plugin", "lucide-react-native"],
    }) });
    return import(`${pathToFileURL(bundledFile).href}?t=${Date.now()}`) as Promise<Stores>;
  })();
}

let bundledFile: string | null = null;
let copies = 0;
/**
 * Another host's copy of the same bundle: Paseo evaluates each host's client bundle on its own, so every copy has its
 * own module state and shares only `globalThis` (one-list-covers-every-host, invariant 356).
 */
export async function bundleStoresCopy(): Promise<Stores> {
  await bundleStores();
  return import(`${pathToFileURL(bundledFile!).href}?copy=${++copies}&t=${Date.now()}`) as Promise<Stores>;
}

/** Minimal answers per RPC; the stores tolerate anything else, and every call counts. */
const ANSWERS: Record<string, unknown> = {
  "follow.list": { workspaces: [], error: null, revision: 1, full: true, removed: [] },
  "follow.inbox-list": { etag: "e1", enabled: true, rows: [], unsorted: null, firstRun: false, batchUndo: null, signOffs: 0, error: null, overseer: null },
  "follow.priorities": { items: [] },
  "follow.usage": { available: false, source: null, accounts: [] },
};

/** What the worker does with a subscribe: serve it, refuse it (`ready` rejects), the call throws, or it accepts and drops it at once (a flapping host). */
export type SubscribeMode = "serve" | "refuse" | "throw" | "flap";
type Sub = { name: string; push(event: unknown): void; close(error?: Error): void; open: boolean };

export function fakeHost(withFeeds: boolean, answers: Record<string, unknown> = {}) {
  const calls: { at: number; name: string }[] = [];
  const subscriptions: string[] = [];
  const subscribed: { at: number; name: string; input: unknown; sent: string }[] = [];
  const open: Sub[] = [];
  let mode: (name: string) => SubscribeMode = () => "serve";
  const client: Record<string, unknown> = {
    rpc: async (contract: { name: string }) => { calls.push({ at: Date.now(), name: contract.name }); return answers[contract.name] ?? ANSWERS[contract.name] ?? (contract.name.endsWith(".read") ? { status: "ready", revision: "r1", values: {} } : {}); },
    paseo: { agents: { subscribe: () => () => undefined, list: async () => ({ entries: [], pageInfo: { nextCursor: null }, subscription: { release: async () => undefined } }) } },
    addSidebarHeaderItem: () => () => undefined,
  };
  if (withFeeds) client.subscribe = (contract: { name: string }, input: unknown, onEvent: (e: unknown) => void, options?: { onClosed?: (c: { error?: Error }) => void }) => {
    subscriptions.push(contract.name); subscribed.push({ at: Date.now(), name: contract.name, input, sent: JSON.stringify(input ?? null) });
    const m = mode(contract.name);
    if (m === "throw") throw new Error(`no subscription ${contract.name}`);
    let released = false;
    const sub: Sub = {
      name: contract.name, open: m === "serve" || m === "flap",
      push: event => { if (sub.open && !released) onEvent(event); },
      close: error => { if (!sub.open || released) return; sub.open = false; options?.onClosed?.({ error }); },
    };
    if (m === "serve") open.push(sub);
    const release = () => { released = true; sub.open = false; };
    const ready = m === "refuse" ? Promise.reject(new Error(`Unknown plugin subscription ${contract.name}`)) : Promise.resolve();
    // Two hops, so the subscriber sees `ready` before the drop.
    if (m === "flap") void ready.then(() => undefined).then(() => sub.close(new Error("subscription dropped")));
    return Object.assign(release, {
      ready,
      release: async () => release(),
    });
  };
  return {
    client, calls, subscriptions, subscribed,
    /** How the worker answers the next subscribes (a stopped worker, or an older one that doesn't know a topic). */
    setMode(next: (name: string) => SubscribeMode) { mode = next; },
    /** The worker exited: Paseo closes every open subscription with the reason. */
    closeAll() { for (const s of open.splice(0)) s.close(new Error("Plugin process exited: follow-up")); },
    /** Push an event to every open subscription to `name`. */
    push(name: string, event: unknown) { for (const s of open) if (s.name === name) s.push(event); },
    live: (name: string) => open.filter(s => s.name === name && s.open).length,
  };
}

/** Lets a resolved promise chain run (fake timers don't). */
export const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };
