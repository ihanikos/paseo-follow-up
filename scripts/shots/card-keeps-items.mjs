// --only card-keeps-items (a-card-stays-until-its-last-item-is-settled): a main agent's chat whose Needs you card holds its
// own ask (naming a PR by URL) and two other items. Shots: all open; the ask dismissed with its x's own call; then one
// more item dismissed. The chat at 1440 light and dark, and on a phone. `--cki-before` names them `before-*`; run it from
// a checkout of main with this file copied in: there the card collapses at the first dismissal. All data invented.
let kit;
const rpc = (name, input) => ({ rpc: name, input });
const TITLE = "acme-badge-service";
const PROMPT = "EX-640: move the badge service to the new storage bucket.";
const ASK = "Review https://github.com/example/badges/pull/123 before the demo";
const DISK = "The build disk is at 90%";
const CERT = "The staging certificate expires on Friday";

export default {
  names: ["card-keeps-items"],
  review: true,
  init: k => { kit = k; },
  states: () => [{ key: "cki", project: "app", title: TITLE, minute: 95, prompt: PROMPT,
    steps: [rpc("follow.enroll", { goal: "EX-640 Badge storage" }),
      { item: { type: "assistant_message", text: "The badge service reads from the new bucket. Three things need you." } },
      rpc("follow.needs-you", { kind: "action", ask: ASK, context: "The demo runs on this branch." })] }],
  run: ({ shoot, call, seeded }) => shots({ shoot, call, seeded }),
};

async function shots({ shoot: shootAny, call, seeded }) {
  const { DESKTOP, PHONE, failures, log, openHome, openChat, until } = kit;
  const tag = process.argv.includes("--cki-before") ? "before-" : "";
  const ws = seeded.workspaces.find(w => w.key === "cki");
  if (!ws) { failures.push("card-keeps-items: its workspace wasn't seeded; run it without a scene that narrows the seed"); return; }
  const shoot = (name, vp, theme, drive) => shootAny(name, vp, theme, drive, { noWide: true, init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } } });
  const items = [{ key: "disk", title: DISK }, { key: "cert", title: CERT }].map(i => ({ ...i, agentId: ws.agentId, detail: "", severity: "warning" }));
  log(`card-keeps-items: ${JSON.stringify(await call("follow.attention-set", { source: "acme-watch", ttlMs: 3_600_000, items }))}`);
  await until("both items on the workspace", async () => ((await call("follow.get", { workspaceId: ws.workspaceId })).workspace.alerts ?? []).length === 2);
  const states = [
    ["1-open", null],
    ["2-first-dismissed", () => call("follow.dismiss", { agentId: ws.agentId })],
    ["3-second-dismissed", () => call("follow.dismiss", { workspaceId: ws.workspaceId, key: "alert:acme-watch/disk" })],
  ];
  for (const [state, act] of states) {
    if (act) log(`card-keeps-items ${state}: ${JSON.stringify(await act())}`);
    for (const [size, vp, theme] of [["1440-light", { ...DESKTOP, height: 900 }, "light"], ["1440-dark", { ...DESKTOP, height: 900 }, "dark"], ["phone-light", PHONE, "light"]]) {
      const name = `${tag}card-keeps-items-${state}-${size}`;
      await shoot(name, vp, theme, async page => {
        if (size.startsWith("phone")) { await openChat(page, TITLE, PROMPT); await page.setViewportSize(vp); } else {
          await openHome(page); await page.setViewportSize(vp);
          await page.getByText(TITLE, { exact: true }).first().click({ timeout: 60_000 });
        }
        await page.getByText(/before the demo/).filter({ visible: true }).last().waitFor({ timeout: 60_000 });
        page.keepPointer = true; await page.mouse.move(Math.round(vp.width / 2), 6); await page.waitForTimeout(2500);
        if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) failures.push(`card-keeps-items: ${name} scrolls sideways`);
        const at = await page.evaluate(texts => texts.map(t => { const e = [...document.querySelectorAll("*")].filter(x => x.getClientRects().length && x.textContent.includes(t)).at(-1); const r = e?.getBoundingClientRect(); return r ? [t.slice(0, 20), Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] : [t.slice(0, 20), null]; }), ["Needs you", "before the demo", DISK, CERT]);
        log(`${name}: ${JSON.stringify(at)}`);
      });
    }
  }
}
