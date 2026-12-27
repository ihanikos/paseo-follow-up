// --only endpoint-key: Settings → Connections → Another source → MCP endpoint (docs/morning-brief.md#the-mcp-endpoint), its
// key box against a loopback endpoint (every server, tool and key invented): not set, a refused key, nothing answering,
// saved with reads going through it, a changed address asking for the key again, and the key file and header fold.
// 1440 light and dark, and the phone. Checks: no horizontal overflow; no key on the page or left in a box, except the
// masked one kept for another try. Writes endpoint-key.json, with the pixels of what each shot is about.
import { createServer } from "node:http";
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;
export default { names: ["endpoint-key"], review: true, init: async k => { kit = k; }, run: ctx => endpointKeyShots(ctx) };

const KEY = "acme-shots-key-0000-invented", WRONG = "acme-shots-wrong-1111-invented";
const TOOLS = [{ name: "acme-tracker__list_issues", description: "List issues in the tracker.", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: { assignee: { type: "string" }, state: { type: "string" } } } }];

async function endpoint() {
  const server = createServer((req, res) => {
    let raw = ""; req.on("data", c => { raw += c; });
    req.on("end", () => {
      if (req.headers["x-api-key"] !== KEY) { res.writeHead(401).end("unauthorized"); return; }
      const msg = JSON.parse(raw);
      if (msg.id === undefined) { res.writeHead(202).end(); return; }
      const result = msg.method === "tools/list" ? { tools: TOOLS } : msg.method === "tools/call" ? { content: [{ type: "text", text: "[]" }] } : { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "acme", version: "0" } };
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
    });
  });
  const close = () => new Promise(r => { server.closeAllConnections(); server.close(r); });
  // Open for the whole scene, so its port is never up for grabs.
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}/mcp`, close };
}

async function endpointKeyShots({ shoot, call, out }) {
  const { DESKTOP, PHONE, fail, openSettingsAt, openSettingsRow } = kit;
  const fake = await endpoint();
  const results = [];
  const visible = l => l.filter({ visible: true }).first();
  const label = name => page => visible(page.getByLabel(name, { exact: true }));
  const words = value => page => visible(page.getByText(value, { exact: false }));
  const overflow = page => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  const leaks = page => page.evaluate(keys => { const held = [document.body.innerText, ...[...document.querySelectorAll("input,textarea")].map(el => el.value)].join("\n"); return keys.some(k => held.includes(k)); }, [KEY, WRONG]);
  const pixels = async (page, marks) => {
    const scale = await page.evaluate(() => window.devicePixelRatio), boxes = [];
    for (const mark of marks) { const b = await mark(page).boundingBox(); if (b) boxes.push([b.x - 6, b.y - 6, b.width + 12, b.height + 12].map(v => Math.max(0, Math.round(v * scale))).join(",")); }
    return boxes;
  };
  const fold = async page => {
    const title = visible(page.getByText("MCP endpoint", { exact: true }));
    await title.waitFor({ timeout: 60_000 });
    if (!(await page.getByLabel("Endpoint URL", { exact: true }).count())) await title.click();
    await label("Endpoint URL")(page).waitFor({ timeout: 10_000 });
  };
  /** `marks`: what to look at. `act`: what a person does first. `holds`: a key stays in the masked box on purpose. */
  const state = async (name, marks, act, { holds = false } = {}) => {
    for (const [device, vp, themes] of [["1440", DESKTOP, ["light", "dark"]], ["phone", PHONE, ["dark"]]]) for (const theme of themes) {
      const shot = `endpoint-key-${name}-${device}-${theme}`;
      await shoot(shot, vp, theme, async page => {
        await openSettingsAt(page, "brief", vp);
        await fold(page);
        if (act) await act(page);
        await page.waitForTimeout(400);
        await label("Key")(page).evaluate(el => el.scrollIntoView({ block: "center" }));
        await page.waitForTimeout(300);
        results.push({ shot, ok: !(await overflow(page)) && (holds || !(await leaks(page))), boxes: await pixels(page, marks) });
      }, { noWide: true });
    }
  };
  const paste = (url, key, then) => async page => { await label("Endpoint URL")(page).fill(url); await label("Key")(page).fill(key); await words(then)(page).waitFor({ timeout: 20_000 }); };
  try {
    await call("follow.set-feature", { id: "compass", on: true });
    await state("empty", [label("Endpoint URL"), label("Key")]);
    await state("refused", [label("Key"), words("refused this key")], paste(fake.url, WRONG, "refused this key"));
    await state("unreachable", [label("Key"), words("Nothing answered")], paste("http://127.0.0.1:9/mcp", KEY, "Nothing answered"), { holds: true });
    const set = await call("follow.endpoint-key", { url: fake.url, key: KEY, header: "Authorization" });
    if (!set.answer.ok) fail(`endpoint-key: the key was refused (${set.answer.problem})`);
    await state("saved", [words("Reads go through the endpoint"), label("Key")], page => words("Reads go through the endpoint")(page).waitFor({ timeout: 30_000 }));
    await state("moved", [label("Endpoint URL"), words("Paste the key again")], async page => { await label("Endpoint URL")(page).fill("https://mcp.example.com/mcp"); await words("Paste the key again")(page).waitFor({ timeout: 10_000 }); });
    await state("other", [label("Key file"), label("Key header")], async page => {
      if (!(await page.getByLabel("Key file", { exact: true }).count())) await words("Use a key file or another header")(page).click();
      await label("Key file")(page).waitFor({ timeout: 10_000 });
    });
    await call("follow.set-brief-sources", { endpoint: null });
  } finally {
    await fake.close();
    await fs.writeFile(join(out, "endpoint-key.json"), JSON.stringify(results, null, 2));
  }
  const bad = results.filter(r => !r.ok);
  if (bad.length) fail(`endpoint-key: overflow or a key on the page in ${bad.map(r => r.shot).join(", ")}`);
}
