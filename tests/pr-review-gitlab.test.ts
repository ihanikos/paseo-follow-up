import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { checkedApi } from "./support/checked-graphql";
import { Gitlab, GITLAB_PUSHED_SINCE, glabApi, glabApproveArgs, glabBytes, glabRun } from "../server/gitlab";
import { GithubWriteError } from "../server/github";
import { GitlabReview, glabJsonArgs, glabUploadArgs, takesIds, versionOf } from "../server/gitlab-review";
import { PrReviews } from "../server/pr-review";
import { PrInbox, gitlabImages } from "../server/pr-inbox";
import { DEVELOPER, agentActor } from "../shared/actor";
import { gitlabUpload, gitlabUploadOfUrl } from "../shared/forge";
import { imageSize } from "../shared/images";
import { FORGE_ACTIONS, forgeActs, refuseWhy, type InboxPr, type Row } from "../shared/pr-inbox";
import { afterWrite, undoToast } from "../shared/pr-undo";
import { descriptionText, drawnWords, gitlabNote, quoteOf, reviewRefusal, startedOn } from "../shared/pr-review";
import { writePng } from "./support/png";

// Invented data only (gitlab.acme.dev/platform/app !31, a webhook retry merge request; the developer is kai.dev, the
// author dana.lee). Invariants 409 (Approve on GitLab), 410 (the review as draft notes) and 411 (description images).
const ROOT = join(import.meta.dirname, "..");
const FAKE = join(ROOT, "tests/fixtures/fake-glab.mjs");
const HOST = "gitlab.acme.dev";
const REPO = `${HOST}/platform/app`;
const KEY = `${REPO}#31`;
const MR = "projects/platform%2Fapp/merge_requests/31";
const SECRET = "0123456789abcdef0123456789abcdef";
const BODY = [
  "Retries a failed webhook delivery.",
  "",
  "- 1 min, 5 min, then every 30 min for a day",
  "",
  `![Delivery log](/uploads/${SECRET}/log.png)`,
].join("\n");
const NOW = Date.parse("2026-03-10T12:00:00Z");

/** A PNG header that says 640×360 (only the header is read: the size and the type). */
function png(width = 640, height = 360): Buffer {
  const b = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  b.writeUInt32BE(width, 16); b.writeUInt32BE(height, 20);
  return b;
}

/** The description's image as GitLab serves it: a real 640×360 PNG (the box is drawn into its pixels). */
const shot = () => writePng({ width: 640, height: 360, colorType: 2, sample: () => [250, 250, 250] });
/** A JPEG's first bytes (only the header is read: its type and size); a box on it goes in words, never drawn in. */
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x68, 0x02, 0x80, 0x03]);
type Lab = { version?: string; author?: string; canApprove?: boolean; approved?: boolean; drafts?: number; head?: string; failSecondNote?: boolean; approve409?: boolean; approveRefused?: boolean; image?: Buffer };
async function lab(dir: string, o: Lab = {}) {
  const image = join(dir, "log.png"); await writeFile(image, o.image ?? shot());
  const fixture: Record<string, unknown> = {
    [`${HOST} user`]: { username: "kai.dev" },
    [`${HOST} version`]: { version: o.version ?? "19.7.1-ee" },
    [`${HOST} ${MR}`]: { iid: 31, sha: o.head ?? "head31", state: "opened", description: BODY, web_url: `https://${REPO}/-/merge_requests/31`, author: { username: o.author ?? "dana.lee" } },
    [`${HOST} ${MR}/approvals`]: { user_can_approve: o.canApprove ?? true, user_has_approved: o.approved ?? false },
    [`${HOST} ${MR}/draft_notes`]: Array.from({ length: o.drafts ?? 0 }, (_, i) => ({ id: 900 + i, note: "started on GitLab" })),
    [`${HOST} POST ${MR}/draft_notes`]: { $next: "id" },
    [`${HOST} projects/platform%2Fapp/uploads/${SECRET}/log.png`]: { $file: image },
    [`${HOST} POST projects/platform%2Fapp/uploads`]: { markdown: "![Delivery-log-box](/uploads/fedcba9876543210fedcba9876543210/Delivery-log-box.png)", url: "/uploads/fedcba9876543210fedcba9876543210/Delivery-log-box.png" },
    ...(o.approve409 ? { [`${HOST} POST ${MR}/approve`]: { $status: 409, message: "409 Conflict" } } : {}),
    ...(o.approveRefused ? { [`${HOST} POST ${MR}/approve`]: { $status: 401, message: "401 Unauthorized" } } : {}),
  };
  const path = join(dir, "glab.json"); await writeFile(path, JSON.stringify(fixture));
  const log = join(dir, "glab.log");
  let notes = 0;
  const env = { ...process.env, FOLLOW_UP_GLAB_BIN: FAKE, FAKE_GLAB_FIXTURE: path, FAKE_GLAB_LOG: log };
  const run = glabRun(env);
  // The second draft note refused: GitLab's 4xx, a certain refusal.
  const failing: typeof run = async (args, host) => {
    if (o.failSecondNote && args.includes("--input") && args.at(-1)!.endsWith("/draft_notes") && ++notes === 2) {
      throw Object.assign(new Error("exit 1"), { stderr: "glab: 400 Bad Request (HTTP 400)\n" });
    }
    return run(args, host);
  };
  const gitlab = new Gitlab(glabApi(env), Date.now, undefined, failing, glabBytes(env));
  const reader = new GitlabReview(gitlab);
  const reviews = trackPersistence(dir, new PrReviews({ dir, now: () => NOW, graphql: checkedApi({ graphql: async () => { throw new Error("no GitHub here"); } }).graphql,
    kept: () => ({ body: BODY, pending: null }), gitlab: async () => reader }));
  const writes = async () => (await readFile(log, "utf8").catch(() => "")).split("\n").filter(l => /--method|^ {2}(input|form):/.test(l));
  return { reviews, gitlab, writes, log };
}
const q = (exact: string) => { const text = descriptionText(BODY); const at = text.indexOf(exact); return quoteOf(text, at, at + exact.length); };
const BOX = { x: 0.6, y: 0.1, w: 0.3, h: 0.2 };

test("gitlab-approve-is-pinned: Approve is POST …/approve with the head seen; a push since is GitLab's 409, nothing approved", async t => {
  assert.deepEqual(glabApproveArgs(REPO, 31, "head31"), ["api", "--method", "POST", "-f", "sha=head31", "--hostname", HOST, `${MR}/approve`]);
  assert.deepEqual(glabApproveArgs(REPO, 31, null), ["api", "--method", "POST", "--hostname", HOST, `${MR}/unapprove`], "Undo takes the developer's approval back");
  const dir = await tempDir(t, "follow-gl-approve-");
  const { gitlab, writes } = await lab(dir, { approve409: true });
  await assert.rejects(gitlab.approve({ repo: REPO, number: 31 }, "old-head"), (e: unknown) => e instanceof GithubWriteError && !e.uncertain && e.message === GITLAB_PUSHED_SINCE);
  await gitlab.unapprove({ repo: REPO, number: 31 });
  assert.deepEqual(await writes(), [`api --method POST -f sha=old-head --hostname ${HOST} ${MR}/approve`, `api --method POST --hostname ${HOST} ${MR}/unapprove`]);
});

test("Approve on a GitLab row: offered, and its toast offers Undo (unapprove); GitHub's approve has none, and GitHub never unapproves", () => {
  assert.ok(forgeActs(REPO, "approve") && forgeActs(REPO, "unapprove"));
  assert.ok(!FORGE_ACTIONS.github.includes("unapprove") && forgeActs("example/app", "approve"));
  const gl = undoToast("approve", [{ key: KEY, state: "submitted", result: "" }]);
  assert.deepEqual(gl, { message: "Approved !31", runs: [{ action: "unapprove", keys: [KEY] }] });
  assert.equal(undoToast("approve", [{ key: "example/app#2210", state: "submitted", result: "" }]), null, "GitHub can't take an approval back");
  const mixed = undoToast("approve", [{ key: "example/app#2210", state: "submitted", result: "" }, { key: KEY, state: "submitted", result: "" }]);
  assert.deepEqual(mixed?.runs, [{ action: "unapprove", keys: [KEY] }], "only the GitLab approval is taken back");
  const p = { repo: REPO, number: 31, state: "OPEN", draft: false, yourReview: null, reviewers: [] } as unknown as InboxPr;
  const row = { pr: p, mine: false, section: "review" } as unknown as Row;
  assert.equal(refuseWhy("unapprove", row), "not approved by you");
  // The page's own write shows the approval at once, so the Undo isn't refused while GitLab's list catches up.
  assert.equal(refuseWhy("unapprove", { ...row, pr: afterWrite(p, "approve") }), null);
  assert.equal(refuseWhy("unapprove", { ...row, mine: true }), "your own MR");
  assert.match(refuseWhy("unapprove", { ...row, pr: { ...p, repo: "example/app" } }) ?? "", /is on GitHub, where Follow-up can't take an approval back yet/);
});

test("gitlab-review-is-draft-notes: each comment its own draft note, then one publish with the summary, the state and only our ids", async t => {
  const dir = await tempDir(t, "follow-gl-review-");
  const { reviews, writes } = await lab(dir);
  await reviews.act({ key: KEY, op: "add", quote: q("1 min, 5 min, then every 30 min for a day"), body: "A day feels long. Stop after 6 hours?", head: "head31" }, DEVELOPER);
  await reviews.act({ key: KEY, op: "add", image: 1, box: BOX, body: "Show the next retry time here too.", head: "head31" }, DEVELOPER);
  const plan = await reviews.plan({ key: KEY, op: "submit", event: "comment", summary: "Close, two notes." }, DEVELOPER);
  assert.equal(plan.refused, null);
  assert.match(plan.body!, /^Note 1 \(its own discussion\):\n> 1 min, 5 min, then every 30 min for a day\n\nA day feels long/);
  assert.match(plan.body!, /Note 2 \(its own discussion\):\n!\[Delivery log \(red box: top right, about a third of the width\)\]\(uploaded on Submit\)\n\nShow the next retry time/);
  assert.match(plan.body!, /Publish 2 notes; with the summary:\nClose, two notes\.; reviewer state: reviewed$/);
  assert.deepEqual(await writes(), [], "a plan writes nothing");
  const out = await reviews.act({ key: KEY, op: "submit", event: "comment", summary: "Close, two notes." }, DEVELOPER);
  assert.deepEqual(out.sent, { event: "comment", comments: 2, url: `https://${REPO}/-/merge_requests/31` });
  const lines = await writes();
  assert.equal(lines[0], `api --method POST --input ${lines[0]!.split(" ")[4]} --hostname ${HOST} ${MR}/draft_notes`);
  assert.deepEqual(JSON.parse(lines[1]!.replace(/^ {2}input: /, "")), { note: "> 1 min, 5 min, then every 30 min for a day\n\nA day feels long. Stop after 6 hours?" });
  // The box: the PNG with the box drawn into its pixels, uploaded first (a PNG GitLab serves as an image), then its note.
  assert.match(lines[2]!, new RegExp(`^api --method POST --form file=@\\S+/Delivery-log-box\\.png --hostname ${HOST} projects/platform%2Fapp/uploads$`));
  assert.match(lines[3]!, /^ {2}form: Delivery-log-box\.png \d+ bytes .PNG/u);
  const note2 = JSON.parse(lines[5]!.replace(/^ {2}input: /, "")).note as string;
  assert.equal(note2, "![Delivery log (red box: top right, about a third of the width)](/uploads/fedcba9876543210fedcba9876543210/Delivery-log-box.png)\n\nShow the next retry time here too.\n<!-- follow-up:box v1 image=1 x=0.6 y=0.1 w=0.3 h=0.2 -->");
  assert.match(lines[6]!, new RegExp(`^api --method POST --input \\S+ --hostname ${HOST} ${MR}/draft_notes/bulk_publish$`));
  assert.deepEqual(JSON.parse(lines[7]!.replace(/^ {2}input: /, "")), { note: "Close, two notes.", reviewer_state: "reviewed", ids: [1, 2] }, "GitLab 19.7: only Follow-up's drafts");
  assert.equal(lines.length, 8, "Comment approves nothing");
  assert.deepEqual((await reviews.view(KEY)).comments, [], "sent: the comments leave the store");
});

test("gitlab-box-png-only: a box on a JPEG uploads nothing; the note embeds the original and says where in words, with the marker", async t => {
  const dir = await tempDir(t, "follow-gl-jpeg-");
  const { reviews, writes } = await lab(dir, { image: JPEG });
  await reviews.act({ key: KEY, op: "add", image: 1, box: BOX, body: "Show the next retry time here too.", head: "head31" }, DEVELOPER);
  await reviews.act({ key: KEY, op: "submit", event: "comment" }, DEVELOPER);
  const lines = await writes();
  assert.ok(!lines.some(l => l.includes("--form")), "no upload: only a PNG gets the box drawn in");
  assert.equal(JSON.parse(lines[1]!.replace(/^ {2}input: /, "")).note, `![Delivery log](/uploads/${SECRET}/log.png)\n\n**In the image above (top right, about a third of the width):** Show the next retry time here too.\n<!-- follow-up:box v1 image=1 x=0.6 y=0.1 w=0.3 h=0.2 -->`);
});

test("gitlab-box-png-only: a PNG past 4K (3840 × 2160) isn't drawn on: no upload, the original and the box in words", async t => {
  const dir = await tempDir(t, "follow-gl-big-");
  const { reviews, writes } = await lab(dir, { image: writePng({ width: 3841, height: 2160, colorType: 0, bitDepth: 1, sample: () => [1] }) });
  await reviews.act({ key: KEY, op: "add", image: 1, box: BOX, body: "Show the next retry time here too.", head: "head31" }, DEVELOPER);
  await reviews.act({ key: KEY, op: "submit", event: "comment" }, DEVELOPER);
  const lines = await writes();
  assert.ok(!lines.some(l => l.includes("--form")), "no upload: the daemon never holds a picture past 4K in memory");
  assert.equal(JSON.parse(lines[1]!.replace(/^ {2}input: /, "")).note, `![Delivery log](/uploads/${SECRET}/log.png)\n\n**In the image above (top right, about a third of the width):** Show the next retry time here too.\n<!-- follow-up:box v1 image=1 x=0.6 y=0.1 w=0.3 h=0.2 -->`);
});

test("before GitLab 19.7 every draft the developer has goes: the box says so first; Approve publishes, then approves pinned", async t => {
  const dir = await tempDir(t, "follow-gl-old-");
  const { reviews, writes } = await lab(dir, { version: "19.6.2-ee", drafts: 2 });
  await reviews.act({ key: KEY, op: "add", quote: q("Retries a failed webhook delivery."), body: "Nice.", head: "head31" }, DEVELOPER);
  assert.equal((await reviews.view(KEY)).onGithub, 2, "the review box's line: and 2 you started on GitLab");
  assert.equal(startedOn(REPO, 2), "and 2 comments you started on GitLab");
  const plan = await reviews.plan({ key: KEY, op: "submit", event: "approve" }, DEVELOPER);
  assert.match(plan.body!, /Publish 1 note and the 2 you started on GitLab; with no summary; then approve, pinned to the head you saw$/);
  const out = await reviews.act({ key: KEY, op: "submit", event: "approve" }, DEVELOPER);
  assert.equal(out.sent?.comments, 3);
  const lines = await writes();
  assert.deepEqual(JSON.parse(lines.at(-2)!.replace(/^ {2}input: /, "")), {}, "no ids: this GitLab publishes them all; Approve sets its own state");
  assert.equal(lines.at(-1), `api --method POST -f sha=head31 --hostname ${HOST} ${MR}/approve`);
});

test("refusals on GitLab: a push since; Approve is sent and GitLab's own refusal shown, never refused up front; request changes on your own never", async t => {
  const pushed = await lab(await tempDir(t, "follow-gl-push-"), { head: "newer" });
  await pushed.reviews.act({ key: KEY, op: "add", quote: q("Retries a failed webhook delivery."), body: "x", head: "head31" }, DEVELOPER);
  await assert.rejects(pushed.reviews.act({ key: KEY, op: "submit", event: "approve" }, DEVELOPER), /Commits were pushed since you looked/);
  assert.equal((await pushed.reviews.view(KEY)).comments.length, 1, "kept");
  // gitlab.com answers user_can_approve false for an author it then lets approve: that read never refuses up front.
  const own = await lab(await tempDir(t, "follow-gl-own-"), { author: "kai.dev", canApprove: false });
  await own.reviews.act({ key: KEY, op: "add", quote: q("Retries a failed webhook delivery."), body: "x", head: "head31" }, DEVELOPER);
  assert.equal((await own.reviews.plan({ key: KEY, op: "submit", event: "approve" }, DEVELOPER)).refused, null, "user_can_approve false: Approve is still sent");
  assert.equal((await own.reviews.plan({ key: KEY, op: "submit", event: "request_changes" }, DEVELOPER)).refused, "You can't request changes on your own merge request.");
  const out = await own.reviews.act({ key: KEY, op: "submit", event: "approve" }, DEVELOPER);
  assert.equal(out.sent?.event, "approve");
  assert.ok((await own.writes()).includes(`api --method POST -f sha=head31 --hostname ${HOST} ${MR}/approve`));
  // GitLab says no: its own words, not ours. Alone, Approve fails with them; after comments, a warning carries them.
  const refused = await lab(await tempDir(t, "follow-gl-refused-"), { author: "kai.dev", canApprove: false, approveRefused: true });
  await assert.rejects(refused.reviews.act({ key: KEY, op: "submit", event: "approve" }, DEVELOPER), (e: unknown) => (e as Error).message === "GitLab refused it: 401 Unauthorized (HTTP 401)");
  await refused.reviews.act({ key: KEY, op: "add", quote: q("Retries a failed webhook delivery."), body: "x", head: "head31" }, DEVELOPER);
  const warned = await refused.reviews.act({ key: KEY, op: "submit", event: "approve" }, DEVELOPER);
  assert.equal(warned.sent?.warning, "The review was sent, but GitLab didn't take the approval: GitLab refused it: 401 Unauthorized (HTTP 401)");
  // The review box, before any read: on GitLab your own MR isn't refused up front; GitHub's is.
  const facts = { event: "approve" as const, mine: true, open: true, pinned: "", head: "", comments: 1, onGithub: 0, summary: "" };
  assert.equal(reviewRefusal({ ...facts, key: KEY }), null);
  assert.equal(reviewRefusal({ ...facts, key: "example/app#2210" }), "You can't approve your own pull request.");
});

test("a refused draft note takes back the drafts already made and keeps every comment; a refused approval still reports what went", async t => {
  const dir = await tempDir(t, "follow-gl-fail-");
  const { reviews, writes } = await lab(dir, { failSecondNote: true });
  await reviews.act({ key: KEY, op: "add", quote: q("Retries a failed webhook delivery."), body: "one", head: "head31" }, DEVELOPER);
  await reviews.act({ key: KEY, op: "add", quote: q("1 min, 5 min, then every 30 min for a day"), body: "two", head: "head31" }, DEVELOPER);
  await assert.rejects(reviews.act({ key: KEY, op: "submit", event: "comment" }, DEVELOPER), /GitLab refused it: 400 Bad Request/);
  assert.ok((await writes()).includes(`api --method DELETE --hostname ${HOST} ${MR}/draft_notes/1`), "the first draft is taken back");
  assert.ok(!(await writes()).some(l => l.includes("bulk_publish")));
  assert.equal((await reviews.view(KEY)).comments.length, 2, "nothing dropped");

  const late = await lab(await tempDir(t, "follow-gl-409-"), { approve409: true });
  await late.reviews.act({ key: KEY, op: "add", quote: q("Retries a failed webhook delivery."), body: "one", head: "head31" }, DEVELOPER);
  const out = await late.reviews.act({ key: KEY, op: "submit", event: "approve" }, DEVELOPER);
  assert.equal(out.sent?.event, "comment", "what GitLab took");
  assert.equal(out.sent?.warning, `The review was sent, but GitLab didn't take the approval: ${GITLAB_PUSHED_SINCE}`);
  assert.deepEqual((await late.reviews.view(KEY)).comments, [], "published comments never wait to be sent twice");
});

test("pr_review on GitLab: an agent's comment quotes the description as GitLab has it; its plan shows each note", async t => {
  const dir = await tempDir(t, "follow-gl-agent-");
  const { reviews } = await lab(dir);
  const agent = agentActor("agent-7", "Reviewer");
  assert.equal((await reviews.plan({ key: KEY, op: "add", quote: { exact: "every 30 min for a day", prefix: "", suffix: "" }, body: "Long." }, agent)).where, 'under "every 30 min for a day"');
  await reviews.act({ key: KEY, op: "add", quote: { exact: "every 30 min for a day", prefix: "", suffix: "" }, body: "Long." }, agent);
  assert.equal((await reviews.view(KEY)).comments[0]?.by, "agent:agent-7");
});

test("image sizes from headers; a whole-image comment stays GitHub's section; the glab shapes", () => {
  assert.deepEqual(imageSize(png(640, 360)), { width: 640, height: 360 });
  const gif = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x20, 0x03, 0x58, 0x02]);
  assert.deepEqual(imageSize(gif), { width: 800, height: 600 });
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x03]);
  assert.deepEqual(imageSize(jpeg), { width: 640, height: 480 });
  assert.equal(imageSize(Buffer.from("not an image")), null);
  assert.equal(drawnWords("**In the box drawn above (top right):** Show it."), "Show it.", "read back, the drawn box needs no words for where it is");
  // A whole-image comment, or an image that isn't the project's upload, stays GitHub's section: the image again and words.
  assert.match(gitlabNote({ image: { index: 1, alt: "Delivery log", src: "https://cdn.example.com/a.png" }, body: "Fine." }, 1, null), /^<img src="https:\/\/cdn\.example\.com\/a\.png" width="360" alt="Delivery log">\n\n\*\*On the image above:\*\* Fine\./);
  assert.deepEqual(glabJsonArgs(REPO, "DELETE", `${MR}/draft_notes/4`), ["api", "--method", "DELETE", "--hostname", HOST, `${MR}/draft_notes/4`]);
  assert.deepEqual(glabUploadArgs(REPO, "/tmp/x.png"), ["api", "--method", "POST", "--form", "file=@/tmp/x.png", "--hostname", HOST, "projects/platform%2Fapp/uploads"]);
  assert.deepEqual(versionOf("19.7.0-ee"), [19, 7]);
  assert.ok(takesIds([19, 7]) && takesIds([20, 0]) && !takesIds([19, 6]) && !takesIds(null), "an unknown version publishes as an older one would: the box says so");
});

test("gitlab-description-images-load: a project's uploads load through glab, capped like GitHub's signed images; nothing else does", async t => {
  assert.deepEqual(gitlabUpload(REPO, `/uploads/${SECRET}/log.png`), { api: `projects/platform%2Fapp/uploads/${SECRET}/log.png`, url: `https://${REPO}/uploads/${SECRET}/log.png` });
  assert.equal(gitlabUpload(REPO, "https://cdn.example.com/a.png"), null);
  assert.equal(gitlabUpload(REPO, `https://elsewhere.example/platform/app/uploads/${SECRET}/a.png`), null, "another host is never read with this host's sign-in");
  assert.deepEqual(gitlabUploadOfUrl(`https://${HOST}/-/project/42/uploads/${SECRET}/a.png`, h => h === HOST), { api: `projects/42/uploads/${SECRET}/a.png`, url: `https://${HOST}/-/project/42/uploads/${SECRET}/a.png`, host: HOST });
  assert.deepEqual(gitlabImages(REPO, BODY), { [`/uploads/${SECRET}/log.png`]: `https://${REPO}/uploads/${SECRET}/log.png` });
  const dir = await tempDir(t, "follow-gl-image-");
  const asked: string[] = [];
  const inbox = trackPersistence(dir, new PrInbox({ dir, api: {} as never, repoApi: {} as never, on: async () => true,
    gitlab: { hosts: () => [HOST], list: async () => ({ login: "kai.dev", prs: [], bodies: {} }), image: async (host: string, api: string, max: number) => { asked.push(`${host} ${api} ${max}`); return png(); } } } as never));
  const out = await inbox.image(`https://${REPO}/uploads/${SECRET}/log.png`);
  assert.match(out.dataUrl, /^data:image\/png;base64,/);
  assert.deepEqual(asked, [`${HOST} projects/platform%2Fapp/uploads/${SECRET}/log.png 5242880`]);
  await assert.rejects(inbox.image(`https://other.example/platform/app/uploads/${SECRET}/log.png`), /Only images GitHub signed, a GitLab project's uploads or images a PR's words name load here/);
});
