// An invented pull request of 100 files and about 10,000 changed lines (`--only prs-files-all`): the size the All view
// must stay smooth at. Same files and code on every run.
const AREAS = ["audit", "billing", "catalog", "delivery", "exports", "inbox", "ledger", "plans", "search", "webhooks"];
const PARTS = [["queue", "ts"], ["writer", "ts"], ["reader", "ts"], ["schema", "sql"], ["retry", "ts"], ["report", "py"], ["limits", "yaml"], ["index", "ts"], ["guide", "md"], ["store", "ts"]];
const cap = s => s[0].toUpperCase() + s.slice(1);

const TS = (a, p, i) => [
  `/** Keeps the ${a} ${p} in step with what the ${a} service last confirmed. */`, `export class ${cap(a)}${cap(p)}${i} {`, `  private readonly pending = new Map<string, ${cap(a)}Entry>();`, "",
  `  constructor(private readonly db: Db, private readonly limit = ${200 + i * 50}) {}`, "", `  async add(entry: ${cap(a)}Entry): Promise<boolean> {`, "    if (this.pending.size >= this.limit) return false; // the caller retries on the next tick",
  "    this.pending.set(entry.id, entry);", `    await this.db.insert("${a}_${p}", { id: entry.id, at: entry.at, body: JSON.stringify(entry) });`, "    return true;", "  }", "",
  "  drain(size = 100) {", "    const batch = [...this.pending.values()].slice(0, size);", "    for (const e of batch) this.pending.delete(e.id);", "    return batch;", "  }", "}", ""];
const PY = (a, p, i) => [`def ${a}_${p}_${i}(rows, *, since=None):`, `    """Totals for the ${a} ${p}, newest day first."""`, "    totals = {}", "    for row in rows:", "        if since and row.day < since:", "            continue", "        totals[row.day] = totals.get(row.day, 0) + row.amount", "    return sorted(totals.items(), reverse=True)", "", ""];
const SQL = (a, p, i) => [`CREATE TABLE ${a}_${p}_${i} (`, "  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,", "  entry_id text NOT NULL UNIQUE,", "  at timestamptz NOT NULL DEFAULT now(),", "  body jsonb NOT NULL", ");", `CREATE INDEX ${a}_${p}_${i}_at ON ${a}_${p}_${i} (at DESC);`, ""];
const YAML = (a, p, i) => [`${a}_${i}:`, `  retries: ${i + 2}`, "  timeout: 30s", `  queue: "${a}-${p}"`, "  alerts:", "    - late", "    - dropped"];
const MD = (a, p, i) => [`## Step ${i + 1}: check the ${a} ${p}`, "", `Open the ${a} page and look for entries older than a minute. An entry waits when the service has not confirmed it yet, and the queue tries it again with a longer pause each time.`, "", "- `retries` is how many times it was tried", "- `late` means the last try is over five minutes old", ""];
const code = (ext, a, p, i) => ({ ts: TS, py: PY, sql: SQL, yaml: YAML, md: MD })[ext](a, p, i);

export function patchOf(ext, area, part, n, added) {
  const out = []; let old = 1, now = 1;
  const block = i => code(ext, area, part, i);
  if (added) { const lines = Array.from({ length: Math.ceil(110 / block(0).length) }, (_, i) => block(i)).flat(); return [`@@ -0,0 +1,${lines.length} @@`, ...lines.map(l => `+${l}`)].join("\n"); }
  const hunks = 3 + (n % 5);
  for (let h = 0; h < hunks; h++) {
    const lines = block(h), body = [], at = Math.min(3, lines.length - 2);
    const skip = 14 + ((n * 7 + h * 23) % 90); old += skip; now += skip;
    let o = 0, w = 0;
    const put = (sign, text) => { body.push(sign + text); if (sign !== "+") o++; if (sign !== "-") w++; };
    for (const l of lines.slice(0, at)) put(" ", l);
    const was = lines.slice(at, at + 3);
    for (const l of was) put("-", l);
    for (const l of was) put("+", l.replace("limit = ", "max = ").replace("entry", "item").replace("day < since", "day <= since").replace("NOT NULL", "NOT NULL CHECK (true)").replace("30s", "45s").replace("a minute", "two minutes"));
    if (h % 2 === 0) for (const l of block(h + 7)) put("+", l);
    for (const l of lines.slice(at + 3, at + 9)) put(" ", l);
    if (h % 3 === 1) for (const l of block(h + 3).slice(0, 9)) put("-", l);
    for (const l of lines.slice(at + 9, at + 12)) put(" ", l);
    out.push(`@@ -${old},${o} +${now},${w} @@ ${ext === "ts" ? `export class ${cap(area)}${cap(part)} {` : ""}`.trimEnd(), ...body);
    old += o; now += w;
  }
  return out.join("\n");
}

const FIRST = [
  "@@ -12,16 +12,23 @@ import { AuditQueue } from \"./queue\";", " export class AuditWriter {", "-  constructor(private readonly db: Db) {}", "+  private dropped = 0;", "+  constructor(private readonly db: Db, private readonly queue = new AuditQueue()) {}", " ",
  "   /** Called on every request. */", "   write(entry: AuditEntry) {", "-    return this.db.insert(\"audit_log\", entry);", "+    if (!this.queue.push(entry)) this.dropped++;", "   }", " ", "-  async flush(entries: AuditEntry[]) {", "-    for (const entry of entries) await this.db.insert(\"audit_log\", entry);", "+  /** Writes what is waiting in one insert, oldest first. */", "+  async flush(size = 500) {", "+    const entries = this.queue.take(size);", "+    if (!entries.length) return 0;", "+    await this.db.insertMany(\"audit_log\", entries);", "+    return entries.length;", "   }", " ", "   close() {",
  "@@ -61,8 +68,7 @@ export class AuditWriter {", "   /** What the health page shows. */", "   status() {", "-    const waiting = 0;", "-    return { waiting, healthy: true };", "+    return { waiting: this.queue.size, dropped: this.dropped, healthy: this.dropped === 0 };", "   }", " }", " ",
].join("\n");

/** The whole new file a patch belongs to: its own lines at their numbers, invented code of the same kind between and after them. */
function fileOf(ext, area, part, patch) {
  const at = new Map(); let now = 0;
  for (const l of patch.split("\n")) { const m = /^@@ -\S+ \+(\d+)/.exec(l); if (m) now = Number(m[1]); else if (l[0] !== "-") at.set(now++, l.slice(1)); }
  const filler = Array.from({ length: 9 }, (_, i) => code(ext, area, part, i + 20)).flat();
  return Array.from({ length: now + 40 }, (_, i) => at.get(i + 1) ?? filler[i % filler.length]).join("\n") + "\n";
}

export function filesAllFixture() {
  const files = [], patches = {}, texts = {};
  for (const area of AREAS) for (const [k, [part, ext]] of PARTS.entries()) {
    const n = files.length;
    const path = ext === "md" ? `website/${area}/${part}.md` : ext === "sql" ? `tools/tables/${area}/${part}.sql` : ext === "yaml" ? `tools/settings/${area}/${part}.yaml` : area === "audit" && part === "writer" ? "src/audit/audit-writer.ts" : `src/${area}/${part}.${ext}`;
    const added = (n + k) % 3 === 0 && n !== 1;
    const patch = path === "src/audit/audit-writer.ts" ? FIRST : patchOf(ext, area, part, n, added);
    const lines = patch.split("\n");
    files.push([path, added ? "ADDED" : "MODIFIED", lines.filter(l => l[0] === "+").length, lines.filter(l => l[0] === "-").length]);
    patches[path] = patch; texts[path] = fileOf(ext, area, part, patch);
  }
  delete texts["src/billing/reader.ts"]; // the scene's file that GitHub doesn't give
  return { files: files.sort((a, b) => a[0] < b[0] ? -1 : 1), patches, texts };
}
