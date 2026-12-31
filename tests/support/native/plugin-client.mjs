// @getpaseo/plugin/client under the strict native stand-in: hooks a rendered component may call, inert.
/** Every URL the client opened in the system browser, for tests (tests/link-open.test.ts). */
export const opened = [];
export const openExternalUrl = async url => { opened.push(url); };
export const useAgent = () => null;
/** What usePaseo returns: inert by default; `paseoHost.set(api)` hands a fake (tests/chat-keeps.test.ts). */
let paseoApi = {};
export const usePaseo = () => paseoApi;
export const paseoHost = { set(api) { paseoApi = api; } };
/** Every RPC a rendered component made, in order, with its input; `rpcReply` answers them (default: a sent answer). */
export const rpcCalls = [];
export const rpc = { reply: (_name, _input) => ({ question: { answer: { delivery: { state: "sent" } } } }) };
// Stable per contract, as Paseo's own useRpc is (a useCallback): an effect that depends on it doesn't re-run each render.
const callers = new Map();
const one = async (name, input) => { rpcCalls.push({ name, input }); return rpc.reply(name, input); };
/** `follow.reads` answers each read by its own name, as the worker does (index.server.ts): a test's reply never sees it. */
const joinedReply = async ({ reads }) => ({ answers: await Promise.all(reads.map(r => one(r.name, r.input).then(output => ({ output }), () => ({})))) });
export const useRpc = contract => {
  if (!callers.has(contract)) callers.set(contract, async input => contract?.name === "follow.reads" ? joinedReply(input) : one(contract?.name, input));
  return callers.get(contract);
};
/** What useSettings returns: inert by default; `settingsHost.set(state)` hands a saved document. */
let settingsState = { data: undefined };
let settingsHook = null;
export const useSettings = definition => settingsHook ? settingsHook(definition) : settingsState;
/** `hook`: a hook of the test's own, for a document that is read and saved while drawn (tests/review-words-on-a-phone.test.ts). */
export const settingsHost = { set(state) { settingsState = state; }, hook(fn) { settingsHook = fn; } };
// Paseo's signature: (tab, schema, defaultState) -> [state, set].
/** `tabState.override` replaces every tab's default state (a test that opens every fold, tests/phone-tab.test.ts). */
export const tabState = { override: null };
export const useTabState = (_tab, _schema, init) => [tabState.override ?? init, () => {}];
/**
 * Paseo's dictation hook: absent by default, as on a Paseo without it (0.16). `dictationHost.set(hook)` adds a fake,
 * `set(undefined)` removes it again; the live binding is what `import * as client` reads.
 */
export let usePaseoDictation = undefined;
export const dictationHost = { set(hook) { usePaseoDictation = hook; } };
/**
 * Paseo 0.16's translations: absent by default, as on Paseo 0.15. `translationHost.set("fr")` stands in for an app in
 * that language (useTranslation's `locale`), `set(undefined)` removes it again (tests/i18n.test.ts).
 */
export let useTranslation = undefined;
export const defineTranslations = definition => ({ resources: definition.resources, message: () => ({}) });
export const translationHost = {
  set(locale) { useTranslation = locale === undefined ? undefined : () => ({ locale, t: () => "" }); },
  /** A hook of the test's own as `useTranslation` (tests/hooks-every-render.test.ts: one that throws on a first render). */
  hook(fn) { useTranslation = fn; },
};
/**
 * Paseo 0.16's `useComposers`: present, and by default it knows no agent (`[]`), as for an agent the app hasn't
 * loaded. `composersHost.set(fn)` serves other composers, e.g. one without a `prompt` as the Android app handed over
 * (tests/composer-text.test.ts); `set(null)` goes back to none.
 */
let composersImpl = null;
export const useComposers = selector => composersImpl ? composersImpl(selector) : [];
export const composersHost = { set(fn) { composersImpl = fn; } };
/**
 * Paseo's host list and ref queries (tests/sidebar-every-host.test.ts): `refHost.set` hands the hosts, workspace refs
 * and titles a rendered sidebar reads. Empty by default.
 */
let refState = { hosts: [], workspaces: [], titles: {} };
export const refHost = { set(next) { refState = next; } };
export const useHosts = () => refState.hosts;
/**
 * Paseo 0.21's `useWorkspaces`: refs on the asked hosts; `where` sees each entry as its snapshot (a test's refs carry
 * the snapshot fields they need). `refHost.set({ ..., outside: true })` throws as Paseo's hook does outside the host's
 * state provider; `clientStateHost.set(false)` takes the export away, as on a host before client state.
 */
const listWorkspaces = (query = {}) => {
  if (refState.outside) throw new Error("Plugin state hooks must run inside a plugin host");
  const mine = query.hosts ? refState.workspaces.filter(r => query.hosts.includes(r.hostId)) : refState.workspaces;
  return query.where ? mine.filter(query.where) : mine;
};
export let useWorkspaces = listWorkspaces;
export const clientStateHost = { set(present) { useWorkspaces = present ? listWorkspaces : undefined; } };
export const useWorkspace = ref => refState.titles[ref.id] != null ? { title: refState.titles[ref.id], name: refState.titles[ref.id] } : null;
export const useAgents = () => [];
/**
 * Paseo's plugin subscriptions and terminal list (tests/run-on-the-card.test.ts): absent by default, as before Paseo
 * 0.16 and 0.21. Set them before the client module that reads them loads.
 */
export let useSubscription = undefined;
export let useTerminals = undefined;
export const terminalHost = { set(hooks) { ({ useSubscription, useTerminals } = hooks); } };
