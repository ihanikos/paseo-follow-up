// --only answer-lost-reply (invariant 1070, a-failed-send-reconciles-with-the-server).
import { openHomeRow } from "../ui-home.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;
const rpc = (name, input) => ({ rpc: name, input });
const msg = text => ({ item: { type: "assistant_message", text } });
/** One fictional workspace per answering shot: an answered question stays answered for the run. */
const SHOTS = [];
for (const width of [360, 390, 430]) for (const theme of ["dark", "light"]) {
  if (width !== 390 && theme === "light") continue;
  for (const kind of ["lost", "failed"]) SHOTS.push({ width, theme, kind, key: `lr-${kind}-${width}-${theme}`, title: `Locale fallback ${kind} ${width} ${theme}` });
}

export default {
  names: ["answer-lost-reply"],
  review: true,
  traits: ["needs-you-states"],
  init: k => { kit = k; },
  states: () => SHOTS.map((x, i) => ({ key: x.key, title: x.title, minute: 300 + i, prompt: "WEB-31: fall back to the base language when a regional translation is missing.", flag: false,
    steps: [rpc("follow.enroll", { goal: "WEB-31 Locale fallback" }),
      rpc("follow.ask-question", { title: "Missing keys", question: "When a key is missing in both the regional and the base language, what should show?", options: [{ letter: "A", label: "The English text" }, { letter: "B", label: "The key itself" }], recommend: "A" }),
      msg("The fallback chain is wired; Q1 is open.")] })),
  run: ({ shoot }) => lostReplyShots({ shoot }),
};

/**
 * A phone at 360, 390 and 430 px, light and dark:
 * - lost: Something else sent, the request reaches the daemon (which records it), then the socket closes before the reply.
 *   Back on the Home list, the phone must not say "Q1 not sent".
 * - failed: the request never reaches the daemon (a real failure). The toast keeps its words whole, buttons on their own line.
 * - row: a question whose answer failed to deliver (the server's copy, rewritten on the page's socket), drawn as Needs
 *   you's failed-send row with Retry and Open agent. Its title keeps its words.
 */
async function lostReplyShots({ shoot }) {
  const { pick } = kit;
  const OWN = "Show the key itself, and log it so we add the translation.";
  const answered = pick("ny-answered");
  const visible = l => l.filter({ visible: true }).first();
  const isAnswer = text => (typeof text === "string" ? text : Buffer.from(text).toString("latin1")).includes("follow.answer-question");
  /** The page's daemon socket. "lost": the answer reaches the daemon, then the socket closes before its reply. "fail": it never does. */
  const proxy = (mode, holdMs) => ws => {
    const server = ws.connectToServer();
    server.onMessage(m => ws.send(m));
    ws.onMessage(m => {
      if (!isAnswer(m)) { server.send(m); return; }
      // Held a moment first, so the scene is back on the list (as the developer was) when it fails.
      void new Promise(r => setTimeout(r, holdMs)).then(() => {
        if (mode === "lost") server.send(m);
        setTimeout(() => { void ws.close({ code: 1011, reason: "harness: connection lost" }); }, mode === "lost" ? 30 : 200);
      });
    });
  };
  /** The server's copy says the ny-answered workspace's Q1 answer failed to deliver (the agent's conversation is gone). */
  const failedDelivery = ws => {
    const server = ws.connectToServer();
    ws.onMessage(m => server.send(m));
    server.onMessage(m => {
      const s = typeof m === "string" ? m : Buffer.from(m).toString("utf8");
      if (!s.includes("Receipt sender")) { ws.send(m); return; }
      ws.send(s.replace(/"delivery":\{"state":"(sending|queued|retrying|sent|unconfirmed)"/g, '"delivery":{"state":"failed"').replace(/"reason":null/g, '"reason":"The agent\'s conversation is gone."'));
    });
  };
  const back = async page => {
    const b = page.getByRole("button", { name: "Close and go back to Home" }).filter({ visible: true });
    if (await b.count()) await b.first().click(); else await page.goBack();
    await page.waitForTimeout(400);
  };
  /** Home reopens the last workspace a shot opened (view choices are kept): back to the list first. */
  const toList = async page => {
    const b = page.getByRole("button", { name: "Close and go back to Home" }).filter({ visible: true });
    if (await b.count()) { await b.first().click(); await page.waitForTimeout(400); }
  };
  const open = async (page, size, title) => { await kit.openHome(page); await page.setViewportSize(size); await page.waitForTimeout(300); await toList(page); await openHomeRow(page, title); };
  const answer = async (page, size, title) => {
    await open(page, size, title);
    await visible(page.getByText("Missing keys")).waitFor();
    await visible(page.getByRole("radio", { name: /^Something else/ })).click();
    await visible(page.getByLabel("Your answer to Q1, required")).fill(OWN);
    await visible(page.getByRole("button", { name: "Send your Q1 answer to the agent" })).click();
  };
  const notSent = page => page.getByText("Q1 not sent", { exact: true }).filter({ visible: true });
  /** No text inside the toast runs past it, and the toast stays inside the window. */
  const toastFits = async page => {
    const bad = await page.evaluate(() => {
      const out = [];
      for (const t of document.querySelectorAll('[data-testid="follow-up-toast"]')) {
        const box = t.getBoundingClientRect();
        if (box.left < 0 || box.right > innerWidth + 0.5) out.push(`toast ${Math.round(box.left)}-${Math.round(box.right)} past ${innerWidth}`);
        for (const el of t.querySelectorAll("div[dir=auto], span")) if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) out.push(`clipped: ${el.textContent}`);
      }
      return out;
    });
    if (bad.length) throw new Error(`answer-lost-reply: ${bad.join("; ")}`);
  };
  /** Every toast text seen while it waits, so the log says what the phone said (a toast can come and go). */
  const watchToasts = async (page, ms, until = 60_000) => {
    const seen = new Set(); const start = Date.now();
    // At least `ms`; longer while nothing showed yet, as a hanging reply may take Paseo's own timeout to fail.
    while (Date.now() - start < ms || !seen.size && Date.now() - start < until) {
      for (const t of await page.locator('[data-testid="follow-up-toast"]').allInnerTexts().catch(() => [])) seen.add(t.replace(/\s+/g, " ").trim());
      await page.waitForTimeout(250);
    }
    return [...seen];
  };
  for (const x of SHOTS) {
    const size = { width: x.width, height: 844 };
    if (x.kind === "lost") await shoot(`lost-reply-home-${x.width}-${x.theme}`, size, x.theme, async page => {
      await answer(page, size, x.title); await back(page);
      // The reconnect, the server's copy read and the list push: well past the read retries' 4.5 s.
      const seen = await watchToasts(page, 9_000);
      await page.waitForTimeout(1_000);
      console.log(`[answer-lost-reply] ${x.key} toasts: ${JSON.stringify(seen)}`);
      if (process.env.LOST_REPLY_EXPECT === "fixed" && (await notSent(page).count() || seen.some(t => /not sent/.test(t)))) throw new Error("answer-lost-reply: Q1 not sent over an answer the daemon recorded");
    }, { ws: ws => proxy("lost", 2_500)(ws) });
    else await shoot(`failed-toast-home-${x.width}-${x.theme}`, size, x.theme, async page => {
      await answer(page, size, x.title); await back(page);
      await visible(notSent(page)).waitFor({ timeout: 90_000 });
      await page.waitForTimeout(400);
      if (process.env.LOST_REPLY_EXPECT === "fixed") await toastFits(page);
    }, { ws: ws => proxy("fail", 2_500)(ws) });
  }
  for (const width of [360, 390, 430]) for (const theme of ["dark", "light"]) {
    if (width !== 390 && theme === "light") continue;
    const size = { width, height: 844 };
    await shoot(`failed-row-home-${width}-${theme}`, size, theme, async page => {
      await open(page, size, answered.title);
      await visible(page.getByText("Your Q1 answer: Failed")).waitFor({ timeout: 30_000 });
      await visible(page.getByText("Your Q1 answer: Failed")).scrollIntoViewIfNeeded();
      await page.waitForTimeout(400);
    }, { ws: failedDelivery });
  }
}
