import { withLayouts } from "./layout-swap/index.mjs";
import { queryTokens, tokenize, tokenMatch } from "./workspace-search/index.mjs";
import { SETTINGS_INDEX_CATEGORIES } from "./settings-index.mjs";

/**
 * Settings search (invariant 268, `every-setting-is-findable`). Pure, over the index the build reads from the settings
 * screens themselves (shared/settings-index.mjs, scripts/settings-index.mjs), with the one word matcher every search
 * uses (`tokenMatch`, shared/workspace-search/). Settings' own field, Home's search ("Setting" rows) and the agent's
 * find_action all call `searchSettings`, so the three agree.
 *
 * Every query token must match a word of the setting: its label, its section, its category, a select's choices, its
 * hint, or a plain word people use for it (SYNONYMS). Ranking: a setting whose label carries every token comes
 * first, then one found through its section, choices or synonyms, then through its hint or category; ties go to the
 * stronger match, then to the order the screens draw them. Plain JS so the stdio bridge can inline it.
 */

/**
 * Words people use for a setting that its own text doesn't say. Keyed by index id; tests/settings-search.test.ts
 * fails when an id here no longer exists, so a renamed setting can't leave its words behind.
 */
export const SYNONYMS = {
  "new.what-it-offers-in-this-order": "dispatch actions create pr plan investigate reorder hide",
  "new.where-work-goes": "add rule linear team rules routing project",
  "new.new-branches-start-from": "base bases branch worktree",
  "general.keys.start-work-from-anywhere": "dispatch keyboard shortcut hotkey keybinding key",
  "general.keys.language": "language locale translation",
  "general.help.send-follow-up-reports-to": "developer local reports issues",
  "general.help.what-follow-up-reads-and-changes": "data access privacy uninstall undo",
  "general.updates.past-updates": "update history",
  "general.updates": "follow-up auto-update upgrade version install",
  "general.updates.when-a-new-version-is-out": "auto-update automatic upgrade install",
  "general.updates.versions": "channel beta prerelease stable",
  "general.updates.release-notes-and-past-updates": "changelog what's new",
  "general.help.report-an-issue": "bug feedback support problem idea",
  "general.setup.continue-setup": "onboarding wizard start again",
  "agents.what-follow-up-does-by-itself.follow-every-workspace": "track tracking all",
  "agents.what-follow-up-does-by-itself.send-fixes-to-agents": "auto-send automatic repairs autosend",
  "agents.what-follow-up-does-by-itself.pause-fixes-in-a-workspace-that-has-been-quiet-for": "auto-send repairs idle inactive active window rest stale autosend",
  "agents.what-follow-up-does-by-itself.fixes-sent-at-once": "repairs concurrency parallel limit max autosend",
  "reviewers.how-they-ship.ways-to-ship": "workflow workflows graphite github ship stack merge",
  "reviewers.ways-to-ship.ship-with": "workflow graphite github stack ship prs",
  "reviewers.ways-to-ship.merge-method": "workflow",
  "reviewers.ways-to-ship.review": "workflow",
  "reviewers.ways-to-ship.review-comments": "workflow review threads fix",
  "reviewers.how-they-ship": "shipping prs merge repositories queue",
  "reviewers.how-they-ship.everyone-else-s": "other repositories team",
  "reviewers.pull-requests.repositories": "issue triage",
  "reviewers.pull-requests.which-issues": "issue triage queue unassigned",
  "reviewers.pull-requests.only-these-labels": "issue triage filter",
  "reviewers.pull-requests.suggest-a-likely-duplicate": "issue triage looks like",
  "reviewers.how-they-ship.label-goes-on": "queue holds",
  "reviewers.statistics.most-of-github-s-hourly-limit": "stats may use",
  "reviewers.statistics.start-a-stacked-pull-request-s-clock-when-its-turn-comes": "count stacks fairly",
  "reviewers.statistics.count-time-as": "clock working hours",
  "reviewers.statistics": "pr statistics stats metrics review time dashboard",
  "agents.what-follow-up-does-by-itself.approve-prompts-for-agents-with-full-access": "trust bypass approvals yolo permissions",
  "agents.follow-every-workspace.follow-new-ones": "projects repositories repos track",
  "reviewers.reviewers": "code review reviewers people team",
  "agents.what-follow-up-does-by-itself.while-a-question-waits-for-you": "questions ask wait block",
  "agents.what-follow-up-does-by-itself.let-long-commands-run-in-the-background": "wait for background jobs long commands",
  "agents.follow-up-s-own-agents": "helper agents model provider llm claude codex effort",
  "agents.follow-up-s-own-agents.summaries": "about description title one line model",
  "agents.follow-up-s-own-agents.assistant": "overseer ask chat model",
  "agents.follow-up-s-own-agents.ai-priority": "ranker ranking rank sort order model",
  "agents.follow-up-s-own-agents.recovery": "rebuild lost tracking model",
  "display.chats.what-needs-you-above-the-message-box": "composer pill badge chip",
  "display.chats.cards-in-the-chat": "timeline rows",
  "display.sidebar.its-buttons": "navigation nav menu sidebar item home row catch up inbox triage dispatch new start work pull requests rows",
  "display.opening.the-button-in-a-workspace-s-header-opens": "header button icon toolbar dot",
  "display.opening": "from sidebar and home",
  "display.home-and-the-sidebar-list.finished-workspaces-go-to-the-bottom": "flag prs and",
  "display.new-still-changing": "try things",
  "display.home-and-the-sidebar-list.a-row-for-each-agent-that-needs-you": "flag needs-you inbox notifications alerts",
  "general.keys.search-from-anywhere": "keyboard shortcut hotkey keybinding key",
  "display.new-still-changing.new-workspace-overview": "new workspace view layout reader index beta try",
  "brief.what-decides-your-order.read-my-sources": "schedule time sweep morning brief when",
  "brief.what-decides-your-order.rank-my-work-from-my-sources": "sources priorities compass",
  "brief.connected": "sources priorities linear slack calendar",
};

/** Words that say what to do with a setting rather than which one: optional in a query. */
const TOGGLE_WORDS = new Set(["turn", "off", "on", "enable", "enabled", "disable", "disabled", "toggle", "switch", "stop", "start", "hide", "show"]);
const ACTION_WORDS = new Set([...TOGGLE_WORDS, "the", "a", "an", "my", "to", "for", "of", "in", "how", "where", "change", "set", "setting", "settings", "is", "do", "i"]);

const FIELD = {
  label: { weight: 100, tier: 0, name: "Label" },
  also: { weight: 90, tier: 0, name: "Also" },
  synonyms: { weight: 60, tier: 1, name: "Also called" },
  options: { weight: 50, tier: 1, name: "Choice" },
  section: { weight: 45, tier: 1, name: "Section" },
  hint: { weight: 25, tier: 2, name: "Hint" },
  category: { weight: 20, tier: 2, name: "Category" },
};
const titleOf = new Map(SETTINGS_INDEX_CATEGORIES.map(c => [c.id, c.title]));
/** @param {string} id */
export const settingsCategoryTitle = id => titleOf.get(id) ?? id;

/** Each entry's searchable fields, tokenized once. */
function prepare(index) {
  return index.map((entry, order) => {
    const fields = [
      ["label", entry.label], ...(entry.also ?? []).map(a => ["also", a]), ["synonyms", SYNONYMS[entry.id] ?? ""],
      ...entry.options.map(o => ["options", o]), ["section", entry.section ?? ""], ["hint", entry.hint ?? ""], ["category", settingsCategoryTitle(entry.category)],
    ].filter(([, text]) => text).map(([field, text]) => ({ field, text, tokens: tokenize(text) }));
    return { entry, order, fields };
  });
}
const PREPARED = new WeakMap();
const prepared = index => { let p = PREPARED.get(index); if (!p) { p = prepare(index); PREPARED.set(index, p); } return p; };

const mergeRanges = ranges => {
  const out = [];
  for (const r of [...ranges].sort((a, b) => a[0] - b[0])) { const last = out.at(-1); if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else out.push([...r]); }
  return out;
};

/**
 * The settings matching every word of `query`, best first, then what the query typed on another keyboard layout finds
 * (`layoutQuery` on those; invariant 283): גשט finds "day". `physical`: the query rebuilt from the keys pressed (web).
 * An empty query matches nothing.
 * @param {string} query
 * @param {readonly import("./settings-search.d.mts").SettingEntry[]} index
 * @param {string | null} [physical]
 * @returns {import("./settings-search.d.mts").SettingHit[]}
 */
export function searchSettings(query, index, limit = 50, physical = null) {
  return withLayouts(query, q => searchSettingsTyped(q, index), { keyOf: h => h.entry.id, physical })
    .map(r => r.layoutQuery ? { ...r.hit, layoutQuery: r.layoutQuery } : r.hit).slice(0, limit);
}

/** @param {string} query @param {readonly import("./settings-search.d.mts").SettingEntry[]} index */
function searchSettingsTyped(query, index) {
  const all = queryTokens(query);
  if (!all.length) return [];
  // "turn off Compass", "enable the pill": the verb says what to do with a switch, not which setting it is. Such words
  // count when a setting has them, are never required, and lift switches; a query of only such words keeps them.
  const optional = all.filter(q => ACTION_WORDS.has(q));
  const qs = optional.length < all.length ? all.filter(q => !ACTION_WORDS.has(q)) : all;
  const toggling = optional.some(q => TOGGLE_WORDS.has(q));
  const phrase = query.trim().toLowerCase().replace(/\s+/g, " ");
  const hits = [];
  for (const { entry, order, fields } of prepared(index)) {
    let score = 0, tier = 0, strength = 2, ok = true;
    const ranges = new Map();
    for (const q of qs) {
      let best = 0, bestTier = 3, bestField = null;
      for (const f of fields) {
        for (const t of f.tokens) {
          const m = tokenMatch(q, t.t);
          if (!m) continue;
          if (t.end > t.start) { const list = ranges.get(f) ?? []; list.push([t.start, t.end]); ranges.set(f, list); }
          const w = m * FIELD[f.field].weight;
          if (FIELD[f.field].tier < bestTier || (FIELD[f.field].tier === bestTier && w > best)) { best = w; bestTier = FIELD[f.field].tier; bestField = { f, m }; }
        }
      }
      if (!bestField) { ok = false; break; }
      score += best; tier = Math.max(tier, bestTier);
      strength = Math.min(strength, bestField.m >= 0.85 ? 2 : bestField.m >= 0.45 ? 1 : 0);
    }
    if (!ok) continue;
    if (qs !== all) for (const q of optional) if (fields.some(f => f.tokens.some(t => tokenMatch(q, t.t) >= 0.85))) score += 10;
    if (toggling && entry.kind === "switch") score += 30;
    const label = fields[0];
    if (label.text.toLowerCase().includes(phrase)) score += 40;
    // The setting named exactly what was typed ("Compass": its switch) beats one whose label only contains it.
    if (label.text.toLowerCase() === qs.join(" ")) score += 20;
    // A section ranks just above its own settings for the same words: it's where they live.
    if (entry.kind === "section") score += 5;
    const labelRanges = mergeRanges(ranges.get(label) ?? []);
    // Where else it matched, when the label doesn't explain every word: the best other field, with its words marked.
    const explained = qs.every(q => label.tokens.some(t => tokenMatch(q, t.t)));
    let via = null;
    if (!explained) {
      const other = fields.filter(f => f !== label && ranges.get(f)?.length).sort((a, b) => FIELD[a.field].tier - FIELD[b.field].tier || ranges.get(b).length - ranges.get(a).length)[0];
      if (other) via = { field: other.field, label: FIELD[other.field].name, text: other.text, ranges: mergeRanges(ranges.get(other)) };
    }
    hits.push({ entry, score, rank: { tier, strength }, order, labelRanges, via });
  }
  hits.sort((a, b) => a.rank.tier - b.rank.tier || b.rank.strength - a.rank.strength || b.score - a.score || a.order - b.order);
  return hits;
}

/**
 * Hits grouped by category, in the order the categories' tabs show, each group keeping its hits' rank order.
 * @param {readonly import("./settings-search.d.mts").SettingHit[]} hits
 */
export function groupSettingHits(hits) {
  const groups = SETTINGS_INDEX_CATEGORIES.map(c => ({ category: c.id, title: c.title, hits: hits.filter(h => h.entry.category === c.id) })).filter(g => g.hits.length);
  // The group holding the best hit leads, so the top result is the first row.
  const lead = hits[0]?.entry.category;
  return lead ? [...groups.filter(g => g.category === lead), ...groups.filter(g => g.category !== lead)] : groups;
}

/**
 * For "No settings match": the category where most of the query's words show up on their own, or null. It points
 * somewhere useful when the words are right but don't all sit on one setting.
 * @param {string} query
 */
export function closestCategory(query, index) {
  const qs = queryTokens(query);
  if (!qs.length) return null;
  const count = new Map();
  // Only a word found on a label, section, choice or synonym counts: a hint-only near miss ("theme" ~ "them") points nowhere.
  for (const q of qs) for (const hit of searchSettings(q, index, Infinity)) if (hit.rank.tier < 2) count.set(hit.entry.category, (count.get(hit.entry.category) ?? 0) + 1 / (1 + hit.rank.tier));
  const best = [...count].sort((a, b) => b[1] - a[1])[0];
  return best ? { category: best[0], title: settingsCategoryTitle(best[0]) } : null;
}

/** "Agents → What Follow-up does by itself → Fixes sent at once": where a setting lives, in its screen's words. */
export const settingPath = entry => [settingsCategoryTitle(entry.category), entry.section, entry.label].filter(Boolean).join(" → ");

/**
 * The index with each hint's words (invariant 1130, `settings-help-text-ships-once`). The generated index names where a
 * hint lives (`hintRef`) instead of holding it, so the client ships each help text once, in the screen's own source;
 * the client reads it through its translator (client/settings-hints.ts), agents through the English copy
 * (shared/settings-agent.mjs).
 * @param {readonly import("./settings-search.d.mts").IndexEntry[]} index
 * @param {(ref: import("./settings-search.d.mts").HintRef, entry: import("./settings-search.d.mts").IndexEntry) => string | null} hintOf
 * @returns {import("./settings-search.d.mts").SettingEntry[]}
 */
export function withHints(index, hintOf) {
  return index.map(({ hintRef, ...entry }) => ({ ...entry, hint: hintRef ? hintOf(hintRef, { hintRef, ...entry }) || null : null }));
}
