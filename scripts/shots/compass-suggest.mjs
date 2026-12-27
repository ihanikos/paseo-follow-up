// --only compass-suggest: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["compass-suggest"],
  review: true,
  traits: ["compass-claude", "linear-new-issues"],
  init: k => { kit = k; },
  run: ({ shoot, call, home, seeded }) => compassSuggestShots({ shoot, call, home, seeded }),
};

/**
 * Compass PR 4 (`--only compass-suggest`, docs/compass.md#suggestions-issues-nobodys-on): Nobody's on it in Needs you
 * (a raise and a Compass ask side by side), New's My issues with Compass's suggestions first, the brief's one Since
 * block, and Settings → Connections → What decides your order with the daytime read. The queue is briefSinceQueue's; compass.json is seeded
 * (readDay today, so no read replaces it). Fictional people and keys only.
 */
async function compassSuggestShots({ shoot, call, home, seeded }) {
  const { BASE, DESKTOP, PHONE, VIEW, briefSinceQueue, openHome, openSettingsAt, openSettingsRow } = kit;
  const data = join(home, "plugin-data", "follow-up");
  const now = BASE + VIEW;
  const iso = t => new Date(t).toISOString();
  const day = t => new Intl.DateTimeFormat("en-CA", { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(t);
  await fs.writeFile(join(home, "sources-fixture.json"), JSON.stringify({ compass: true }));
  await kit.sourcesOn(call, home);
  await call("follow.brief-sources", { check: true });
  const view = await call("follow.set-compass", { source: { label: "Dana · product", who: { kind: "person", person: { id: "UDANA00001", name: "Dana" } }, places: [{ kind: "conversation", sub: "dm", id: "UDANA00001", name: "Dana" }], roles: ["priorities"] } });
  const src = view.settings.sources[0].id;
  await new Promise(r => setTimeout(r, 1500)); // the new place's first read lands before the seed replaces its notes
  const billing = seeded.workspaces.find(w => w.key === "billing");
  const at = iso(now - 3600_000);
  const n = (id, over) => ({ id, source: src, place: "conversation:UDANA00001", role: "priorities", by: { id: "UDANA00001", name: "Dana" }, at, link: "https://chat.example/archives/D1/p1", quote: null, what: "", keys: [], kind: "issue",
    strength: "normal", until: null, untilWords: null, state: "live", endedAt: null, supersededBy: null, match: { score: 0, how: "none" }, restatedAt: at, ...over });
  const notes = [
    n("n-renewal", { what: "acme renewal call", keys: ["ACME-177"], quote: "ACME-177 has to be fixed before the acme renewal call on Friday", strength: "high", until: day(now + 2 * 86_400_000), untilWords: "Friday", match: { issue: "ACME-177", score: 1, how: "key" } }),
    n("n-rotate", { what: "before the audit", keys: ["OPS-12"], quote: "OPS-12 should happen before the audit", match: { issue: "OPS-12", score: 1, how: "key" } }),
    n("n-sso", { what: "SSO for acme", keys: ["ACME-40"], quote: "acme keeps asking about SSO, ACME-40", strength: "low", match: { issue: "ACME-40", score: 1, how: "key" } }),
    n("n-billing", { kind: "workspace", what: "retries for the client call", quote: "the retry work is really important for the client call", strength: "high", until: day(now + 86_400_000), untilWords: "tomorrow", match: { workspace: billing.workspaceId, score: 0.7, how: "title" } }),
    n("n-fern", { what: "Fern catalog", state: "retracted", endedAt: iso(now - 1800_000), quote: "Fern catalog can wait" }),
    n("n-deck", { kind: "event", what: "the board deck", quote: "can you look at the board deck numbers" }),
  ];
  const seed = async () => {
    await fs.writeFile(join(data, "linear-queue.json"), JSON.stringify(briefSinceQueue()));
    await fs.writeFile(join(data, "compass.json"), JSON.stringify({ version: 1, cursors: {}, notes, day: null, readDay: day(now), lastRead: { at, trigger: "morning", ok: true, notes: 4, error: null }, refused: [], removed: [], dayReadAt: iso(now) }));
    await page0();
  };
  // A seed is read on the next read of each store; poke the home feed's answer so the push carries it.
  const page0 = () => call("follow.priorities", {}).catch(() => undefined);
  const each = async (name, drive, devices = [["desktop", DESKTOP], ["phone", PHONE]]) => {
    for (const theme of ["light", "dark"]) for (const [device, viewport] of devices) {
      await seed();
      await shoot(`cs-${name}-${device}-${theme}`, viewport, theme, async page => {
        await page.setViewportSize(viewport);
        const clip = await drive(page, viewport.width < 768, viewport);
        await page.waitForTimeout(500);
        return clip;
      });
    }
  };
  // Needs you: the raise (ACME-142) and Dana's urgent ask (ACME-177), one row kind; hover reveals the x.
  await each("needs", async (page, phone) => {
    await openHome(page);
    const row = page.getByLabel(/^Needs you: ACME-177, nobody's on it/).filter({ visible: true }).first();
    await row.waitFor({ timeout: 30_000 });
    await page.getByLabel(/^Needs you: ACME-142, nobody's on it/).filter({ visible: true }).first().waitFor();
    if (!phone) await row.hover();
  });
  // cs-since (the brief pane's Since block, Compass's lines first) left with the pane in 2.8.0 (f4ada8132): those lines
  // are today's message's Since yesterday now, which brief-design draws.
  // New: My issues with OPS-12 moved up with its reason, ACME-177 and ACME-40 joining with the compass glyph.
  const dialog = page => page.locator('[role="dialog"][aria-label="Dispatch"]').filter({ visible: true }).first();
  await each("new", async (page, phone) => {
    await openHome(page);
    await page.getByRole("button", { name: /^Dispatch( \(.+\))?$/ }).filter({ visible: true }).last().click();
    await dialog(page).waitFor();
    await dialog(page).getByText("Dana: before the audit").filter({ visible: true }).first().waitFor({ timeout: 30_000 });
    // Desktop: select OPS-12 (an issue the fake Linear has) so the preview shows its actions and {why}.
    if (!phone) await dialog(page).getByRole("button", { name: /^OPS-12 Rotate/ }).first().click();
  });
  // Settings → Connections → What decides your order: the morning read, then During the day and Issues nobody's on.
  await each("when", async (page, phone, viewport) => {
    await openSettingsAt(page, "brief", viewport);
    const h = page.getByText("Read again while I work", { exact: true }).first();
    await h.waitFor({ timeout: 30_000 });
    await page.getByText("What decides your order", { exact: true }).first().evaluate(e => e.scrollIntoView({ block: "start" }));
    if (phone) return undefined;
    const back = await page.getByText(/Back to plugins/).first().boundingBox().catch(() => null);
    const x = back ? Math.max(0, Math.floor(back.x) - 32) : 400;
    return { x, y: 0, width: viewport.width - x, height: viewport.height };
  });
}
