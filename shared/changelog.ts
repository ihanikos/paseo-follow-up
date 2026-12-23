import { z } from "zod";
import { compareVersions, parseVersion } from "./version";
import { lazySchema } from "./lazy-schema";

/**
 * Release notes: CHANGELOG.md parsing and the What's-new selection. Pure, so parsing, "since last seen" and the
 * first-install rule are testable without a client.
 *
 * Format: `## <version> (<yyyy-mm-dd>)` headings, newest first, each followed by `- ` bullets. Anything before the
 * first version heading is a preamble and is ignored. A bullet may wrap onto indented continuation lines. A `<details>`
 * line ends the notes: older history (the 1.1-1.4 betas) is archived below one, for people reading CHANGELOG.md, and
 * never shows in What's new. An image line (`![alt](url)`, alone on its line) becomes an image block, and a `---` line
 * a rule: what follows it (the credits) reads as a quiet footnote.
 *
 * A release candidate (2.0.0-rc.0, 2.6.0-rc.0) carries its version's own section (`## 2.6.0`): betas ship no notes, and
 * the rc is where a release's notes first reach people (Q205=A, 2026-11-30: any rc, not only a major's).
 * `notesVersion` maps a version to the section it carries.
 */

/** The notes section a version carries: X.Y.Z-rc.N carries X.Y.Z's; every other version its own. */
export function notesVersion(version: string): string {
  const p = parseVersion(version);
  return p && p.pre[0] === "rc" ? `${p.major}.${p.minor}.${p.patch}` : version;
}
/** A release candidate: X.Y.Z-rc.N. */
export const isRc = (version: string): boolean => notesVersion(version) !== version;

/**
 * A note's content in order. `items` keeps the bullets alone (what betas and older notes are); `blocks` adds a curated
 * section's `###` headings, paragraphs, images and rules, so an announcement (2.0.0) reads as written. Inline markdown
 * is reduced to its text (no backticks or italics). Bold stays bold and a link stays a link: a paragraph or bullet with
 * `**bold**` or an http(s) `[label](url)` in it carries `runs` beside its plain `text`, so What's new shows the bold
 * leads the curated notes are written with (2026-11-26: 2.4.0's bullets showed as plain text, and a bullets-only note
 * showed the asterisks) and opens the links they carry (2026-12-08: 2.7.0's "More in the full changelog" reached the
 * screen as dead text, its link stripped to the label).
 *
 * An image's `text` is its alt text and `url` where it loads from: the app may run on a phone away from the daemon's
 * host, so images load by URL, pinned to a commit (tests/changelog.test.ts). A `#<width>x<height>` fragment on the URL
 * is the image's size in CSS pixels (the PNG is shot at 2x or 3x of it): the sheet reserves that shape before the
 * image loads, so nothing jumps, and never draws it wider than that width, so a screenshot is never larger than the UI
 * it shows.
 */
export type NoteBlock =
  | { kind: "heading" | "text" | "bullet" | "rule"; text: string; runs?: InlineRun[] }
  | { kind: "image"; text: string; url: string; aspect: number | null; width: number | null };
const IMAGE = /^\s*!\[([^\]]*)\]\(\s*(\S+?)\s*\)\s*$/;
/** An image line's block, or null. Only http(s) URLs: a relative path means nothing to the app. */
export function imageBlock(line: string): NoteBlock | null {
  const m = IMAGE.exec(line);
  if (!m || !/^https?:\/\//.test(m[2]!)) return null;
  const size = /#(\d+)x(\d+)$/.exec(m[2]!);
  const aspect = size && +size[2]! > 0 ? +size[1]! / +size[2]! : null;
  return { kind: "image", text: plainInline(m[1]!), url: m[2]!.replace(/#.*$/, ""), aspect, width: size && aspect ? +size[1]! : null };
}
/**
 * One entry of a version's full list (the `<details>` under its curated notes): its area (the `###` it sits under,
 * "More" without one) and its markdown. What's new and Settings' update card open the full list in place behind
 * "See all N changes" (`fullCount`); N is these entries counted, the same number the `<details>` summary says
 * ("All N changes since X", written and checked by scripts/release-notes.mjs).
 */
export type FullEntry = { area: string; text: string };
export type ReleaseNote = { version: string; date: string | null; items: string[]; blocks?: NoteBlock[]; full?: FullEntry[] };
/** How many changes a version's full list holds (0 without one). */
export const fullCount = (n: Pick<ReleaseNote, "full">): number => n.full?.length ?? 0;
/**
 * Whether a version offers "See all N changes": only when its full list says more than its notes already do (more
 * entries than its notes' bullets, and more than a fold is worth: invariant 425). A patch whose one fix is its note
 * has nothing to open.
 */
export const offersFullList = (n: Pick<ReleaseNote, "full" | "items">): boolean => fullCount(n) > Math.max(n.items.length, 2);
/** The words of the control that opens a version's full list in place: "See all 172 changes". */
export const seeAllLabel = (n: number): string => `See all ${n} ${n === 1 ? "change" : "changes"}`;
/** Links to their label, no backticks or italics markers (bold is left to the caller). */
const stripInline = (s: string): string =>
  s.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/`([^`]*)`/g, "$1").replace(/(^|\W)_([^_]+)_(?=\W|$)/g, "$1$2");
const BOLD = /\*\*([^*]+)\*\*/g;
/** A markdown link or inline image: `[label](url)`, `![alt](url)`. */
const LINK = /(!?)\[([^\]]*)\]\(\s*([^)\s]*)\s*\)/g;
/** Only http(s) addresses open; anything else (relative, javascript:, mailto:) reads as its label. */
const linkUrl = (url: string): string | null => { try { return ["http:", "https:"].includes(new URL(url).protocol) ? url : null; } catch { return null; } };
/** Inline markdown to plain text: `[label](url)` to label, no backticks, bold or italics markers. */
export const plainInline = (s: string): string => stripInline(s).replace(BOLD, "$1").trim();
/** A stretch of a line's text: bold or not, and a link (`url`, http(s) only) or not. */
export type InlineRun = { text: string; bold?: true; url?: string };
/** Inline markdown to runs: `**bold**` keeps its weight and an http(s) `[label](url)` its address; the rest reads as plainInline has it. */
export function inlineRuns(s: string): InlineRun[] {
  const runs: InlineRun[] = []; const src = s.trim();
  const push = (text: string, bold: boolean, url?: string | null) => { if (text) runs.push({ text, ...(bold ? { bold: true as const } : {}), ...(url ? { url } : {}) }); };
  /** One stretch of the same weight, split at its links. */
  const stretch = (md: string, bold: boolean) => {
    let last = 0;
    for (const m of md.matchAll(LINK)) {
      push(stripInline(md.slice(last, m.index)), bold);
      push(stripInline(m[2]!), bold, m[1] ? null : linkUrl(m[3]!));
      last = m.index! + m[0].length;
    }
    push(stripInline(md.slice(last)), bold);
  };
  let last = 0;
  for (const m of src.matchAll(BOLD)) { stretch(src.slice(last, m.index), false); stretch(m[1]!, true); last = m.index! + m[0].length; }
  stretch(src.slice(last), false);
  // Neighbours of the same look join, so "a `b` c" stays one run.
  return runs.reduce<InlineRun[]>((out, r) => { const p = out[out.length - 1]; if (p && !p.url && !r.url && !!p.bold === !!r.bold) p.text += r.text; else out.push({ ...r }); return out; }, []);
}
/** Whether a line's runs say more than its plain text: something bold, or a link. */
export const richRuns = (runs: readonly InlineRun[]): boolean => runs.some(r => r.bold || r.url);
/** Sets a paragraph's or bullet's text from its markdown: plain `text`, and `runs` only when something in it is bold or a link. */
function setInline(block: Exclude<NoteBlock, { kind: "image" }>, md: string): NoteBlock {
  block.text = plainInline(md);
  const runs = inlineRuns(md);
  if (richRuns(runs)) block.runs = runs; else delete block.runs;
  return block;
}
const HEADING = /^##\s+v?(\S+)(?:\s+\((\d{4}-\d{2}-\d{2})\))?\s*$/;

export function parseChangelog(text: string): ReleaseNote[] {
  const notes: ReleaseNote[] = [];
  let current: ReleaseNote | null = null;
  /** The block a continuation line joins: the last bullet, or a paragraph still open (no blank line since). */
  let open: NoteBlock | null = null;
  /** The open block's markdown so far, so a wrapped line keeps its bold. */
  let md = "";
  /**
   * Inside a <details> list (a section's full list, the 1.x archive): never part of the curated notes. Its `###` areas
   * and bullets become the section's `full` list; an archive (version headings inside it) has none.
   */
  let folded = false;
  /** The open <details> list's entries and area, and the section it belongs to; null once it turns out an archive. */
  let full: FullEntry[] | null = null; let area = "More"; let owner: ReleaseNote | null = null;
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    // A <details> list ends at its </details>, not the file: each stable section carries one (2.0.1, 2026-11-14).
    if (folded) {
      if (/<\/details>/i.test(line)) { folded = false; if (owner && full?.length) owner.full = full; continue; }
      if (!full) continue;
      if (/^#{1,2}\s/.test(line)) { full = null; continue; }
      const sub = /^#{3,6}\s+(.*)$/.exec(line);
      if (sub) { area = plainInline(sub[1]!); continue; }
      const b = /^[-*]\s+(.*)$/.exec(line);
      if (b) full.push({ area, text: b[1]!.trim() });
      else if (/^\s+\S/.test(line) && full.length) full[full.length - 1]!.text += ` ${line.trim()}`;
      continue;
    }
    if (/^\s*<details/i.test(line)) { folded = !/<\/details>/i.test(line); open = null; full = []; area = "More"; owner = current; continue; }
    const heading = HEADING.exec(line);
    if (heading) {
      current = parseVersion(heading[1]!) ? { version: heading[1]!, date: heading[2] ?? null, items: [], blocks: [] } : null;
      if (current) notes.push(current);
      open = null;
      continue;
    }
    if (/^#{1,2}\s/.test(line)) { current = null; open = null; continue; }
    if (!current) continue;
    const blocks = current.blocks!;
    if (!line.trim()) { if (open?.kind === "text") open = null; continue; }
    const sub = /^#{3,6}\s+(.*)$/.exec(line);
    if (sub) { blocks.push({ kind: "heading", text: plainInline(sub[1]!) }); open = null; continue; }
    if (IMAGE.test(line)) { const img = imageBlock(line); if (img) blocks.push(img); open = null; continue; }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { blocks.push({ kind: "rule", text: "" }); open = null; continue; }
    if (/^\s*<!--.*-->\s*$/.test(line) || /^\s*<\/?\w/.test(line)) { open = null; continue; }
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    if (bullet) {
      current.items.push(bullet[1]!.trim());
      blocks.push(open = setInline({ kind: "bullet", text: "" }, md = bullet[1]!));
    } else if (/^\s+\S/.test(line) && open?.kind === "bullet") {
      current.items[current.items.length - 1] += ` ${line.trim()}`;
      setInline(open, md = `${md.trim()} ${line.trim()}`);
    } else if (open?.kind === "text") setInline(open, md = `${md.trim()} ${line.trim()}`);
    else blocks.push(open = setInline({ kind: "text", text: "" }, md = line));
  }
  for (const n of notes) if (!n.blocks!.some(b => b.kind !== "bullet")) delete n.blocks; // bullets only: items says it all
  return notes.sort((a, b) => compareVersions(b.version, a.version));
}

/** Whether a note has anything to show: bullets, or a curated section's headings and paragraphs. */
export const hasContent = (n: ReleaseNote): boolean => n.items.length > 0 || !!n.blocks?.length;

/**
 * Every version after `lastSeen` up to and including `installed`, newest first. Versions newer than the installed
 * one (notes shipped ahead) are left out. Without a `lastSeen` there is nothing to catch up on.
 */
export function notesSince(notes: readonly ReleaseNote[], lastSeen: string | null, installed: string): ReleaseNote[] {
  if (!lastSeen) return [];
  const from = notesVersion(lastSeen), to = notesVersion(installed);
  return notes
    .filter(n => compareVersions(n.version, from) > 0 && compareVersions(n.version, to) <= 0)
    .sort((a, b) => compareVersions(b.version, a.version));
}

export type WhatsNewInput = {
  installed: string;
  /** The last version this device acknowledged, or null when it never stored one. */
  deviceSeen: string | null;
  /**
   * The daemon's own record: the version Follow-up ran before the current one, or null on a fresh install. It is
   * the baseline for a device that never stored a version (a new device, or the first version with release notes).
   */
  previous: string | null;
  /** Onboarding is showing or not finished: never cover it. */
  onboarding: boolean;
  /** Settings -> General's "Show What's new after updates" (`enable_whats_new`); absent means on. */
  enabled?: boolean;
  notes: readonly ReleaseNote[];
};
export type WhatsNew =
  | { show: true; notes: ReleaseNote[] }
  /**
   * `record` is the version to store as seen without showing anything (first install, downgrade, a beta, the setting
   * off, nothing new).
   */
  | { show: false; reason: "first-run" | "onboarding" | "seen" | "older" | "off" | "prerelease" | "no-notes"; record: string | null };

/**
 * Home's "Follow-up X is available" line (Tell me mode, server/updater.ts) announces every newer stable release.
 * Prereleases stay in Settings -> General, including major release candidates. A first install (no `from`), an
 * unchanged version and a downgrade are never announced. What's new has its own notes-based rule (`whatsNew`).
 */
export function announcesUpdate(from: string | null, to: string): boolean {
  if (!from || !parseVersion(from)) return false;
  const target = parseVersion(to);
  return target != null && target.pre.length === 0 && compareVersions(to, from) > 0;
}

/**
 * A beta (any prerelease but an rc, which carries its version's curated section). Betas ship no notes of their
 * own in the app, so What's new records them quietly; the next stable shows everything since the device last looked.
 */
export const quietRelease = (version: string): boolean => (parseVersion(version)?.pre.length ?? 0) > 0 && !isRc(version);

/**
 * Whether this device shows "What's new" now (invariant `whats-new-after-every-stable-update`): What's new opens after a stable update that brings new release notes, unless the switch is off; betas never do
 * (only stables carry notes). New means a CHANGELOG section newer than the version this device last saw; with none, no
 * sheet ("no-notes"). An rc carries its version's section and counts as its release. Quiet, recording the
 * installed version: a first install (no baseline at all; onboarding covers it) and the switch off (so turning it back
 * on never brings old notes). Quiet, leaving the mark alone (closed-notes-stay-closed): a version below it, which is a
 * downgrade or the device's other host, and a beta, whose number is above stables this device may still have notes
 * of. Onboarding wins over the sheet and leaves the mark alone too, so the sheet can come after onboarding ends.
 */
export function whatsNew({ installed, deviceSeen, previous, onboarding, enabled = true, notes }: WhatsNewInput): WhatsNew {
  if (onboarding) return { show: false, reason: "onboarding", record: null };
  const lastSeen = deviceSeen ?? previous;
  const record = quietRelease(installed) ? null : installed;
  if (!lastSeen) return { show: false, reason: "first-run", record };
  const c = compareVersions(installed, lastSeen);
  if (c === 0) return { show: false, reason: "seen", record: deviceSeen ? null : record };
  if (c < 0) return { show: false, reason: "older", record: null };
  if (!enabled) return { show: false, reason: "off", record };
  if (quietRelease(installed)) return { show: false, reason: "prerelease", record };
  const since = notesSince(notes, lastSeen, installed);
  return since.length ? { show: true, notes: since } : { show: false, reason: "no-notes", record };
}

/** The last Follow-up version before release notes shipped; existing installs that predate the record start here. */
export const LEGACY_BASELINE = "1.4.0-beta.22";
/** The mark up to 2.10.1: each host set it to the version it runs, up or down. Read only (client/notes-seen.ts). */
export const LAST_SEEN_KEY = "follow-up.whats-new.seen";
/** The newest version whose notes this device is done with. It only goes up (closed-notes-stay-closed). */
export const NOTES_SEEN_KEY = "follow-up.whats-new.seen-up-to";
/** The newest of a device's marks. `older` ones (LAST_SEEN_KEY) can hold a beta, which says nothing about a stable's notes. */
export function highestSeen({ marks, older = [] }: { marks: readonly (string | null)[]; older?: readonly (string | null)[] }): string | null {
  const known = [...marks, ...older.filter(v => v && !quietRelease(v))].filter((v): v is string => !!v && !!parseVersion(v));
  return known.reduce<string | null>((a, b) => a && compareVersions(a, b) >= 0 ? a : b, null);
}
/**
 * The device's "seen" version for What's new: the device document on 0.16 once it loads (the phone included), else
 * localStorage on web and desktop, else the host's record. undefined while the device document is still loading: no
 * decision from a stale answer.
 */
export function deviceSeenFrom({ status, local, stored, hostSeen }: { status: "none" | "loading" | "ready" | "failed"; local: boolean; stored: () => string | null; hostSeen: string | null }): string | null | undefined {
  if (status === "loading") return undefined;
  return status === "ready" || local ? stored() : hostSeen;
}

/** Only npm installs can update themselves; everything else is the developer's own checkout. */
export const INSTALL_KINDS = ["npm", "git", "directory", "registry", "unknown"] as const;
export type InstallKind = typeof INSTALL_KINDS[number];

export const releaseNoteSchema = lazySchema(() => z.object({ version: z.string(), date: z.string().nullable(), items: z.array(z.string()),
  blocks: z.array(z.union([
    z.object({ kind: z.enum(["heading", "text", "bullet", "rule"]), text: z.string(),
      runs: z.array(z.object({ text: z.string(), bold: z.literal(true).optional(), url: z.string().optional() })).optional() }),
    z.object({ kind: z.literal("image"), text: z.string(), url: z.string(), aspect: z.number().nullable(), width: z.number().nullable() }),
  ])).optional(),
  /** The version's full list, by area (`FullEntry`): what "See all N changes" opens. */
  full: z.array(z.object({ area: z.string(), text: z.string() })).optional() }));
/** `follow.release-notes`: this host's version record and every shipped note. Read once per app session; never polled. */
/** The display name when the manifest can't be read; the manifest's `name` (paseo-plugin.json) is the source. */
export const PLUGIN_NAME = "Follow-up";
export const releaseNotesViewSchema = lazySchema(() => z.object({
  version: z.string(),
  /** The plugin's display name from its manifest, for the notes' titles ("Follow-up release notes"). */
  name: z.string().default(PLUGIN_NAME),
  installKind: z.enum(INSTALL_KINDS),
  /** The version Follow-up ran before this one on this host, null on a fresh install (What's new baseline). */
  previous: z.string().nullable(),
  /** When this host first ran this version after another one (ms), else null. Home's "Updated to X 2h ago". */
  updatedAt: z.number().nullable(),
  /** The last version anyone on this host closed What's new for: the "seen" record for apps without local storage. */
  hostSeen: z.string().nullable(),
  /** Settings -> General's "Show What's new after updates" (updates.json); off records each update as seen quietly. */
  enable_whats_new: z.boolean().default(true),
  /** Every shipped release note, newest first. */
  notes: z.array(releaseNoteSchema),
  /** The GitHub release pages (`releasesUrl` of package.json's repository), where the full changelogs live; null if none. */
  releases: z.string().nullable().default(null),
}));
export type ReleaseNotesView = z.infer<typeof releaseNotesViewSchema>;

/**
 * Home's "Updated to X 2h ago · What's new" line shows for three days after an update to a version with notes of its
 * own. Betas ship none, so after one the line stays "Follow-up X · Release notes" rather than opening an empty sheet.
 */
export const RECENT_UPDATE_MS = 3 * 86_400_000;
export function recentUpdate(view: Pick<ReleaseNotesView, "version" | "previous" | "updatedAt" | "notes">, now: number): boolean {
  if (!view.previous || view.updatedAt == null || now - view.updatedAt < 0 || now - view.updatedAt >= RECENT_UPDATE_MS) return false;
  return view.notes.some(n => n.version === notesVersion(view.version) && hasContent(n));
}

/**
 * A version in the notes feed: its curated notes, whether it is the one this host runs, and `tag`, the version whose
 * GitHub release page holds its full changelog (an rc's own tag while the rc is what runs or is on offer: X.Y.Z's page
 * doesn't exist yet then).
 */
export type FeedNote = ReleaseNote & { installed: boolean; tag: string };
/**
 * What's new and the release notes are one scroll, like Paseo's own (invariant 120, `notes-read-like-one-feed`): every
 * stable version's curated notes, newest first, each with its number and date, the running version marked Installed.
 * `notes` are the installed package's (none newer than it is shown from there); `pending` are an update's notes, from
 * the updater, for versions out but not installed, shown above it, and `offered` the version on offer. Betas never
 * appear: they ship no curated notes, and what they carried reaches people in the next stable's section. An rc counts
 * as its version (`notesVersion`).
 */
export function notesFeed(notes: readonly ReleaseNote[], installed: string, pending: readonly ReleaseNote[] = [], offered: string | null = null): FeedNote[] {
  const running = notesVersion(installed);
  const stable = (n: ReleaseNote) => parseVersion(n.version)?.pre.length === 0 && hasContent(n);
  const byVersion = new Map<string, ReleaseNote>();
  for (const n of notes) if (stable(n) && compareVersions(n.version, running) <= 0) byVersion.set(n.version, n);
  for (const n of pending) if (stable(n) && compareVersions(n.version, running) > 0 && !byVersion.has(n.version)) byVersion.set(n.version, n);
  const tagOf = (v: string) => v === running ? installed : offered && v === notesVersion(offered) ? offered : v;
  return [...byVersion.values()].sort((a, b) => compareVersions(b.version, a.version)).map(n => ({ ...n, installed: n.version === running, tag: tagOf(n.version) }));
}

/**
 * One version's GitHub release page, where its full changelog lives: `<releases>/tag/v<version>` (the publish
 * workflow tags every release `v<version>`). Every version in the feed links its own, added here, never written by
 * hand in CHANGELOG.md (invariant 313, `every-version-links-its-full-changelog`). null when the release pages aren't known.
 */
export const versionReleaseUrl = (releases: string | null, version: string): string | null =>
  releases && parseVersion(version) ? `${releases}/tag/v${version}` : null;

/**
 * The GitHub release pages for a package.json `repository` (an object with `url`, or a string: a URL, `git@`, or the
 * `github:owner/repo` and `owner/repo` shorthands), where each version's full changelog lives. null when it isn't GitHub.
 */
export function releasesUrl(repository: unknown): string | null {
  const raw = typeof repository === "string" ? repository : typeof (repository as { url?: unknown } | null)?.url === "string" ? (repository as { url: string }).url : null;
  if (!raw) return null;
  const m = /^(?:git\+)?(?:https?:\/\/|git:\/\/|ssh:\/\/git@)github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(raw)
    ?? /^git@github\.com:([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(raw)
    ?? /^(?:github:)?([\w-][\w.-]*)\/([\w.-]+?)(?:\.git)?$/.exec(raw);
  return m ? `https://github.com/${m[1]}/${m[2]}/releases` : null;
}

/** "just now", "12m ago", "2h ago", "3 days ago". */
export function agoText(ms: number): string {
  const m = Math.floor(ms / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h ago` : `${Math.floor(h / 24)} days ago`;
}
