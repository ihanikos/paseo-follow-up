// every-agent-field-takes-images (AGENTS.md invariant 97): every field whose words reach an agent takes pasted images
// through the one component (client/image-attach.tsx). Every TextInput in client/ is classified here: an agent-bound
// field (its file draws it inside ImageField) or a field whose words never reach an agent, with why.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

/** `<file>|<label>`: the field's accessibilityLabel (or placeholder) as written in the source. */
const AGENT_BOUND: Record<string, string> = {
  "new.tsx|\"Task\"": "New's task: the new agent's first message",
  "new.tsx|\"Note for the agent\"": "New's note: added to the first message",
  "item-reply.tsx|{tr(\"needsYou.itemReply.yourReplyTo\", { title: reply.title }": "Reply on any Needs-you row or shown card",
  "questions.tsx|{draft.label}": "QuestionBody's answer or note (every question surface and Catch up)",
  "brief.tsx|{tr(\"home.briefBody.yourAnswerRequired\", { question: numbered ? tr(\"home.briefBody.toQuestion\", { number: i + 1 }": "the brief card's own answer",
  "brief.tsx|{tr(\"home.briefBody.noteForTheAgentOptional\", { decision: numbered ? tr(\"home.briefBody.onDecision\", { number: i + 1 }": "the brief card's note",
  "brief.tsx|{tr(\"home.briefCardBody.yourReplyToThisCard\")}": "the brief card's Reply (invariant 280): sent to the agent tied to the card",
  "more-context.tsx|{tr(\"home.morePanel.whatDoYouWantToKnow\")}": "More context's ask (Catch up and every question card)",
  "catch-up.tsx|{tr(\"home.noteRow.tellTheAgentSomething\")}": "Catch up's note to the card's agent",
  "reply-box.tsx|{`Reply to ${agentName}`}": "Home's reply box: an agent's, and the Assistant's pane",
  "your-questions.tsx|{label}": "Your questions' ask field and Reply (AgentField): a question to an agent",
  "home-chrome.tsx|{fullPlaceholder(placeholder)}": "QueryField: Home's search asks the Assistant (SearchField wraps it); the sidebar filter reuses it",
};
const NOT_AGENT_BOUND: Record<string, string> = {
  "run-terminal.tsx|{t(\"needsYou.command.terminal\")}": "the terminal on a command's card: its keys go to the running command, never to an agent",
  "slack-settings.tsx|{tr(\"slack.user\")}": "the Slack member id the line answers: saved by slack_act to the host's Slack settings, never sent to an agent",
  "slack-settings.tsx|{label}": "Slack's two masked token boxes: sent once to the worker, which checks them with Slack and keeps them 0600; never sent to an agent",
  "slack-settings.tsx|{tr(\"slack.setup.name\")}": "the developer's name in their Slack app's name: saved by slack_act to the host's Slack settings, never sent to an agent",
  "telegram-settings.tsx|{label}": "the Telegram bot token's masked box: sent once to the worker, which checks it with Telegram and keeps it 0600; never sent to an agent",
  "issue-triage.tsx|{tr(\"issues.dupPlaceholder\")}": "the issue a duplicate closes into: its number goes to GitHub with the close, never to an agent",
  "issue-triage-settings.tsx|{label}": "Issue triage's repositories and labels in Settings: saved to the Display document and used in a GitHub search, never sent to an agent",
  "connect-tools.tsx|{tr(\"settings.connectTools.pasteAddress\")}": "the address a sign-in's last page ended on, with a one-time code: sent once to MCP Proxy, never kept or sent to an agent (invariant 1306)",
  "alert-press.tsx|{f.label}": "another plugin's row field: its value goes to that plugin's own RPC for one press and is never kept or sent to an agent (a secret, shared/alerts.ts)",
  "shipping.tsx|{label}": "a repository's merge queue in Settings (its labels and check): saved to pr-workflow.json, never sent to an agent",
  "line-notes.tsx|{placeholder}": "a review comment on lines of code, a suggested change or a reply: sent to GitHub in the developer's review, never to an agent",
  "pr-review.tsx|\"The quoted text\"": "a review comment's quote: sent to GitHub in the developer's review, never to an agent",
  "pr-review.tsx|\"Your comment\"": "a review comment on the PR's description: sent to GitHub as the developer's review, never to an agent",
  "pr-review.tsx|\"Edit your comment\"": "editing a pending review comment: sent to GitHub, never to an agent",
  "pr-review.tsx|\"Summary\"": "the review's summary: the body of the developer's GitHub review, never to an agent",
  "review-session.tsx|{ask}": "a review session's words: the body of the developer's GitHub review, never to an agent",
  "shipping.tsx|{`Name for ${w.name}`}": "a workflow's name (a setting)",
  "mcp-endpoint.tsx|{tr(\"compass.endpoint.key\")}": "the MCP endpoint's key, in a masked box: sent once to the worker, which checks it at its address and keeps it 0600; never sent to an agent",
  "mcp-endpoint.tsx|{label}": "the MCP endpoint's URL, key file path and key header (settings), never words to an agent",
  "tasks.tsx|{`Why ${o.title} isn't needed`}": "Not needed's reason: kept as the waived task's evidence in Activity; no agent gets a message",
  "new.tsx|{label}": "EditLine: a branch or title value in New's preview, not words to the agent",
  "linked.tsx|\"Filter, or paste a link or key\"": "a filter and link field for linked items",
  "compass-settings.tsx|\"How to read this source\"": "a setting (the ranker's standing text, not a message)",
  "compass-settings.tsx|\"Source name\"": "a setting",
  "compass-settings.tsx|{copy.label}": "a setting's search (people, channels, docs, a file path, trackers)",
  "compass-settings.tsx|\"How to read your sources\"": "a setting (the ranker's standing text, not a message)",
  "compass-settings.tsx|\"Word\"": "a setting",
  "compass-settings.tsx|\"Issue key\"": "a setting",
  "why-it-matters.tsx|\"Search workspaces\"": "a search (picks the workspace a note moves to)",
  "pick-list.tsx|{tr(\"common.pick.searchLabel\")}": "a search that filters a menu's rows (repositories, projects, models), never words to an agent",
  "morning-brief-settings.tsx|\"The plan's link\"": "a setting",
  "morning-brief-settings.tsx|\"Time zone\"": "a setting",
  "new-settings.tsx|{tr(\"settings.routing.teamKey\")}": "a setting",
  "new-settings.tsx|{tr(\"settings.bases.baseFor\", { name: name }": "a setting",
  "repo-add.tsx|{search}": "a settings filter",
  "pr-stats-settings.tsx|{teamKind === \"people\" ? tr(\"settings.stats.teamLogins\") : tr(\"settings.stats.gitHubTeamOrgSlug\")}": "a setting",
  "pr-stats-settings.tsx|{tr(\"settings.stats.hiddenFromStatsLogins\")}": "a setting",
  "rename.tsx|\"New name\"": "a workspace title",
  "prs.tsx|\"Section name\"": "a custom section's name on the Pull requests page (a setting)",
  "prs.tsx|{SECTION_WORDS.filterLabel}": "a custom section's GitHub search filter (a setting, sent to GitHub's search)",
  "pr-detail.tsx|{`Reply on ${threadWhere(t)}`}": "a reply on a review thread: it goes to GitHub as the developer, never to an agent",
  'your-questions.tsx|{tr("needsYou.yourQuestions.searchQuestionsAndAnswers")}': "a search over Your questions' history",
  'report-issue.tsx|{tr("app.reportIssue.describeIt")}': "Report an issue files a redacted report (GitHub or an agent): pasted images would skip its Redactor and screenshot consent (invariant 11)",
  "reviewers.tsx|{tags || (repo ? `Add a reviewer for ${repo}": "names of reviewers, assignees or labels: they go to GitHub, never to an agent",
  "agents-page.tsx|{tr(\"settings.workspaces.searchWorkspaces\")}": "a settings filter",
  "shipping.tsx|\"Skill or command for review comments\"": "a setting",
  "spec.tsx|\"Spec link\"": "a link",
  "spec.tsx|\"Spec name, optional\"": "a title",
  "tasks.tsx|\"Delay in days\"": "a number",
  "tasks.tsx|\"Send at, date and time\"": "a date and time",
};

function fields(): { file: string; key: string }[] {
  const out: { file: string; key: string }[] = [];
  for (const file of readdirSync("client").filter(f => f.endsWith(".tsx"))) {
    const s = readFileSync(`client/${file}`, "utf8");
    // Every field is client/field.tsx's Field, under the name the file imports it as (new.tsx has a Field of its own).
    const name = s.match(/import \{ Field(?: as (\w+))? \} from "\.\/field"/);
    // A field with the mic (client/dictation.tsx's DictatedField, invariant 482) is that Field too.
    const dictated = /import \{[^}]*\bDictatedField\b[^}]*\} from "\.\/dictation"/.test(s);
    if (!name && !dictated) continue;
    const tags = [...(name ? [name[1] ?? "Field"] : []), ...(dictated ? ["DictatedField"] : [])];
    for (const m of s.matchAll(new RegExp(`<(?:${tags.join("|")})\\s(?!\\|)`, "g"))) {
      const chunk = s.slice(m.index!, m.index! + 800);
      const label = chunk.match(/accessibilityLabel=(\{`[^`]*`\}|"[^"]*"|\{[^}]*\})/) ?? chunk.match(/placeholder=("[^"]*"|\{[^}]*\})/);
      out.push({ file, key: `${file}|${label?.[1] ?? "?"}` });
    }
  }
  return out;
}

test("every client TextInput is classified: agent-bound, or why its words never reach an agent", () => {
  const unknown = fields().filter(f => !(f.key in AGENT_BOUND) && !(f.key in NOT_AGENT_BOUND)).map(f => f.key);
  assert.deepEqual(unknown, [], "a new field: if its words reach an agent, draw it inside ImageField and add it to AGENT_BOUND; else add it to NOT_AGENT_BOUND with why");
  const gone = [...Object.keys(AGENT_BOUND), ...Object.keys(NOT_AGENT_BOUND)].filter(k => !fields().some(f => f.key === k));
  assert.deepEqual(gone, [], "a classified field no longer exists: drop it from the list");
});

test("every agent-bound field is drawn inside the one ImageField", () => {
  const byFile = new Map<string, number>();
  for (const f of fields()) if (f.key in AGENT_BOUND) byFile.set(f.file, (byFile.get(f.file) ?? 0) + 1);
  for (const [file, n] of byFile) {
    const s = readFileSync(`client/${file}`, "utf8");
    assert.match(s, /from "\.\/image-attach"/, `${file} draws an agent-bound field without client/image-attach.tsx`);
    const wraps = (s.match(/<ImageField\b/g) ?? []).length + (s.match(/<WithImages\b/g) ?? []).length;
    assert.ok(wraps >= n, `${file}: ${n} agent-bound fields, ${wraps} ImageField wrappers`);
    assert.match(s, /useImageAttachments\(/, `${file} has no image model`);
  }
  // No surface builds its own: only image-attach.tsx reads clipboard or drop files.
  for (const file of readdirSync("client").filter(f => /\.tsx?$/.test(f) && f !== "image-attach.tsx")) {
    const s = readFileSync(`client/${file}`, "utf8");
    assert.doesNotMatch(s, /clipboardData|dataTransfer/, `${file} reads pasted or dropped files itself; use client/image-attach.tsx`);
  }
});

test("every field that takes images shows Add image: below the field, or among its own controls", () => {
  const files = new Set(fields().filter(f => f.key in AGENT_BOUND).map(f => f.file));
  for (const file of files) {
    const s = readFileSync(`client/${file}`, "utf8");
    const inline = (s.match(/<ImageField\b[^>]*attach="inline"/g) ?? []).length;
    const buttons = (s.match(/<AttachImageButton\b/g) ?? []).length;
    assert.ok(buttons >= inline, `${file}: ${inline} ImageField with attach="inline" but ${buttons} AttachImageButton: an inline field draws the button itself`);
  }
  // The one picker: only image-attach.tsx opens a file input.
  for (const file of readdirSync("client").filter(f => /\.tsx?$/.test(f) && f !== "image-attach.tsx")) {
    assert.doesNotMatch(readFileSync(`client/${file}`, "utf8"), /type\s*=\s*"file"|\.type = "file"/, `${file} opens a file picker itself; use AttachImageButton`);
  }
});

test("every agent-bound RPC takes images, and every tool behind one takes image paths", () => {
  const contracts = readFileSync("shared/contracts.ts", "utf8");
  for (const name of ["answerQuestionRpc", "briefActionRpc", "overseerAskRpc", "contextAskRpc"]) {
    const line = contracts.slice(contracts.indexOf(`export const ${name}`)).split(/\nexport const /)[0]!;
    assert.match(line, /images: imageUploadsSchema/, `${name} takes no images`);
  }
  assert.match(readFileSync("shared/dispatch.ts", "utf8"), /images: imageUploadsSchema\.optional\(\)/);
  const mcp = readFileSync("server/mcp.mjs", "utf8");
  for (const tool of ["dispatch", "overseer_ask", "ask_context", "brief_action", "answer_question"]) {
    const tuple = mcp.split("\n").find(l => l.startsWith(`  ["${tool}",`));
    assert.ok(tuple && /\bimages,/.test(tuple), `${tool} takes no images`);
  }
});
