#!/usr/bin/env node
// Release notes: `node scripts/release-notes.mjs <version> [--date yyyy-mm-dd] [--allow-empty]` moves changes/*.md
// under a new `## <version> (<date>)` heading at the top of CHANGELOG.md and deletes those fragments. Betas (any
// version with a prerelease part) get no section: the fragments stay in changes/ for the next stable release.
// A release candidate (2.0.0-rc.0, 2.6.0-rc.0) is not a beta: it writes or requires its version's section (`## 2.6.0`),
// the one the rc and the final 2.6.0 both carry (Q205=A, 2026-11-30: any rc shows its version's notes, not only a
// major's). When that section already exists (written by hand, or by an earlier rc), its text stays as written and new
// fragments join its "Full changelog" list.
// `node scripts/release-notes.mjs --check` validates CHANGELOG.md and pending fragments without writing.
//
// Two tiers. A beta's notes are its fragments, rendered as they are on its GitHub release (scripts/release-body.mjs in
// the publish workflow). A stable version or an rc is CURATED: a short, hand-written section grouped by what a
// user gets, which What's new shows. release:notes writes a DRAFT of it (the fragments, under DRAFT_MARKER) plus the
// generated "Full changelog" (every fragment, grouped by area, inside <details>), and check:notes fails while the
// version's section still carries the marker. Curating means rewriting the draft and deleting the marker line.
import { readFile, readdir, writeFile, unlink } from "node:fs/promises";
import { join, dirname } from "node:path";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CHANGELOG = join(ROOT, "CHANGELOG.md");
const CHANGES = join(ROOT, "changes");
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const HEADING = /^##\s+v?(\S+)(?:\s+\((\d{4}-\d{2}-\d{2})\))?\s*$/;

/** The line release:notes puts in a stable or rc section it drafted from fragments. check:notes refuses it. */
export const DRAFT_MARKER = "<!-- DRAFT: curate this section (group by what a user gets, lead with what matters), then delete this line -->";

/**
 * The full list's areas, in order, each with the words that put a note in it. A note goes to the first area that
 * matches; "Fixes" catches what reads as a fix ("no longer", "now shows"), and "More" the rest.
 */
export const AREAS = [
  ["Fixes", /\bno longer\b|\bnever (?:shows|says|clears|sends)|\bnow (?:shows|says|updates|agree)|\bwrongly\b|\bfixed\b|\bgarbles?\b/i],
  ["Home and Needs you", /\bhome\b|needs you|needs-you|\binbox\b|sign(?:s|ed)? off|\blater\b|snooz|search|\bsort\b|sidebar|\bpill\b|status strip|right-click|long-press|row menu|undo/i],
  ["Questions and answers", /question|answer|\bcard\b|option|something else|cmd\+enter|ctrl\+enter|\bbrief/i],
  ["Repairs and PRs", /repair|\bbatch|auto-send|\bchecks?\b|\bmerge|review|graphite|github|conflict|deploy|\bdone\b|\bPRs?\b/i],
  ["The Assistant and AI priority", /overseer|priority|rank/i],
  ["Summary and Linked items", /summary|summaries|linked|linear|slack|what's this about/i],
  ["Providers and helper agents", /provider|\bmodel|helper|settings → agents|recovery/i],
  ["Agents and tools", /\btools?\b|\bwait\b|background|main agent|trust bypass|permission|hook/i],
  ["Setup, Settings and updates", /setup|getting started|settings|update|what's new|version|release notes/i],
  ["Performance", /\bload\b|lighter|memory|polling|process|less\b/i],
  ["Phone", /phone/i],
];
/** Every note grouped by area (### headings), deduplicated; the markdown inside a "Full changelog" <details>. */
export function groupByArea(bullets) {
  const seen = new Set(); const groups = new Map([...AREAS.map(([name]) => [name, []]), ["More", []]]);
  for (const b of bullets) {
    const key = b.toLowerCase().replace(/\W+/g, " ").trim();
    if (!key || seen.has(key)) continue; seen.add(key);
    groups.get(areaOf(b)).push(b);
  }
  // Fixes match first (a fix to Home is a fix) but read last.
  const order = [...groups].filter(([name]) => name !== "Fixes").concat([["Fixes", groups.get("Fixes")]]);
  return order.filter(([, list]) => list.length).map(([name, list]) => `### ${name}\n\n${list.map(b => `- ${b}`).join("\n")}`).join("\n\n");
}
/** The area a note belongs to (see AREAS). */
export const areaOf = b => AREAS.find(([, re]) => re.test(b))?.[0] ?? "More";
/**
 * A section's lines with new notes added to its "Full changelog" <details>: each note goes after the last line of its
 * area's `###` group, or into a new group just before `</details>`. Existing lines, their order, the headings and the
 * summary are never touched. A section without the block gets one, holding only the new notes.
 */
export function appendToFull(sectionLines, since, bullets) {
  const out = [...sectionLines];
  const open = out.findIndex(l => SUMMARY.test(l));
  const close = open < 0 ? -1 : out.findIndex((l, i) => i > open && /^<\/details>/.test(l));
  if (open < 0 || close < 0) {
    while (out.length && !out[out.length - 1].trim()) out.pop();
    return [...out, "", ...fullBlock(since, bullets).split("\n"), ""];
  }
  const known = new Set(out.slice(open, close).map(l => /^[-*]\s+(.*)$/.exec(l)?.[1]?.toLowerCase().replace(/\W+/g, " ").trim()).filter(Boolean));
  for (const b of bullets) {
    const key = b.toLowerCase().replace(/\W+/g, " ").trim();
    if (known.has(key)) continue; known.add(key);
    const end = out.findIndex((l, i) => i > open && /^<\/details>/.test(l));
    const head = out.findIndex((l, i) => i > open && i < end && l === `### ${areaOf(b)}`);
    if (head >= 0) {
      let last = head; for (let i = head + 1; i < end && !/^###\s/.test(out[i]); i++) if (/^[-*]\s/.test(out[i])) last = i;
      out.splice(last + 1, 0, `- ${b}`);
    } else {
      let at = end; while (at > open + 1 && !out[at - 1].trim()) at--;
      out.splice(at, 0, "", `### ${areaOf(b)}`, "", `- ${b}`);
    }
  }
  // A counted summary keeps counting: N is what the list holds now.
  const m = SUMMARY.exec(out[open]);
  if (m?.[1] !== undefined) out[open] = fullSummary(m[2], countEntries(out.slice(open + 1, out.findIndex((l, i) => i > open && /^<\/details>/.test(l)))));
  return out;
}

/**
 * A full list's summary line: "All 109 changes since 2.7.5", N counted from the list by code, never typed
 * (`recount`, checked by check:notes). Lists from before 2.8.0 keep their "Full changelog since X".
 */
export const fullSummary = (since, n) => `<details><summary>All ${n} ${n === 1 ? "change" : "changes"} since ${since}</summary>`;
/** A full list's opening line, in either form; `[1]` the counted form's N (undefined for "Full changelog"), `[2]` since. */
export const SUMMARY = /^<details><summary>(?:Full changelog|All (\d+) changes?) since (.+?)<\/summary>\s*$/;
/** The entries of a full list: its bullets, the same lines What's new counts (shared/changelog.ts `fullCount`). */
const countEntries = lines => lines.filter(l => /^[-*]\s/.test(l)).length;
/**
 * Every counted summary ("All N changes since X") with N set to its list's bullets. Lines and order otherwise as they
 * were; a "Full changelog" summary is left as written. `fixed` names each version whose count changed.
 */
export function recount(changelog) {
  const lines = changelog.split("\n"); const fixed = [];
  let version = null;
  for (let i = 0; i < lines.length; i++) {
    const h = HEADING.exec(lines[i]); if (h) { version = h[1]; continue; }
    const m = SUMMARY.exec(lines[i]); if (!m || m[1] === undefined) continue;
    let end = i + 1; while (end < lines.length && !/^<\/details>/.test(lines[end])) end++;
    const n = countEntries(lines.slice(i + 1, end));
    if (+m[1] !== n) { lines[i] = fullSummary(m[2], n); fixed.push(`${version ?? "?"}: ${m[1]} -> ${n}`); }
  }
  return { changelog: lines.join("\n"), fixed };
}
/** The collapsible full list that follows a curated section, its summary counting what it holds. */
export function fullBlock(since, bullets) {
  const body = groupByArea(bullets);
  return `${fullSummary(since, countEntries(body.split("\n")))}\n\n${body}\n\n</details>`;
}

/** Style rules for user-facing notes; returns the problems with one bullet. */
export function lintBullet(text) {
  const problems = [];
  if (/—/.test(text)) problems.push("em dash");
  if (/\p{Extended_Pictographic}/u.test(text)) problems.push("emoji");
  if (/(^|\s)#\d+\b|\bPRs? ?#\d|\bpull request #/i.test(text)) problems.push("PR jargon");
  if (text.length > 240) problems.push("longer than 240 characters");
  if (!text.trim()) problems.push("empty");
  return problems;
}

/** Bullets from one fragment, with continuation lines joined. Throws on anything that isn't a bullet. */
export function fragmentBullets(name, text) {
  const out = [];
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (!line.trim()) continue;
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    if (bullet) out.push(bullet[1].trim());
    else if (/^\s+\S/.test(line) && out.length) out[out.length - 1] += ` ${line.trim()}`;
    else throw new Error(`${name}: only "- " bullets are allowed, found: ${line}`);
  }
  if (!out.length) throw new Error(`${name}: no bullets`);
  return out;
}

async function fragments() {
  const names = (await readdir(CHANGES).catch(() => [])).filter(n => n.endsWith(".md") && n !== "README.md").sort();
  return Promise.all(names.map(async name => ({ name, bullets: fragmentBullets(name, await readFile(join(CHANGES, name), "utf8")) })));
}

function versionsIn(changelog) {
  return changelog.split("\n").map(l => HEADING.exec(l)?.[1]).filter(Boolean);
}

/** The section a version carries: X.Y.Z-rc.N carries X.Y.Z's (see notesVersion in shared/changelog.ts). */
export function notesVersion(version) {
  const m = /^(\d+\.\d+\.\d+)-rc\.\d+$/.exec(version);
  return m ? m[1] : version;
}
/** A release candidate: X.Y.Z-rc.N. */
export const isRc = version => notesVersion(version) !== version;
/** Whether X.Y.Z had an rc tagged (its final release then adds to the section the rc wrote). */
function hadRc(target) {
  const r = spawnSync("git", ["tag", "--list", `v${target}-rc.*`], { cwd: ROOT, encoding: "utf8" });
  return r.status === 0 && r.stdout.trim() !== "";
}
/** Betas (any prerelease that isn't an rc) get no notes. */
export const isBeta = version => isPrerelease(version) && notesVersion(version) === version;

/**
 * Release notes are short (AGENTS.md, "Release notes"). A minor or patch section's curated part is one intro line and
 * at most CURATED_MAX_BULLETS bullets; a major's gets a few headed pillars instead. The full list stays in <details>.
 * 2026-11-14: 2.0.1 first shipped six headed groups and 24 bullets.
 */
export const CURATED_MAX_BULLETS = 6;
export const CURATED_MAX_CHARS = 1200;
/**
 * A minor may carry a few screenshots (image lines, `![alt](url#WxH)`), which don't count toward its characters; a
 * patch carries none. 2026-11-30, the developer on 2.6.0: "screenshots for major UI changes like the new sidebar maybe".
 */
export const CURATED_MAX_IMAGES = 3;
/**
 * A minor may instead be grouped by area: one short `###` heading per area, each with a few plain bullets, and more
 * pictures. Still a summary, never the full list (that stays in <details>). 2026-12-14, the developer on 2.8.0's six
 * bullets: "we merged so many PRs and the release notes are pretty small", "I think they should be bigger".
 */
export const MINOR_MAX_SECTIONS = 9;
export const MINOR_MAX_SECTION_BULLETS = 5;
export const MINOR_MAX_CHARS = 4500;
export const MINOR_MAX_IMAGES = 6;
/** What a curated part breaks: [] when it fits its version's shape (a patch's short list, a minor's short list or areas). */
export function curatedProblems(version, part) {
  const images = part.filter(l => IMAGE_LINE.test(l)).length, text = part.filter(l => !IMAGE_LINE.test(l));
  const bullets = text.filter(l => /^[-*]\s/.test(l)).length, chars = text.join(" ").length;
  const headings = text.filter(l => /^#{3,6}\s/.test(l)).length;
  const problems = [];
  if (isMinor(version) && headings) {
    // Areas: every bullet sits under a heading, a few per heading.
    const sections = []; let cur = null, loose = 0;
    for (const l of text) {
      if (/^#{3,6}\s/.test(l)) sections.push(cur = { name: l.replace(/^#+\s*/, ""), bullets: 0 });
      else if (/^[-*]\s/.test(l)) cur ? cur.bullets++ : loose++;
    }
    if (headings > MINOR_MAX_SECTIONS || chars > MINOR_MAX_CHARS || loose) problems.push(`a minor's notes by area are an intro line and at most ${MINOR_MAX_SECTIONS} headed areas (${MINOR_MAX_CHARS} characters, every bullet under a heading); this one has ${headings} headings, ${chars} characters, ${loose} bullets before the first heading`);
    for (const sec of sections) if (sec.bullets > MINOR_MAX_SECTION_BULLETS || !sec.bullets) problems.push(`area "${sec.name}" has ${sec.bullets} bullets; an area has 1 to ${MINOR_MAX_SECTION_BULLETS}`);
    if (images > MINOR_MAX_IMAGES) problems.push(`a minor's notes by area carry at most ${MINOR_MAX_IMAGES} screenshots; this one has ${images}`);
    return problems;
  }
  if (bullets > CURATED_MAX_BULLETS || chars > CURATED_MAX_CHARS || headings) problems.push(`a ${isMinor(version) ? "minor" : "patch"}'s notes are one intro line and at most ${CURATED_MAX_BULLETS} bullets (${CURATED_MAX_CHARS} characters, no headings${isMinor(version) ? ", or areas under ### headings" : ""}); this one has ${bullets} bullets, ${chars} characters, ${headings} headings`);
  const maxImages = isMinor(version) ? CURATED_MAX_IMAGES : 0;
  if (images > maxImages) problems.push(isMinor(version) ? `a minor's notes carry at most ${CURATED_MAX_IMAGES} screenshots; this one has ${images}` : `a patch's notes carry no screenshots; this one has ${images}`);
  return problems;
}
const IMAGE_LINE = /^\s*!\[[^\]]*\]\(\s*\S+?\s*\)\s*$/;
export const isMinor = version => /^\d+\.\d+\.0$/.test(version) && !isMajor(version);
export const isMajor = version => /^\d+\.0\.0$/.test(version);
/** The curated part of a version's section: its lines up to its <details> list or the next heading. */
export function curatedPart(changelog, version) {
  const lines = changelog.split("\n");
  const at = lines.findIndex(l => HEADING.exec(l)?.[1] === version);
  if (at < 0) return [];
  const out = [];
  for (let i = at + 1; i < lines.length && !HEADING.test(lines[i]) && !/^\s*<details/i.test(lines[i]); i++) out.push(lines[i]);
  return out.filter(l => l.trim() && !/^\s*<!--/.test(l));
}
/**
 * A curated line that points at a version's full changelog by hand ("More in the [full changelog](…/releases/tag/vX)").
 * What's new links every version's full changelog itself (invariant 313, `every-version-links-its-full-changelog`),
 * so a hand-written one would show twice, and on the GitHub release page it would link to itself. check:notes refuses it.
 */
export const handChangelogLink = line => /\]\([^)]*\/releases\/tag\/v?\d/i.test(line) || /\b(?:more|see|read)\b[^.]{0,20}\[?full changelog\]?\s*(?:\(|\.|$)/i.test(line);

/**
 * The next stable version, picked right before a release from what it carries (AGENTS.md, "Versioning"): a pending
 * `feat-*` note makes a minor, anything else a patch, counted from the newest stable section. A major is Tom's call.
 * Never inherited from the beta line: 2.0.1 kept its betas' number and shipped features as a patch (2026-11-14).
 * After an rc, the final release is the rc's version: X.Y.Z-rc.N already wrote `## X.Y.Z`, so while a `vX.Y.Z-rc.*`
 * tag exists and `vX.Y.Z` doesn't, X.Y.Z is next (Tom approved its notes in the rc; docs/releasing.md "Permission").
 * A section whose version has no tag hasn't shipped either (its notes were curated before the release), so that version
 * is next too. 2026-12-22: 2.10.1's notes were on main before its tag, and 2.10.2 was the answer. A feature note pending
 * beside an untagged patch still makes a minor: release:notes refuses the patch (`featuresInPatch`). An untagged minor
 * takes the feature in.
 * `tags` is `git tag --list` (null: count from the sections alone, and so does a clone with no stable's tag).
 */
export function nextVersion(changelog, names, tags = null) {
  // Sections only: a heading inside a <details> list (an archive) isn't a release of its own.
  let folded = false; const sections = [];
  for (const line of changelog.split("\n")) {
    if (folded) { if (/<\/details>/i.test(line)) folded = false; continue; }
    if (/^\s*<details/i.test(line)) { folded = !/<\/details>/i.test(line); continue; }
    const h = HEADING.exec(line); if (h) sections.push(h[1]);
  }
  const stables = sections.filter(v => SEMVER.test(v) && !isPrerelease(v)).sort((a, b) => {
    const x = a.split(".").map(Number), y = b.split(".").map(Number);
    return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
  });
  const last = stables[0];
  if (!last) throw new Error("CHANGELOG.md has no stable section to count from");
  const rcs = (tags ?? []).filter(t => t.startsWith(`v${last}-rc.`) && isRc(t.slice(1)));
  if (rcs.length && !(tags ?? []).includes(`v${last}`)) {
    const shipped = stables.find(v => v !== last) ?? last;
    const features = names.filter(n => n.startsWith("feat-"));
    return { last: shipped, version: last, reason: `the final release of ${last}: ${rcs.sort((a, b) => +a.split("-rc.")[1] - +b.split("-rc.")[1]).at(-1)} carried its notes${features.length ? `; ${features.length} feature note(s) pending since (${features.join(", ")}) join it` : ""}` };
  }
  const [major, minor, patch] = last.split(".").map(Number);
  const features = names.filter(n => n.startsWith("feat-"));
  const tagged = stables.find(v => (tags ?? []).includes(`v${v}`));
  if (tagged && tagged !== last) {
    const untagged = `CHANGELOG.md has ${last}'s notes but there is no v${last} tag (if it shipped, run git fetch --tags)`;
    if (patch > 0 && features.length) return { last: tagged, version: `${major}.${minor + 1}.0`, reason: `a minor, not ${last}: ${features.length} of ${names.length} pending note(s) are features (${features.join(", ")}); ${untagged}` };
    return { last: tagged, version: last, reason: `not released yet: ${untagged}` };
  }
  const version = features.length ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;
  const reason = features.length ? `a minor: ${features.length} of ${names.length} pending note(s) are features (${features.join(", ")})` : names.length ? `a patch: ${names.length} pending note(s), none a feature` : "a patch: no pending notes";
  return { last, version, reason };
}
/**
 * Features ship in a minor (AGENTS.md, "Versioning"): a patch (x.y.Z, Z > 0) may carry fixes and speed-ups only.
 * Fragments are named after their branch, so a pending `feat-*.md` means a feature. 2026-11-14: 2.0.1 shipped
 * Rename with AI, Report a bug and No review as a patch.
 */
export function featuresInPatch(version, names) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!m || m[3] === "0") return null;
  const features = names.filter(n => n.startsWith("feat-"));
  return features.length ? `${version} is a patch, but ${features.length} pending note(s) are features (${features.join(", ")}). Features ship in a minor: release ${m[1]}.${+m[2] + 1}.0.` : null;
}

async function check() {
  const problems = [];
  const changelog = await readFile(CHANGELOG, "utf8");
  const seen = new Set();
  let current = null;
  for (const line of changelog.split("\n")) {
    const h = HEADING.exec(line);
    if (h) {
      if (!SEMVER.test(h[1])) problems.push(`CHANGELOG.md: bad version heading "${line}"`);
      if (seen.has(h[1])) problems.push(`CHANGELOG.md: ${h[1]} appears twice`);
      seen.add(h[1]); current = h[1]; continue;
    }
    const b = /^[-*]\s+(.*)$/.exec(line);
    if (b && current) for (const p of lintBullet(b[1])) problems.push(`CHANGELOG.md ${current}: ${p}: ${b[1]}`);
  }
  for (const v of seen) for (const l of curatedPart(changelog, v)) if (handChangelogLink(l)) problems.push(`CHANGELOG.md ${v}: drop the hand-written full changelog line; What's new links every version's full changelog itself (invariant 313): ${l.trim()}`);
  for (const v of seen) {
    if (isPrerelease(v) || isMajor(v) || draftIn(changelog, v)) continue;
    for (const p of curatedProblems(v, curatedPart(changelog, v))) problems.push(`CHANGELOG.md ${v}: ${p}. See AGENTS.md, "Release notes".`);
  }
  // A counted summary says what its list holds (`recount`): N is never typed by hand.
  for (const f of recount(changelog).fixed) problems.push(`CHANGELOG.md ${f.split(":")[0]}: its full list's summary says ${f.split(": ")[1].split(" -> ")[0]} changes but the list holds ${f.split(" -> ")[1]}. Run node scripts/release-notes.mjs --fix-counts.`);
  let pending = [];
  try { pending = await fragments(); } catch (e) { problems.push(e.message); }
  for (const f of pending) for (const b of f.bullets) for (const p of lintBullet(b)) problems.push(`changes/${f.name}: ${p}: ${b}`);
  const pkg = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8"));
  if (!pkg.files.includes("CHANGELOG.md")) problems.push("package.json files must include CHANGELOG.md");
  // A stable bump without its notes would ship an empty "What's new". Run release:notes before bumping. Betas have
  // no notes of their own; their changes ship in the next stable release's section.
  const needs = notesVersion(pkg.version);
  if (!isBeta(pkg.version) && seen.has(needs) && draftIn(changelog, needs)) problems.push(`CHANGELOG.md ${needs} is still the draft release:notes wrote. Curate it (group by what a user gets, lead with what matters, cut internal fixes), then delete the DRAFT line.`);
  if (!isBeta(pkg.version) && !seen.has(needs)) problems.push(`CHANGELOG.md has no section for ${needs === pkg.version ? `package.json's ${needs}` : `${needs}, which package.json's ${pkg.version} carries`}. Run npm run release:notes ${pkg.version} before the bump.`);
  return problems;
}

/** Whether a version's section (up to the next heading) still has the draft marker. */
export function draftIn(changelog, version) {
  const lines = changelog.split("\n");
  const at = lines.findIndex(l => HEADING.exec(l)?.[1] === version);
  if (at < 0) return false;
  for (let i = at + 1; i < lines.length && !HEADING.test(lines[i]); i++) if (lines[i].includes("<!-- DRAFT:")) return true;
  return false;
}

export const isPrerelease = version => /^\d+\.\d+\.\d+-/.test(version);

export async function release(version, date, allowEmpty, { since = null, allowFeatures = false } = {}) {
  if (!SEMVER.test(version)) throw new Error(`Not a version: ${version}`);
  if (isBeta(version)) return { version, date, skipped: true, fragments: (await fragments()).map(f => f.name) };
  const target = notesVersion(version);
  let changelog = await readFile(CHANGELOG, "utf8");
  const pending = await fragments();
  const patchProblem = allowFeatures ? null : featuresInPatch(version, pending.map(f => f.name));
  if (patchProblem) throw new Error(`${patchProblem} (--allow-features only with Tom's OK for a patch.)`);
  const bullets = pending.flatMap(f => f.bullets);
  for (const b of bullets) { const p = lintBullet(b); if (p.length) throw new Error(`${p.join(", ")}: ${b}`); }
  const lines = changelog.split("\n");
  const at = lines.findIndex(l => HEADING.exec(l)?.[1] === target);
  const from = since ?? lines.map(l => HEADING.exec(l)?.[1]).find(v => v && v !== target && !isPrerelease(v)) ?? "the last release";
  if (at >= 0) {
    if (!isRc(version) && !/^\d+\.0\.0$/.test(target) && !hadRc(target)) throw new Error(`CHANGELOG.md already has ${version}`);
    // The section exists (curated by hand, or by an earlier rc). Nothing in it is ever regrouped or
    // relabeled: with no new fragments the file is left as it is, byte for byte, and new fragments are only added
    // (appendToFull), each under its own area, after the lines already there.
    if (!bullets.length) return { version, target, date, existing: true, bullets: 0, fragments: [] };
    let end = at + 1;
    while (end < lines.length && !HEADING.test(lines[end]) && !/^#{1,2}\s/.test(lines[end])) end++;
    lines.splice(at + 1, end - at - 1, ...appendToFull(lines.slice(at + 1, end), from, bullets));
    await writeFile(CHANGELOG, lines.join("\n"));
    await Promise.all(pending.map(f => unlink(join(CHANGES, f.name))));
    return { version, target, date, existing: true, bullets: bullets.length, fragments: pending.map(f => f.name) };
  }
  if (!bullets.length && !allowEmpty) throw new Error("No release note fragments in changes/. Add one, or pass --allow-empty for a release with no user-facing change.");
  // A draft to curate: the fragments as starting material, the marker check:notes refuses, and the full list.
  const body = bullets.length ? `${DRAFT_MARKER}\n\n${bullets.map(b => `- ${b}`).join("\n")}\n\n${fullBlock(from, bullets)}` : "- Small fixes and improvements.";
  const section = `## ${target} (${date})\n\n${body}\n\n`;
  const first = changelog.search(/^##\s/m);
  changelog = first < 0 ? `${changelog.trimEnd()}\n\n${section}` : changelog.slice(0, first) + section + changelog.slice(first);
  await writeFile(CHANGELOG, changelog);
  await Promise.all(pending.map(f => unlink(join(CHANGES, f.name))));
  return { version: target, date, bullets: bullets.length, draft: bullets.length > 0, fragments: pending.map(f => f.name) };
}

// Resolved on both sides: import.meta.url is the real path, argv[1] the path as typed (a symlinked folder differs).
const isMain = (() => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } })();
if (isMain) {
  const args = process.argv.slice(2);
  try {
    if (args.includes("--next-version")) {
      const tags = spawnSync("git", ["tag", "--list", "v*"], { cwd: ROOT, encoding: "utf8" });
      const { last, version, reason } = nextVersion(await readFile(CHANGELOG, "utf8"), (await fragments()).map(f => f.name), tags.status === 0 ? tags.stdout.split("\n").filter(Boolean) : null);
      console.log(`${version}  (${reason}; last stable ${last}. A major is Tom's call. A minor or major ships only after Tom approves its notes in an rc; a patch needs no ask. See docs/releasing.md "Permission".)`);
    } else if (args.includes("--fix-counts")) {
      const { changelog, fixed } = recount(await readFile(CHANGELOG, "utf8"));
      if (fixed.length) await writeFile(CHANGELOG, changelog);
      console.log(fixed.length ? `CHANGELOG.md: recounted ${fixed.join(", ")}` : "CHANGELOG.md: every count already matches its list");
    } else if (args.includes("--check")) {
      const problems = await check();
      if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
      console.log("release notes ok");
    } else {
      const version = args.find(a => !a.startsWith("--"));
      if (!version) throw new Error("Usage: npm run release:notes <version> [-- --date yyyy-mm-dd] [--allow-empty]");
      const di = args.indexOf("--date");
      const date = di >= 0 ? args[di + 1] : new Date().toISOString().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) throw new Error("--date must be yyyy-mm-dd");
      const si = args.indexOf("--since");
      const result = await release(version, date, args.includes("--allow-empty"), { since: si >= 0 ? args[si + 1] : null, allowFeatures: args.includes("--allow-features") });
      if (result.existing) console.log(`CHANGELOG.md: ${result.target} already has its section; ${result.bullets ? `added ${result.bullets} note(s) to its full changelog from` : "consumed"} ${result.fragments.length} fragment(s).`);
      else if (result.skipped) console.log(`${result.version} is a beta: no CHANGELOG.md section. Its GitHub release notes are rendered from the fragments since the last tag (scripts/release-body.mjs); ${result.fragments.length} fragment(s) stay in changes/ for the next stable release.`);
      else console.log(`CHANGELOG.md: ${result.version} (${result.date}), ${result.bullets} note(s) from ${result.fragments.length} fragment(s)${result.draft ? ". It's a DRAFT: curate it and delete the DRAFT line; check:notes refuses it until then." : ""}`);
    }
  } catch (e) { console.error(e.message); process.exit(1); }
}
