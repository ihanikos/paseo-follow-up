import { z } from "zod";
import { answerMessage, answerSchema, QUESTION_MODE_RULES, QUESTION_MODES, type Question, type QuestionMode } from "./questions";
import { progressAnswerText } from "./progress-run.mjs";
import { lazySchema } from "./lazy-schema";

/**
 * An outside run (docs/outside-runs.md): another plugin keeps a list of steps for a workspace, with a current step, a
 * count, open asks, stuck items and outputs. A reader (server/outside-runs/) turns that plugin's own data into this
 * shape, read-only (an-outside-run-is-read-only); Progress is the first reader, and nothing outside its reader knows
 * Progress's files. The worker stores the reduced latest run on the workspace (`outsideRun`), never the other plugin's
 * log, and every surface reads it from there.
 */
const text = lazySchema(() => z.string().trim().min(1));
// List bounds of a run another plugin keeps: fixed by what Follow-up shows (fitOutsideRun trims to them).
const OUTSIDE_OPTIONS_MAX = 26; const OUTSIDE_STUCK_MAX = 50; export const OUTSIDE_ASKS_MAX = 26; const OUTSIDE_OUTPUTS_MAX = 20;
/** What the developer did in the owner's own UI (Progress's answers.json): queued, held there, or sent to the agent. */
export const ANSWERED_THERE = ["queued", "held", "sent"] as const;
export const outsideAskSchema = lazySchema(() => z.object({
  /** The owner's own id ("Q1"). On Follow-up's surfaces it reads "<plugin> Q1" (outsideAskId). */
  id: z.string().regex(/^Q\d{1,6}$/),
  title: text.max(120), question: text.max(4000),
  options: z.array(z.object({ letter: z.string().regex(/^[A-Z]$/), label: text.max(200), consequence: z.string().max(600).optional() })).max(OUTSIDE_OPTIONS_MAX).default([]),
  recommend: z.string().max(200).nullable().default(null), big: z.string().max(300).nullable().default(null), background: z.string().max(4000).nullable().default(null),
  mode: z.enum(QUESTION_MODES).default("work-around"),
  /** The agent that asked (Progress's `by`); null when asked outside Paseo, which then means the main agent. */
  askedBy: z.string().nullable(), askedAt: z.string(),
  /** Answered in the owner's own UI and not yet recorded: out of Needs you and every count, never answered twice. */
  answeredThere: z.object({ state: z.enum(ANSWERED_THERE) }).nullable().default(null),
}));
export const outsideRunSchema = lazySchema(() => z.object({
  plugin: z.enum(["Progress"]), title: text.max(200), now: z.string().max(200).nullable().default(null),
  done: z.number().int().min(0), total: z.number().int().min(0),
  stuck: z.array(z.object({ id: text.max(80), text: text.max(1000), ticket: z.string().max(200).nullable().default(null), since: z.string() })).max(OUTSIDE_STUCK_MAX).default([]),
  asks: z.array(outsideAskSchema).max(OUTSIDE_ASKS_MAX).default([]),
  outputs: z.array(z.object({ title: text.max(200), path: z.string().max(1000).optional(), url: z.string().max(2000).optional(), kind: z.string().max(40).optional() })).max(OUTSIDE_OUTPUTS_MAX).default([]),
  finished: z.object({ outcome: text.max(1000), at: z.string() }).nullable().default(null),
  /** The agent that wrote the run's last line (Progress's `by`). */
  agentId: z.string().nullable().default(null),
  /**
   * The owner plugin is installed and enabled on this host (Paseo's plugin list), so its own pill lists the run's asks
   * in each chat (ownerPillShows). Absent: not known yet, read as on.
   */
  ownerOn: z.boolean().optional(),
  startedAt: z.string(), updatedAt: z.string(),
}));
export type OutsideRun = z.infer<typeof outsideRunSchema>;
export type OutsideAsk = z.infer<typeof outsideAskSchema>;
/** The run's list bounds (the schema's): a reader trims to them, never fails on a big run. */
export const OUTSIDE_CAPS = { stuck: OUTSIDE_STUCK_MAX, asks: OUTSIDE_ASKS_MAX, outputs: OUTSIDE_OUTPUTS_MAX, options: OUTSIDE_OPTIONS_MAX } as const;
const fit = (v: unknown, max: number): string | null => {
  const t = typeof v === "string" ? v.trim() : "";
  return !t ? null : t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};
/**
 * A reader's run fitted to the schema (pr-scale-lists-batch-not-throw): every text clipped to its bound with "…", every
 * list trimmed to OUTSIDE_CAPS, and an ask whose id an answer can't name ("Q7") left out, since no answer could close it.
 * The owner's file is someone else's, so nothing in it can make the workspace's save fail.
 */
export function fitOutsideRun(r: OutsideRun): OutsideRun {
  return {
    ...r,
    title: fit(r.title, 200) ?? "Untitled run", now: fit(r.now, 200),
    done: Math.max(0, Math.trunc(r.done) || 0), total: Math.max(0, Math.trunc(r.total) || 0),
    stuck: r.stuck.slice(0, OUTSIDE_CAPS.stuck).map(x => ({ id: fit(x.id, 80) ?? "stuck", text: fit(x.text, 1000) ?? "Stuck", ticket: fit(x.ticket, 200), since: x.since })),
    asks: r.asks.filter(a => /^Q\d{1,6}$/.test(a.id)).slice(0, OUTSIDE_CAPS.asks).map(a => {
      const letters = new Set<string>();
      return {
        ...a, title: fit(a.title, 120) ?? a.id, question: fit(a.question, 4000) ?? fit(a.title, 4000) ?? a.id,
        options: a.options.filter(o => /^[A-Z]$/.test(o.letter) && !letters.has(o.letter) && !!letters.add(o.letter)).slice(0, OUTSIDE_CAPS.options)
          .map(o => { const c = fit(o.consequence, 600); return { letter: o.letter, label: fit(o.label, 200) ?? o.letter, ...(c ? { consequence: c } : {}) }; }),
        recommend: fit(a.recommend, 200), big: fit(a.big, 300), background: fit(a.background, 4000),
      };
    }),
    outputs: r.outputs.slice(0, OUTSIDE_CAPS.outputs).map(o => { const path = fit(o.path, 1000); const url = fit(o.url, 2000); const kind = fit(o.kind, 40); return { title: fit(o.title, 200) ?? "Output", ...(path ? { path } : {}), ...(url ? { url } : {}), ...(kind ? { kind } : {}) }; }),
    finished: r.finished ? { outcome: fit(r.finished.outcome, 1000) ?? "Finished", at: r.finished.at } : null,
  };
}
/**
 * The developer's answer to an outside ask, sent from Follow-up through its queue in the owner's own words, kept until
 * the owner's file no longer shows the ask open. `comeback`: the delivery (messageId) whose "Progress still shows it
 * open" item already came back, so it comes back once per delivery, never in a loop.
 */
export const outsideAnswerSchema = lazySchema(() => z.object({ questionId: z.string().max(80), askedAt: z.string(), answer: answerSchema, comeback: z.string().nullable().default(null) }));
export type OutsideAnswer = z.infer<typeof outsideAnswerSchema>;

/** "Progress Q1": an outside ask's id on Follow-up's surfaces and in its tools, never a bare "Q1" (two Q1s). */
export const OUTSIDE_ID = /^(Progress) (Q\d{1,6})$/;
export const outsideAskId = (run: Pick<OutsideRun, "plugin">, ask: Pick<OutsideAsk, "id">) => `${run.plugin} ${ask.id}`;
export function parseOutsideId(id: string): { plugin: OutsideRun["plugin"]; ownId: string } | null {
  const m = OUTSIDE_ID.exec(id);
  return m ? { plugin: m[1] as OutsideRun["plugin"], ownId: m[2]! } : null;
}
export const isOutsideId = (id: string) => OUTSIDE_ID.test(id);
/** The question ids answer_question, dismiss and the answer RPC take: Follow-up's "Q1" or an outside ask's "Progress Q1". */
export const QUESTION_REF = /^(?:Progress )?Q\d+$/;

/** An open outside run: started and not finished. */
export const runOpen = (run: OutsideRun | null | undefined): run is OutsideRun => !!run && !run.finished;
/** The agent an ask came from: its `by`, else the workspace's main agent. */
export const askAgent = (ask: Pick<OutsideAsk, "askedBy">, mainAgentId: string) => ask.askedBy ?? mainAgentId;

/** The count in the owner's words: "3 of 6 done". Null with no tickets. */
export const runCount = (run: Pick<OutsideRun, "done" | "total">) => run.total ? `${run.done} of ${run.total} done` : null;
/**
 * The work line a run gives (the-line-takes-its-first-source, source `run`): its ticker, else its working ticket,
 * else its title, with the count ("Ticket 03: Coupon field · 3 of 6 done"); a finished run says so once
 * ("Progress run finished · 4 of 4 done"), and `finishedWord` false drops "finished" where the row already says it.
 */
export function runWork(run: OutsideRun, finishedWord = true): string {
  const count = runCount(run);
  const head = run.finished ? (finishedWord ? `${run.plugin} run finished` : `${run.plugin} run`) : run.now ?? run.title;
  return count ? `${head} · ${count}` : head;
}

export type OutsideQuestion = Question & { outside: NonNullable<Question["outside"]> };
type OutsideHolder = { mainAgentId: string; outsideRun?: OutsideRun | null; outsideAnswers?: readonly OutsideAnswer[] };
/**
 * The open run's asks as question records, so Needs you, Catch up, the phone and QuestionBody draw them with the one
 * answer flow (one-answer-flow-for-every-question). Built at read, never stored in `questions`. An answer sent from
 * Follow-up rides on it (`answer`) until the owner's file drops the ask; one answered in the owner's own UI carries
 * `outside.answeredThere` and counts nowhere.
 */
export function outsideQuestions(w: OutsideHolder): OutsideQuestion[] {
  const run = w.outsideRun;
  if (!runOpen(run)) return [];
  return run.asks.map(a => {
    const id = outsideAskId(run, a);
    const sent = w.outsideAnswers?.find(x => x.questionId === id && x.askedAt === a.askedAt);
    return {
      id, title: a.title, question: a.question, options: a.options, recommend: a.recommend, big: a.big, background: a.background,
      links: [], prKey: null, taskId: null, taskRevision: null, askedBy: askAgent(a, w.mainAgentId), askedAt: a.askedAt, mode: a.mode,
      answer: sent?.answer ?? null, closed: null, via: "ask",
      outside: { plugin: run.plugin, ownId: a.id, answeredThere: a.answeredThere, comeback: !!sent && sent.comeback === sent.answer.delivery.messageId },
    };
  });
}
/** Follow-up's own questions and the open run's asks: what every Needs-you reader lists. */
export function allQuestions<Q extends { id: string } = Question>(w: OutsideHolder & { questions?: readonly Q[] }): (Q | OutsideQuestion)[] {
  const extra = outsideQuestions(w);
  return extra.length ? [...(w.questions ?? []), ...extra] : [...(w.questions ?? [])];
}
/** An outside ask that needs the developer: open, not answered in the owner's UI, nothing sent from Follow-up yet. */
export const outsideAskOpen = (q: OutsideQuestion) => !q.answer && !q.outside.answeredThere;


/**
 * Whether the owner's own pill already lists the run's asks and stuck items in each chat: the owner plugin is installed
 * and enabled on this host (`ownerOn`, from Paseo's plugin list) and the run is open. Only then does Follow-up's pill
 * leave them out (the-pill-leaves-an-owners-asks-to-its-own-pill); otherwise nothing else in the chat would list them.
 */
/**
 * An ask answered in the owner's own UI, worded once for every surface ("Q1 answered in Progress", and on the agent
 * line where it went: "Q1 answered in Progress · goes at turn end"). The owner's name already says whose Q1 it is.
 */
const THERE_WORDS = { sent: "sent to the agent", queued: "goes at turn end", held: "held there" } as const;
export const answeredThereText = (plugin: string, ownId: string, state?: keyof typeof THERE_WORDS): string =>
  `${ownId} answered in ${plugin}${state ? ` · ${THERE_WORDS[state]}` : ""}`;
export const ownerPillShows = (w: { outsideRun?: OutsideRun | null }): boolean => runOpen(w.outsideRun) && w.outsideRun.ownerOn !== false;
/** Needs-you items without the run's own asks and stuck items, for Follow-up's pill while the owner's pill shows them. */
export function withoutOwnerItems<I extends { kind: string; questionId?: string }>(items: I[], w: { outsideRun?: OutsideRun | null }): I[] {
  if (!ownerPillShows(w)) return items;
  return items.filter(i => i.kind !== "stuck" && !((i.kind === "question" || i.kind === "answer") && !!i.questionId && isOutsideId(i.questionId)));
}

/**
 * The text Copy and Put in chat give for any question: an outside ask's owner's own message ("Q1 A", "Q1: words"), so a
 * pasted answer closes it there too; Follow-up's own "Follow-up answer Q1 (…" otherwise. Null: nothing to send yet.
 */
export function answerTextOf(q: Parameters<typeof answerMessage>[0] & Pick<Question, "outside">, choice: string, words?: string): string | null {
  if (q.outside) return progressAnswerText({ id: q.outside.ownId, options: q.options }, { choice, words });
  return answerMessage(q, choice, words);
}

/**
 * The run's rows in the workspace's Activity: when it started and when it finished, in the owner's name
 * ("Progress: Checkout coupons finished · all 6 tickets done"). Only the latest run is kept, so only its rows show.
 */
export function runActivity(run: OutsideRun | null | undefined): { key: string; at: string; icon: string; tone: "success" | "muted"; text: string; detail: string | null; took: string | null }[] {
  if (!run) return [];
  const rows: ReturnType<typeof runActivity> = [{ key: `run-start:${run.plugin}:${run.startedAt}`, at: run.startedAt, icon: "ListChecks", tone: "muted", text: `${run.plugin}: ${run.title} started`, detail: null, took: null }];
  if (run.finished) rows.push({ key: `run-finish:${run.plugin}:${run.startedAt}`, at: run.finished.at, icon: "Flag", tone: "success", text: `${run.plugin}: ${run.title} finished`, detail: run.finished.outcome, took: null });
  return rows;
}

/** Remove's toast: the agent was sent nothing (unless it was `told` to wait for that card), and an outside item is hidden here only ("Progress still shows it open"). */
export const removedMessage = (name: string, owner?: string, told?: boolean) => told ? `Removed ${name}.` : owner ? `Removed ${name}. ${owner} still shows it open; the agent wasn't messaged.` : `Removed ${name}. The agent wasn't messaged.`;

/** The guide page for using Follow-up beside another plugin's runs (the switch's hint and the notice link it). */
export const OUTSIDE_RUNS_GUIDE = "https://github.com/tomgrin10/paseo-follow-up/blob/main/docs/progress.md";
type RunsStatus = { plugin: string; enabled: boolean; seen: boolean; unknownFormat: string | null; ownerQuestionMode: QuestionMode };
/**
 * Settings → Agents' words for the reader, every one from the owner's own name (never a hard-coded plugin): the switch,
 * its hint, and the line under Questions saying whose mode governs whose questions. No state word before "in <plugin>"
 * (an-outside-string-never-reads-as-a-state).
 */
export function runsSettingsCopy(o: RunsStatus): { label: string; hint: string; guide: string; questionLine: string | null } {
  const p = o.plugin;
  return {
    label: `Show ${p} runs`,
    hint: o.unknownFormat ? `${p}'s file format changed, so Follow-up stopped showing ${p} runs. ${p} itself is unchanged.`
      : `Each agent line shows its ${p} step and count, and ${p} questions and stuck items join Needs you. ${p} keeps its own panel, pill and settings either way.`,
    guide: `Using Follow-up with ${p}`,
    questionLine: o.seen && o.enabled && !o.unknownFormat ? `${p} questions follow ${p}'s own setting: ${QUESTION_MODE_RULES[o.ownerQuestionMode].label}.` : null,
  };
}
/** Home's one-time notice keys, per owner: Got it on one never hides the other. */
export const runNoticeKey = (plugin: string, kind: "on" | "format") => `outside-${kind === "on" ? "runs" : "format"}:${plugin.toLowerCase()}`;
/**
 * Home's one-time notice for outside runs, once per host (Display `notices_seen`): the first time a run is seen with the
 * switch on, and once when an unknown format stopped the reader. Null when there's nothing to say or it was seen.
 */
export function runNotice(o: RunsStatus | undefined, seen: Readonly<Record<string, string>> | undefined): { key: string; title: string; detail: string; tone: "info" | "warning"; action: "settings" | "guide" } | null {
  if (!o?.seen) return null;
  const p = o.plugin;
  if (o.unknownFormat) {
    const key = runNoticeKey(p, "format");
    return seen?.[key] ? null : { key, title: `Follow-up stopped showing ${p} runs`, detail: `${p}'s file format changed and this Follow-up can't read it; a Follow-up update that knows it brings the runs back. ${p} itself is unchanged.`, tone: "warning", action: "guide" };
  }
  const key = runNoticeKey(p, "on");
  if (!o.enabled || seen?.[key]) return null;
  return { key, title: `${p} runs show here now`, detail: `Each agent line shows its ${p} step, and ${p} questions are in Needs you.`, tone: "info", action: "settings" };
}
