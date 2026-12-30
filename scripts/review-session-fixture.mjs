// Twelve invented pull requests that need kai-dev's review (`--only review-session`): four in a stack, one reviewed
// before. Every name, path, line and number is made up.
import { patchOf } from "./files-all-fixture.mjs";
/** A diff written by hand. Its headers count their lines as GitHub's do: a patch that doesn't add up is one cut short. */
const d = s => s.replace(/^\n/, "").replace(/\n$/, "").split(/\n(?=@@ )/).map(h => { const [head, ...lines] = h.split("\n"), n = not => lines.filter(l => l[0] !== not).length;
  return [head.replace(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)?/, (_, a, b) => `@@ -${a},${n("+")} +${b},${n("-")}`), ...lines].join("\n"); }).join("\n");
const add = lines => `@@ -0,0 +1,${lines.length} @@\n${lines.map(l => `+${l}`).join("\n")}`;
const F = {
  6110: [["src/webhooks/deliver.ts", "MODIFIED", d(`
@@ -18,17 +18,24 @@ export class Deliverer {
   constructor(private readonly db: Db, private readonly http: Http) {}
 
   async deliver(event: WebhookEvent) {
     const res = await this.http.post(event.url, event.body);
-    if (!res.ok) {
-      await this.db.insert("dead_letters", { event: event.id, status: res.status });
-      return false;
-    }
+    await this.log(event, res.status);
+    if (res.ok) return true;
+    // The endpoint may be back in a minute: try again later instead of giving up.
+    if (event.attempt < MAX_ATTEMPTS) await this.retry.later(event, delayFor(event.attempt));
+    else await this.db.insert("dead_letters", { event: event.id, status: res.status });
+    return false;
+  }
+
+  private log(event: WebhookEvent, status: number) {
+    return this.db.insert("webhook_attempts", { event: event.id, attempt: event.attempt, status });
-    return true;
   }
 }`)], ["src/webhooks/backoff.ts", "ADDED", add(["const MINUTE = 60_000;", "/** 1 min, 5 min, then every 30 min. */", "const STEPS = [MINUTE, 5 * MINUTE];", "", "export const MAX_ATTEMPTS = Number(process.env.WEBHOOK_RETRY_MAX ?? 12);", "", "export function delayFor(attempt: number) {", "  return STEPS[attempt] ?? 30 * MINUTE;", "}"])],
  ["src/webhooks/retry-queue.ts", "ADDED", add(["export class RetryQueue {", "  constructor(private readonly db: Db, private readonly now = Date.now) {}", "", "  later(event: WebhookEvent, ms: number) {", "    return this.db.insert(\"webhook_retries\", {", "      event: event.id, attempt: event.attempt + 1, due: this.now() + ms,", "    });", "  }", "", "  due(limit = 50) {", "    return this.db.query(\"webhook_retries\", { due: { lte: this.now() }, limit });", "  }", "}"])], ["test/webhooks/backoff.test.ts", "ADDED", add(["test(\"waits longer each time, up to 30 minutes\", () => {", "  assert.equal(delayFor(0), 60_000);", "  assert.equal(delayFor(1), 300_000);", "  assert.equal(delayFor(9), 1_800_000);", "});"])]],
  6115: [["web/usage/plan-limit.tsx", "ADDED", add(["export function PlanLimit({ used, limit }: { used: number; limit: number | null }) {", "  if (limit === null) return <Muted>No limit on this plan</Muted>;", "  const share = Math.min(1, used / limit);", "  return <Row>", "    <Meter value={share} tone={share > 0.9 ? \"warning\" : \"plain\"} />", "    <Text>{format(used)} of {format(limit)}</Text>", "  </Row>;", "}"])], ["web/usage/page.tsx", "MODIFIED", d(`
@@ -9,9 +9,10 @@ export function UsagePage({ account }: Props) {
   const usage = useUsage(account.id);
   return <Page title="Usage">
     <Section title="This month">
-      <Text>{format(usage.total)} events</Text>
+      <PlanLimit used={usage.total} limit={account.plan.limit} />
     </Section>
+    {usage.total > (account.plan.limit ?? Infinity) && <OverLimit plan={account.plan} />}
     <UsageChart days={usage.days} />
   </Page>;
 }`)]],
  318: [["web/settings/tabs.css", "MODIFIED", d(`
@@ -21,8 +21,14 @@
 .tab {
   padding: 8px 12px;
-  outline: none;
   border-radius: 6px;
 }
 
+.tab:focus-visible {
+  outline: 2px solid var(--focus);
+  outline-offset: 2px;
+}
+
 .tab[aria-selected="true"] {
   font-weight: 600;`)], ["web/settings/tabs.tsx", "MODIFIED", d(`
@@ -14,6 +14,7 @@ export function Tabs({ tabs, value, onChange }: Props) {
     {tabs.map(tab => <button key={tab.id} role="tab" className="tab"
       aria-selected={tab.id === value}
+      tabIndex={tab.id === value ? 0 : -1}
       onClick={() => onChange(tab.id)}>{tab.label}</button>)}
   </div>;
 }`)]],
  6141: [["db/migrations/0141_exports.sql", "ADDED", add(["CREATE TABLE exports (", "  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,", "  account_id bigint NOT NULL REFERENCES accounts (id),", "  asked_by bigint NOT NULL REFERENCES members (id),", "  state text NOT NULL DEFAULT 'waiting',", "  file_key text,", "  asked_at timestamptz NOT NULL DEFAULT now(),", "  done_at timestamptz", ");", "CREATE INDEX exports_waiting ON exports (asked_at) WHERE state = 'waiting';"])], ["src/exports/store.ts", "ADDED", add(["export class ExportStore {", "  constructor(private readonly db: Db) {}", "", "  ask(account: Id, member: Id) {", "    return this.db.insert(\"exports\", { account_id: account, asked_by: member });", "  }", "", "  /** The oldest one waiting, taken so no second worker writes it too. */", "  take() {", "    return this.db.one(\"UPDATE exports SET state = 'writing' WHERE id = (SELECT id FROM exports WHERE state = 'waiting' ORDER BY asked_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *\");", "  }", "}"])]],
  6142: [["src/exports/writer.ts", "ADDED", add(["const PAGE = 5_000;", "", "/** Writes one export a page at a time, so a large account never sits in memory whole. */", "export async function writeExport(job: ExportJob, rows: RowSource, file: FileSink) {", "  await file.write(header(job.columns));", "  let after: Id | null = null;", "  for (;;) {", "    const page = await rows.next({ after, limit: PAGE });", "    if (!page.length) break;", "    await file.write(page.map(r => toCsv(r, job.columns)).join(\"\"));", "    after = page[page.length - 1].id;", "  }", "  return file.close();", "}"])], ["src/exports/worker.ts", "MODIFIED", d(`
@@ -11,10 +11,15 @@ export class ExportWorker {
   async run() {
     const job = await this.store.take();
     if (!job) return;
-    const rows = await this.rows.all(job.account);
-    await this.files.put(job.id, toCsvAll(rows));
-    await this.store.done(job.id);
+    try {
+      const key = await writeExport(job, this.rows.of(job.account), this.files.open(job.id));
+      await this.store.done(job.id, key);
+    } catch (error) {
+      await this.store.failed(job.id, String(error));
+    }
   }
 }`)], ["src/exports/csv.ts", "MODIFIED", d(`
@@ -3,7 +3,8 @@
 export function cell(value: unknown): string {
   const text = value == null ? "" : String(value);
-  return text.includes(",") ? \`"\${text}"\` : text;
+  // A quote inside a cell is doubled, and a line break needs the quotes too.
+  return /[",\\n]/.test(text) ? \`"\${text.replaceAll('"', '""')}"\` : text;
 }
 
 export const toCsv = (row: Row, columns: Column[]) =>`)], ["test/exports/csv.test.ts", "ADDED", add(["test(\"doubles a quote inside a cell\", () => {", "  assert.equal(cell('5\" pipe'), '\"5\"\" pipe\"');", "});", "", "test(\"quotes a cell with a line break\", () => {", "  assert.equal(cell(\"a\\nb\"), '\"a\\nb\"');", "});"])]],
  6143: [["web/settings/exports.tsx", "ADDED", add(["export function ExportsPage() {", "  const exports = useExports();", "  return <Page title=\"Exports\" action={<Button onPress={exports.ask}>New export</Button>}>", "    <List items={exports.items} empty=\"No exports yet\">", "      {item => <ExportRow key={item.id} item={item} />}", "    </List>", "  </Page>;", "}"])]],
  6144: [["src/exports/mail.ts", "ADDED", add(["export async function tellReady(job: ExportJob, mail: Mailer) {", "  await mail.send(job.askedBy, {", "    subject: \"Your export is ready\",", "    link: await signedLink(job.fileKey, { days: 7 }),", "  });", "}"])], ["src/exports/worker.ts", "MODIFIED", d(`
@@ -16,6 +16,7 @@ export class ExportWorker {
       const key = await writeExport(job, this.rows.of(job.account), this.files.open(job.id));
       await this.store.done(job.id, key);
+      await tellReady({ ...job, fileKey: key }, this.mail);
     } catch (error) {
       await this.store.failed(job.id, String(error));
     }`)]],
  6131: [["src/auth/attempts.ts", "ADDED", add(["const LIMIT = 10;", "const WINDOW_MS = 15 * 60_000;", "const seen = new Map<string, number[]>();", "", "/** Whether this address may try to log in once more. */", "export function mayTry(address: string, now = Date.now()) {", "  const recent = (seen.get(address) ?? []).filter(at => now - at < WINDOW_MS);", "  recent.push(now);", "  seen.set(address, recent);", "  return recent.length <= LIMIT;", "}"])], ["src/auth/login.ts", "MODIFIED", d(`
@@ -7,8 +7,10 @@ import { verify } from "./password";
 export async function login(req: Request, res: Response) {
+  if (!mayTry(req.ip)) return res.status(429).json({ error: "Too many tries. Wait 15 minutes." });
   const member = await members.byEmail(req.body.email);
-  if (!member || !(await verify(req.body.password, member.hash))) return res.status(401).end();
+  const ok = member && (await verify(req.body.password, member.hash));
+  if (!ok) return res.status(401).json({ error: "Wrong email or password." });
   return startSession(res, member);
 }`)]],
  6126: [["src/billing/totals.ts", "MODIFIED", d(`
@@ -5,12 +5,17 @@ import type { Invoice, Money } from "./types";
-export function total(invoices: Invoice[]): Money {
-  let sum = 0;
-  for (const i of invoices) sum += i.amount;
-  return { amount: sum, currency: invoices[0].currency };
+/** One total per currency, the largest first. */
+export function totals(invoices: Invoice[]): Money[] {
+  const sums = new Map<string, bigint>();
+  for (const i of invoices) {
+    sums.set(i.currency, (sums.get(i.currency) ?? 0n) + i.cents);
+  }
+  return [...sums].map(([currency, cents]) => ({ currency, cents }))
+    .sort((a, b) => Number(b.cents - a.cents));
 }`)], ["test/billing/totals.test.ts", "ADDED", add(["test(\"keeps cents exact over many invoices\", () => {", "  const many = Array.from({ length: 1e3 }, () => ({ currency: \"EUR\", cents: 10n }));", "  assert.deepEqual(totals(many), [{ currency: \"EUR\", cents: 10_000n }]);", "});", "", "test(\"no invoices, no totals\", () => {", "  assert.deepEqual(totals([]), []);", "});"])],
    ["web/invoices/summary.tsx", "MODIFIED", patchOf("ts", "invoices", "summary", 1, false)], ["web/invoices/list.tsx", "MODIFIED", patchOf("ts", "invoices", "list", 2, false)], ["src/billing/types.ts", "MODIFIED", patchOf("ts", "billing", "types", 1, false)], ["docs/billing/totals.md", "MODIFIED", patchOf("md", "billing", "totals", 1, false)]],
  6133: Array.from({ length: 22 }, (_, i) => { const p = ["index", "reader", "writer", "tokens", "ranking", "merge", "shards", "report"][i % 8], a = ["search", "catalog", "inbox"][i % 3]; const ext = i % 7 === 6 ? "py" : "ts"; const added = i % 5 === 3; return [`src/${a}/rebuild/${p}-${i}.${ext}`, added ? "ADDED" : "MODIFIED", patchOf(ext, a, p, i + 2, added)]; }),
  6135: [["docs/setup/first-run.md", "MODIFIED", patchOf("md", "setup", "guide", 2, false)]],
  341: [["web/invoices/empty.tsx", "ADDED", add(["export const EmptyInvoices = () => <Empty icon=\"receipt\" title=\"No invoices yet\">", "  The first one shows up here a day after the first payment.", "</Empty>;"])], ["web/invoices/index.tsx", "MODIFIED", patchOf("ts", "invoices", "index", 1, false)]],
};
export const BODIES = {
  6110: "Webhook deliveries that fail now retry with backoff: 1 min, 5 min, then every 30 min for a day.\n\n## What changes\n\n- A failed delivery goes to the retry queue instead of the dead-letter table.\n- The delivery log shows each attempt and its status.\n- `WEBHOOK_RETRY_MAX` caps the attempts (default 12).\n\n## Testing\n\nRan the suite and replayed 40 failed deliveries from staging.",
  6115: "The usage page shows how much of the plan is used, not only the number of events.\n\n- Over 90 % the meter turns amber.\n- A plan without a limit says so.",
  318: "The settings tabs had no focus ring, so with the keyboard you couldn't see where you were.",
  6141: "The first of four for CSV exports: the table, and a store that hands each export to one worker.",
  6142: "Writes an export 5,000 rows at a time instead of reading the account into memory.\n\n- A failed export is marked failed and says why.\n- Quotes and line breaks inside a cell come out right.\n\nTried on an account with 1.2M rows: memory stays under 90 MB.",
  6143: "The page where you ask for an export and see the earlier ones.", 6144: "Emails the person who asked, with a link that works for 7 days.",
  6131: "Ten tries per address in 15 minutes, then an answer that says how long to wait.\n\nThe counts sit in memory, so a restart clears them.",
  6126: "An account with invoices in two currencies got one wrong total. Now there is one per currency.", 6133: "Reads every document once and builds the three indexes from that one pass. A rebuild on the test copy went from 41 to 12 minutes.",
  6135: "The first run asks for a region now, so the guide does too.", 341: "An empty list looked broken. It says when the first invoice comes.",
};
const count = (p, s) => p.split("\n").filter(l => l[0] === s).length;
export const FILES = Object.fromEntries(Object.entries(F).map(([n, fs]) => [n, fs.map(([path, change, patch]) => ({ path, change, patch, add: count(patch, "+"), del: count(patch, "-") }))]));
const size = n => ({ add: FILES[n].reduce((t, f) => t + f.add, 0), del: FILES[n].reduce((t, f) => t + f.del, 0), files: FILES[n].length });
/** PRs that got a push while a render ran: GitHub's answers carry their new head. */
export const PUSHED = new Set();
/** The PRs where the developer has a review open on GitHub, with one comment in it. */
export const STARTED = new Set();
export const started = n => ({ nodes: STARTED.has(n) ? [{ id: `PRR_open${n}`, body: "", viewerDidAuthor: true, commit: { oid: `7d1e${n}a` }, comments: { totalCount: 1, nodes: [{ id: `c_open${n}`, body: "Is this the right name?", path: "README.md", originalLine: 3, replyTo: null }] } }] : [] });
/** What that push did to #6131: "same" (only its base moved), "changed" (its code too), "unsaid" (GitHub's list doesn't say which commit it is of). */
export const PUSH = { did: "same" };
export const pushed = text => [...PUSHED].reduce((t, n) => t.replaceAll(`7d1e${n}a`, `8f2e${n}${({ same: "b", changed: "c", unsaid: "d" })[PUSH.did]}`), PUSH.did === "changed" ? text.replaceAll("const LIMIT = 10;", "const LIMIT = 5;") : PUSH.did === "unsaid" ? text.replaceAll("?ref=7d1e6131a", "") : text);
/** PRs a teammate approved while a render ran, with a check that runs again. */
export const MET = new Set();
export function queueEdit(open, { node, check, people: { kai } }) {
  const by = { dana: ["dana-l", "Dana Lee"], omar: ["omar-s", "Omar Saleh"], rin: ["rin-q", "Rin Quill"], ines: ["ines-m", "Ines Moreau"] };
  const n = (num, title, who, hours, more = {}) => node({ n: num, title, author: by[who], hours, pushed: hours + 0.3, asked: [kai], ...size(num), ...more,
    ...(MET.has(num) ? { decision: "APPROVED", merge: "BLOCKED", reviews: [[{ __typename: "User", login: by.rin[0], name: by.rin[1] }, "APPROVED", 0.1]], checks: [check("test", "RUNNING"), check("lint"), check("build")] } : {}) });
  const mine = [
    n(6110, "Retry failed webhook deliveries with backoff", "dana", 2), n(6115, "Show the plan limit on the usage page", "omar", 27), n(318, "Keyboard focus ring on the settings tabs", "rin", 5, { repo: "example/web", threads: [[true, "omar-s"], [true, "omar-s"]] }),
    n(6141, "Add a table for exports", "ines", 3.4, { head: "ines/csv-exports-1" }), n(6142, "Write exports a page at a time", "ines", 3.3, { base: "ines/csv-exports-1", head: "ines/csv-exports-2" }),
    n(6143, "Exports page in settings", "ines", 3.2, { base: "ines/csv-exports-2", head: "ines/csv-exports-3" }), n(6144, "Email a link when an export is ready", "ines", 3.1, { base: "ines/csv-exports-3", head: "ines/csv-exports-4", checks: [check("test", "FAILURE"), check("lint"), check("build")] }),
    n(6131, "Limit login tries per address", "omar", 7), n(6126, "One invoice total per currency", "dana", 9, { decision: "CHANGES_REQUESTED", reviews: [[kai, "CHANGES_REQUESTED", 50]], threads: [[false, "kai-dev"], [false, "rin-q"], [true, "rin-q"], [false, "rin-q"], [false, "omar-s"], [false, "rin-q"]] }),
    n(6133, "Rebuild the search index in one pass", "rin", 12), n(6135, "Region step in the setup guide", "ines", 20), n(341, "Say when the first invoice comes", "omar", 30, { repo: "example/web" }),
  ];
  const mineToo = new Set(mine.map(x => x.title));
  open.splice(0, open.length, ...mine, ...open.filter(x => !mineToo.has(x.title)));
}
