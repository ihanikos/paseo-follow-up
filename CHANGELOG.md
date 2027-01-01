# Release notes

What changed in each version of Follow-up, newest first. Follow-up shows "What's new" after an update that brings new release notes: the curated part of each stable release since you last looked (betas install quietly; Settings → General can turn it off), and every version's notes from Home's version line.

## 2.12.0 (2027-01-01)

You can now review your pull requests without leaving Follow-up. The Assistant, commands and Settings got simpler too.

### Pull requests

- **Reviews:** press **Review** on the Pull requests page to go through everything that waits for you. Comment on a line of code or suggest a change, approve or ask for changes, and the next one opens. Undo takes a review back for 8 seconds.

### Assistant and agents

- **Assistant:** one press on its card does what the card says, and it knows what you already answered. On Slack and Telegram, each decision is one short message with its own buttons.
- **Commands:** when an agent asks you to run something, press **Run**. It runs right on the card, and the agent sees how it ended.
- **What agents may do:** they ask before they merge, comment, add reviewers or mark a pull request ready, unless you allow it in Settings → Pull requests. They can also wait until one is approved, merged or live.

### Settings and updates

- **Settings:** six shorter pages. GitHub, Slack, Telegram and your sources are together in Connections.
- **Paseo 0.23:** summaries, link titles and the archive review can read closed chats again.

Using Follow-up on several computers? Update it on every one: an older one can still take another's place in the app.

If an earlier update switched off your sources, Needs you says so once, with a button to turn them on.

On 2.8.1 or older? Open Settings → Plugins in Paseo and press Update at Follow-up, once. After that, new versions come by themselves if its updates are set to install automatically.

<details><summary>All 207 changes since 2.11.2</summary>

### Home and Needs you

- The weekly archive review is one row at the end of Needs you. Press it to open the list, and again to close it; × dismisses that week's review.
- Nothing in Needs you takes more than about two rows until you open it: long reasons are cut, and a press shows them whole.
- The Assistant starts what you ask it to start, however you ask and whatever came in between. Undo takes a start back for an hour. In Settings → Agents you choose whether it asks you before it starts its own ideas.
- The Assistant's row on Home answers its first ask with one press, also on a phone. A chip starts work only when it says everything the card would; otherwise it opens the card with that option picked. You have 6 seconds to undo.
- An ask in Needs you that was settled elsewhere now closes by itself, such as a request to merge a pull request that is already merged. It says why, and for a week you can undo it under Still needed? or in Settings → Agents.
- An ask nobody answered for two weeks moves from Needs you to the Still needed? row, where you answer, keep or drop it. Asks marked important or about running work stay where they are.
- Agents now ask first, with a card in Needs you, before they mark a pull request ready, add reviewers, labels or assignees, change its base branch or merge it, unless your PR workflow lets them or you asked for it.
- Pull requests: a + beside Reviewers, Labels and Assignees adds them on the PR's page, with Undo. Agents can do the same. GitHub only for labels and assignees.
- The Pull requests page now hides Paseo's sidebar while it's open, on a computer. The sidebar comes back when you leave. To keep it, use the page's Display menu or Settings → Pull requests.
- The Pull requests page has a Back button at the top left while the sidebar is closed. One press takes you back to the workspace or page you came from.
- Review all your pull requests in one go: press Review on Needs your review, or R. Approve, ask for changes, comment or skip, and the next one opens right away.
- Pressed the wrong button? Undo takes a review back for 8 seconds, also after the next pull request opened.
- Needs your review shows how long each pull request has waited for you, and Waiting longest sorts by it.
- A command you ran from its card leaves Needs you and its counts while it runs; the workspace shows as working and says what runs. It comes back when the command asks you something or fails. After Stop the agent hears that you stopped it.
- Send one comment right away: Send now, beside Add to review, puts just that comment or reply on GitHub, with a few seconds to undo.
- Settings → Display is shorter: Follow-up in the sidebar is one choice with its buttons beside it, and so is what a workspace's header button opens, or no button at all.
- Settings → Pull requests lists only the repositories you set differently, for how they ship, who reviews and statistics. A search adds another, and the ways to ship sit in one fold.
- An agent that another plugin runs in a background workspace keeps its open questions, and Follow-up sees when it or another agent there is working. Before, Follow-up took the workspace for archived and closed the questions minutes later.
- Searching Linear from New finds an issue by its words in any order, in its title or description. It looked for them as one exact phrase.
- What your sources have for you in the morning also joins the next ranking, up to an hour later. Re-rank now still ranks at once.
- Under a queued pull request that needs you, the line says what to do, not the title of the queue's link.
- A request to approve or merge pull requests leaves Needs you once they are all merged or closed, also when it says who should approve. An agent can now take back its own finished request.
- In Needs your review, a PR you already reviewed counts its wait from the first request or push after that, and a narrow row shows the whole wait on hover.
- Hide Needs your review on the Pull requests page and its number leaves the sidebar too. Show it again and the number is back.
- Undo right after Send, while Paseo is away, cancels the start. Before, it could say "It's already starting" although nothing was starting.
- If an earlier update may have switched off Sources, Needs you says so once, with a button to turn it on.

### Questions and answers

- One press on the Assistant's card now also sends its message to an agent, asks reviewers, tidies the list or changes a setting. The card says exactly what the press does, and nothing runs if that has changed.
- The Assistant now starts every turn knowing which of its questions are still open, exactly as you see them under Asks you, so it doesn't ask you the same thing again.
- When your message to the Assistant is about one of its open questions, it is now told which one, so it can mark it as answered right then, and a question you already answered doesn't stay under Asks you.
- When a command you ran from its card waits for you, the card and its row say "It asks you something". When it keeps running, such as a dev server, the agent hears that it started and goes on.
- The card for a command is one frame now: the command, its terminal, and one bar with what is happening and the buttons. The terminal is only as high as what it shows, and a long sign-in fits on a phone's screen.
- One press on the Assistant's card starts the work, with nothing to write. The card says exactly what a press starts, on Slack and Telegram too. Add a note and the Assistant reads it before anything starts.
- A chip on the Assistant's row picks its option on the card in the Assistant's chat when that is open beside it, instead of opening a second card.
- The Assistant remembers a start you approved on its card, even when you wrote something else in between. "Not now" or Skip takes it back.
- An agent's shell commands (gh, gt, glab) now ask first too, like its tools. What no tool can do, such as a comment, gets a card with Allow once. A step inside a script isn't seen.
- Settings → Pull requests says what agents may do on your pull requests without asking: mark ready, reviewers, comments, labels, base branch, close. A card about one step can also answer "Always in this repository".
- Agents now keep their answers to review comments for you: one card per pull request shows them all in full, and Send them posts the ones that still fit. An agent you asked to answer the comments still does.
- Hebrew and Arabic mixed with English now read in the right order in questions, answers, cards and pull request pages, also when a sentence starts with an English word.
- Settings → Connections is one list: what is connected, each with its own options inside its row, then what to add. What few people change sits in one fold that says how many of them you changed.
- Settings → General starts with updates. Beta, What's new and past updates share one fold, language and the two keys are one card, and setup, reports and what Follow-up reads are under Help.
- An agent that asks to handle pull requests on its own in all your repositories gets one card for it, with a short title and the steps as a list.
- When a sign-in you started from a card ends on a localhost page that does not open in your browser, copy that address and paste it into the terminal on the card. The command gets it and goes on.
- On a Slack app your team shares, the Assistant can get your messages too. If somebody else runs the app, your answers there count only after you switch on "My answers in Slack count" in Paseo for Slack.
- When an agent asks you to run a command, press Run and it runs right on the card, in a terminal you can type in. Sign-in links open whole, even when they wrap over several lines, and Stop is one press away.
- When an agent asks you to run a command and you use Open in terminal, the agent now hears when it ends. If it worked, the ask is done by itself. If it failed, the card says so and the agent is told.
- When GitHub returns only some of a pull request's comments, its page still says whether you answered the newest change request.
- Your questions: a question that reaches an agent while its chat is being compacted keeps waiting for the real answer, instead of being marked as answered in the agent's own chat.
- What you say through Paseo by Voice counts like what you type: it can answer a question, start work and give your OK, while "What I say counts like what I type" is on in that plugin.
- Words from any other voice plugin don't count as an answer or as your OK. The question stays open until you press an option or type it.
- Decisions on Slack and Telegram are easy to read on a phone: one message each, with the question on top and short buttons under it. A text to copy, or a new agent's instructions, shows when you ask for it.
- An answer on a review comment goes out once: the button on the card and the agent take turns, and look at the thread right before they post. When somebody wrote there meanwhile, the agent reads it first.
- Let agents answer review comments by themselves, and the answers that waited for your press go out without it, as long as they still fit their thread.
- On Paseo 0.23, messages from Slack or Telegram, answers on the Assistant's cards and summaries work as before.
- When Paseo doesn't answer while a workspace is being started, Follow-up asks again instead of calling it failed, and never makes a second one.
- A question to an agent that is archived or deleted closes at once. The Assistant says when an agent it asked was stopped.
- When an agent asks a question again with newer facts, the card shows the new options and background instead of the old ones.
- A GitLab error on the Pull requests page goes away as soon as GitLab answers again, also while GitHub waits for its limit to reset.

### Repairs and PRs

- Archive any single workspace from the archive review: every one has Archive beside Keep, and one with loose ends says what is still open and asks first.
- Comment on a line of code without leaving Follow-up: press the plus beside a line in a pull request's files, or drag from it over several. Everything goes out together with your review.
- Suggest a change in a comment: edit the lines right there, and the author can apply it on GitHub with one press.
- Dispatch has Send as is: the agent gets only what you wrote, nothing added. When you type words it is the first button, and Create PR the second.
- Settings → Connections → GitHub can add another GitHub account. Only Follow-up uses it; your terminal and agents keep the computer's own.
- An agent can clear one part of a setting in one step, such as the model of one of New's actions or the status check of a label merge queue. Before, it had to clear all of it and set the rest again.
- Pull requests: in Files' All view, tick Viewed on a file to fold it. It's GitHub's own mark, so it shows on github.com too, and a file pushed to since then opens again.
- A pull request opens on GitHub in one press, from its icon in a review session and on its own page, and on Graphite where its repository uses Graphite. O opens the main one, ⇧O the other.
- Pull requests: the page uses a large monitor better. The columns share the width, reviewers show by name, more rows show when the window is tall, and a wide pull request shows its conversation next to the description.
- Review comments has a new choice: agents fix, and ask before they reply. When you send an agent to a pull request with open comments, "Reply to them too" allows the replies for that one start.
- Pull requests: the pull requests and issues that a title, description or comment names are links. Hover to preview a pull request, click to open it.
- Draw a box on an image in a GitHub PR's description and your comment there shows the picture with a red box where you drew it. Where a copy might show the image to people who can't open it, the box stays in words.
- Select code in a pull request's files with the mouse and press Comment (or C) to write on those lines right there, in a review session and on the pull request's page.
- If a review breaks off halfway and you finish it on github.com, comments that never got there stay in Follow-up, and Submit says which ones.
- A review session shows the author's picture on every pull request: in its list, above the one you read, and at the end.
- The list in a review session is as wide as you drag it.
- When a teammate approves a pull request during your review session, the session says who approved it, shows its reviewers and checks as they are now, and still takes your review.
- Agents can also wait for a merged PR to go live, for a PR that no workspace follows, and for a branch's first PR. If Follow-up can't see a repository's deploys, it says so right away.
- Agents can ask to be told when a PR is approved or merged, not only when its checks finish, in any workspace. They hear once, with what they wanted to do then, instead of checking in a loop. The Assistant can do it too.
- A task can wait for a pull request to be released, and its own agent can now hear by itself when that happens, or when the pull request is merged, deployed or closed. For now this only writes a log.
- What you wrote in a review survives closing the app, on the phone too. If nobody knows whether a review went out, it says so and doesn't send it again by itself.
- With several GitHub accounts signed in, Follow-up keeps the right one for each repository, not for each owner, and comments, reviews and merges never go out as an account it only guessed.
- When the GitHub CLI can't hand over its login, Settings, Connections and setup now say so and what to do: unlock the computer's keyring, or what helps when Paseo runs without access to it.
- After Follow-up restarts, Settings shows when each background job and GitHub read really last worked or failed, and the reason of its latest failure.
- When an agent says its own helper is already on a request, the request comes back only when that helper has ended, something changed on GitHub, or two hours have passed. Before, it could come back again and again while the helper worked.
- The GitHub button on a pull request that also opens on Graphite has its icon.
- Words you already sent in a review are asked about before they go a second time.
- The Assistant asks you before it adds any label whose name or description says that it merges the pull request.
- A PR an agent opens with its description written inside the command, or with the link kept in a variable, is now recognized as that agent's, so its repairs go there.
- Images in a PR that are hosted outside GitHub load again.
- When GitHub fails halfway through a long list of comments, the pull request's page keeps the full counts and reads again.
- Archiving a workspace from the weekly archive review also works right after Follow-up starts on a busy computer. Before, it stayed and said that git couldn't be read. When Follow-up has to wait, the row says so.
- When an agent stops a merge, the pull request's row says why.
- A first name that two of your reviewers share asks you who you mean.
- A stacked PR says how many approvals it needs, as its base branch asks, when another PR on the page tells it.
- Pull requests: on a wide page the + beside Reviewers, Labels and Assignees opens over the page, so nothing moves. Enter picks the best match for what you typed; the arrow keys pick another.
- The PR list names people first, then teams, then review bots. View all and the page's other links read well on dark.
- When a merge queue can't merge a PR, the agent that opened the PR gets the fix, not the main agent. If that one try doesn't help, it comes to you.
- A comment on an image keeps all of your words in the PR pane, also when they start like Follow-up's own.
- Failed checks, conflicts and review comments go to the agent that opened the PR, and wait while it works. The agent above it, or your main agent, hears only when nothing has moved for an hour.
- When your GitHub limit runs low while you review, the pull requests you opened in the last ten minutes, up to three, keep showing new commits and checks. The rest of the list waits.
- With a fifth of your GitHub limit left, the open Pull requests page keeps refreshing, also when Follow-up's background reads already wait for the reset.
- Every reviewer on a pull request's page says what they did, like Approved, also when the top already names them.
- Pull requests: on a wide page a row shows each reviewer's whole first name or only their faces, never a name cut to a letter, and a large change count stays on one line.
- A pull request with more than 50 review comments counts all of them, so its resolved count and its section are right.
- Where agents merge their own PRs, Follow-up now tells them what passed means: every required check, or every check when none is required, on the newest commit. A repository's own stricter rules win.
- A review's Summary you type on a PR's page stays until it is saved, also when the connection drops or the app closes. If another window or an agent saved other words meanwhile, you see both texts.
- Settings has six pages: General, Connections, Agents, Pull requests, Dispatch and Display. GitHub, Slack, Telegram and your sources are together in Connections; what Following held is in Agents.

### The Assistant and AI priority

- An update from before 2.8.0 could switch off Sources and approving prompts by itself, and one from before 2.7.0 also AI priority. Sources and AI priority now stay as they were. Approving prompts stays off until you turn it on again.

### Summary and Linked items

- The Assistant can start one workspace for several Linear issues at once, and passes on what the issues don't say, such as the order, marked as its own words.
- Pull requests: the page says how many approvals are still needed and from whom ("1 approval needed: you or Dana"), and a linked Linear issue shows its title.
- Your Slack app can move to the new plugin Paseo for Slack with one press on its page, and back. Your messages still reach the Assistant, and nothing changes if you don't use that plugin.
- Settings → Connections → Slack says who has your Slack app. If that plugin is ever removed, Connect here again takes the app back.
- Pull requests: with Summaries on, each stack gets a short name in plain words, written in the background from its pull requests' titles. A name your agent registered in words stays.
- A Slack or Telegram line goes on by itself after a moment when its saved token or settings couldn't be read. Before, it could stop without a word until Paseo's next restart.
- What the Assistant is told about a message it sent to Slack or Telegram is what really went out, also with pictures or when it tries again.
- If Paseo stops unexpectedly, Slack and Telegram now wait until Follow-up has fully started again, so your saved messages can't be handled twice.
- Slack setup: Slack refused the app because of the dot in "Follow-up · alice". It is now called "Follow-up (alice)", and creating it without a name asks first and says why one helps.
- Setting up Slack: the link beside the Bot token now opens Install App, the page in Slack where you install the app and copy the token.

### Providers and helper agents

- Settings → Agents is two short cards: what Follow-up does by itself, with one switch that keeps tasks moving, and its own agents, each with its model and switch. What few people change sits in one fold.
- When you ask an agent to change one setting, such as the Assistant's model, the other settings beside it stay as they are. Before, its permissions and daily limits could go back to their defaults.

### Agents and tools

- When a command of an agent waits on two cards, your first press tells it to wait for the other one. If you refuse or remove that one, it hears that the command can't run whole.
- When background AI work has waited a day for an account's limit, the Activity page says so, with why and until when, and the Assistant tells you once.
- **Give tips to an agent that runs other agents** now repeats its short how-to after a compaction, and gives it to every agent that runs others in a followed workspace, not only the main agent.
- A background job that is stopped just as it finishes keeps its own exit code. On systems where `sh` is bash it could be recorded with a wrong one.
- Removed: the **Wake an agent whose task stopped** switch under Keep tasks moving. It only ever logged what it would have said, and most of that was wrong. The main agent still gets its list of tasks nobody works on.
- Opening the app asks the host for less at once: small reads that start together go as one call, and setup, What's new and the pull request count wait until the first screen is drawn.

### Setup, Settings and updates

- Settings → Dispatch: while no project has a branch of its own, New branches start from says "Every project", not "Everywhere else".
- A start queued for another host now starts there once, even when the connection drops at the wrong moment or two of your devices have Follow-up open. Both hosts need this version.
- Settings → Dispatch: drag an action to reorder it, or open its row to move, reset or delete it. Rules and bases list only what you set, and a row at the end of each adds another.
- Pictures in agents' messages show again. With recent Paseo versions, Follow-up showed only an "Image" label in their place.
- Settings lines up again when Paseo knows more than one host: every row starts at the same place, with one frame and room between the groups.

### Performance

- Follow-up no longer holds on to old copies of its own data, which could add up until the next restart when many agents are at work. Overall this version needs a little more memory than 2.11.
- Follow-up asks Paseo for far fewer agent lists, so Paseo 0.23 has less work on a computer with many agents.
- Follow-up uses less of your computer while nothing happens, most of all in a workspace with many finished pull requests.

### Phone

- The comment box is one line high at first and grows as you write. On a phone, hold a line and press Comment.
- In the phone app you can zoom any image you open with two fingers and move it with one, on Android too.

### More

- When a start you approved is refused on another host, or a day passes before the app tries to hand it over, the Assistant hears why and your approval counts again. If nobody can tell whether it started, it looks there before it asks again.
- Pull requests: Files can show every diff in one scroll, side by side, with the file tree pinned beside them. Pick All next to List and Tree; a button gives the files the whole page.
- Pull requests: in Files' All view, press the bar between two parts of a diff to see the unchanged lines there, all of them or 20 at a time.
- Pull requests: descriptions and comments are easier to read, with softer text, clearer sections and bullets, and no boxes behind inline code. The author's picture is under the title, and a press copies the branch.
- A bar at the bottom of a pull request says how many of your comments aren't sent yet, takes you to each, and sends them all.
- A pull request says how many of its comments are resolved, like 3/4, on every list and at its head, where a press goes to the first open one.
- The Pull requests page closes with a short Close button.
- In a pull request's files, N goes to the next open comment and Shift N to the one before. Enter replies and E resolves.
- With every file's diff open, comments on the code show right under the line they are about. Reply and resolve them there.
- With Follow-up on several hosts, a page could now and then take one host's workspaces for another's.
- The Assistant isn't started a second time when Follow-up couldn't read for a moment who it is or which computer it lives on.
- With Follow-up on two hosts, the Assistant's row and Open full always open the Assistant that is running, never the other host's old, archived one.
- A workspace opened while Paseo takes long to start is now followed within about 14 seconds of Paseo being ready. In rare cases it took up to 25.
- A new weekly plan posted in your sources is now found also on a day when Compass has used up its reads.
- While you pair Telegram, the bot's replies arrive in the order you wrote, also on a bad connection.
- Words you dictate count by themselves only when they are the whole message; otherwise the agent asks.
- A report about a workspace also hides the titles of its agents, archived ones too, and stops with why when they can't be read.
- Report an issue stops and says why when Follow-up can't read which private names to hide, instead of going on.
- In a review session, when a pull request's code changed since you opened it, one button shows the new commits right where Approve was. Any time you can't approve, it says why there.
- The Stack box on a pull request's page draws its line as clearly as the list does.
- Pull requests: what every pull request of a stack shares is in the stack's name, the issue key first ("ACME-120: Orchard map").
- When an agent explains a command it asks you to run, the explanation stands above the command, and links in it work. A text you are asked to send or paste keeps its Copy button.
- A workspace with many pictures in its cards opens faster: it reads only the pictures near the screen, a few at a time and at the size they're shown. The full picture is read when you open it.

### Fixes

- When you answer the Assistant in chat, it can now mark its question as answered, take back one that no longer matters, or replace several old ones with a new one, so fewer outdated questions stay under Asks you.
- Follow-up's own tools no longer merge, post, close or archive for the Assistant unless you said so. You get a card in Needs you that opens it instead.
- When a command you ran from its card ends, the agent can read what it printed, so you no longer paste an error back. One switch on the card turns that off, and a sign-in is never shared.
- Fixed: agents can use every option of the tools that find a Compass source, send a PR to an agent, or change agent, update and priority settings. Some were refused.
- A repair on its way to the agent that opened the pull request is no longer passed on to another agent when Follow-up stops at that moment. After the restart it checks the agent's chat and sends it only if it isn't there.
- A Slack or Telegram message that reaches the Assistant just as it finishes something else is no longer taken as answered. The Assistant still answers it, and gets no second copy of one it already worked on.
- The link to all of Follow-up's activity, under a workspace's Activity card, no longer touches the card's edge.
- A failed check is no longer missed when an older run of the same workflow skipped that job.
- When a reviewer asks for changes a second time, your pull request reads as yours to fix again. Replies you wrote before that review no longer count as the answer to it.
- Archiving a workspace now says that files only in its worktree folder, such as ones git ignores, are gone for good. It used to promise that Paseo could bring everything back.
- An agent you archive no longer comes back as a live one for a moment while Follow-up is reading the list of agents.
- An agent you detach from its parent and reopen no longer has its Follow-up calls refused for up to a minute.
- A setting, question or other change saved just as Follow-up restarts is no longer lost.
- Paseo's sidebar no longer says "Finished" on a workspace while an agent there still asks you something.
- GitHub sign-in in Settings: signing in from a terminal meanwhile is no longer undone, the code stays off the clipboard of the computer running Paseo, and Remove waits while the keyring is locked.
- Merging a pull request or asking for a review no longer fails after a while when you signed in to GitHub with a new GitHub CLI.
- When your GitHub login ran out for good, Settings says so and has Sign in, also when the GitHub CLI no longer says why.
- When the GitHub CLI can't reach the computer's keyring, Follow-up no longer calls you signed out or offers to sign in over a login that works. Pull requests keep their last status and say what to do.
- Background work no longer pauses because builds and tests filled the machine's file cache. Only memory that can't be freed counts toward the limit.
- Add reviewers no longer stays on a pull request that already has them when the agent's other pull requests still need some. A merge that couldn't be confirmed stops asking you to check it once the pull request is merged or closed.
- Fixed: Home no longer calls a stacked PR approved after one approval when its branch asks for two. It counts as the pull request page does.
- A message your agent answered "already on it" no longer comes back a minute later with nothing changed on GitHub. It waits until the pull request changes, its checks finish or the agent's work ends, two hours at most.
- Agents that ask what needs you now get the same list Home shows: news and old asks no longer count as needing you.
- A pull request whose comments GitHub returned only in part no longer reads as answered in the list.
- A long answer to a question without options is no longer refused.
- Settings and Home no longer say agents on a provider get none of Follow-up's tools when a newer session there has them.
- When a card in Slack or Telegram is sent again, its old message now says so, and no longer says "Closed in Paseo."
- AI priority no longer reads your weekly plan several times in a row and then waits because the hour's AI budget is used. The plan is read once, and only when the ranking can still start after it.
- AI priority no longer ranks again and again within minutes when Compass finds new notes in several places. New notes within an hour of a ranking now share the next one, so more of the hour's AI budget is left for other work.
- Pages that change their layout with the window, such as a pull request and the activity page, are drawn at the right width from the start. On a slow computer their text no longer moves just after it appears.
- Works with Paseo 0.23: agent summaries, link titles and the archive review no longer depend on files that Paseo moved, and notices from the Assistant's cards sit above the message box again.
- Paseo opens much sooner after a restart: Follow-up now comes ready built, so Paseo no longer builds it from hundreds of files at every start.
- Your questions: a question to an agent stays open until the agent has really had it. A compacted chat, a stopped turn or one that can't be read no longer shows it as answered.
- Restarting Paseo a few minutes after a Follow-up update no longer makes Follow-up go back to the old version. This helps from the first update after 2.12.0 on.
- Reviewing for hours no longer uses up your GitHub limit: refreshing the Pull requests list costs a small part of what it did, and every pull request is still read as often as before.
- When two of your MCP servers have names Claude Code can't tell apart, like a.b and a_b, Settings now says so and what to do, instead of failing at the read.
- The card that lets agents merge says what changes: they no longer ask you first. What the repository asks for before a merge, like an approval, still holds.
- Pull requests: a stack whose branches share only an issue key is named by its issue or its pull requests' titles, no longer by the key's letters.
- Pull requests: a PR stacked on another one no longer reads "No review needed" or "Ready" when nobody approved it. It needs a review whenever the branch its stack lands on does.
- Open in terminal no longer goes missing from a command's card after you reload Paseo on a chat.
- An agent's real answer always reaches you, also when something else it wrote was taken for the answer first. A report about other work no longer counts as the answer.
- Home and the workspace panel no longer offer to merge a stacked pull request nobody approved when the branch its stack lands on needs an approval. The approved ones below it still merge.
- On agents without Follow-up's hook, a very short turn no longer loses its reminders, and one that already synced isn't asked to sync again.
- Your questions no longer loses an answer or a new question when two of them change at the same moment, and it opens while Follow-up is still updating from an older version.
- A message you send the Assistant on Slack or Telegram no longer gets lost when it arrives while the Assistant compacts its conversation and Follow-up can't read that turn.
- **Tell the main agent about task updates together** no longer calls a waiting task stuck, and wakes an idle main agent only for finished work. Still a dry run until you turn it on.
- An agent waiting for checks hears of a failure at once, with what still runs. On a stacked pull request the wait no longer hangs on Graphite's check, which stays open until the one below merges.
- Follow-up now reads Hebrew, Korean, Russian and every other script as well as English: a second request in an agent's message is no longer lost, similar issues are found, and the Assistant finds a workspace by its name.
- Two tasks or two questions with nothing but emoji in them are no longer taken for the same one.
- A reply that was slow to send no longer stays in its box when you open the PR again.

</details>

## 2.11.2 (2026-12-30)

We fixed most of what stopped working with Paseo 0.23.

- **New and the Assistant:** starting work from New no longer fails with "Nothing was created", the Assistant comes back by itself, and the archive review archives what you pick.
- **Recover:** it starts again. Paseo 0.23 doesn't hand out an agent's MCP servers, so the recovery agent works without the ones your main agent has.
- **Not fixed yet:** on Paseo 0.23, Follow-up can't read a chat that isn't open in Paseo, so its summary, link titles and the archive review can miss what was said there. 2.12.0 fixes that.

## 2.11.1 (2026-12-28)

We fixed signing in to GitHub, pull requests that were missing from Needs your review, and a few small things.

- **Pull requests:** a colleague's pull request that asks for your review is always under Needs your review, also when you already reviewed the ones below it in its stack.
- **GitHub sign-in:** Settings no longer says GitHub refused your login when the GitHub CLI can't hand it over for a moment. The one-time code shows with GitHub CLI 2.101 and newer too.
- **Slack and Telegram:** who your lines answer is now set only in Settings → Agents, and the one-time code shows only there. Agents can no longer set it for you.
- **Deploys:** a task that waits for a deploy now comes due even when its workspace is resting.
- **Limits:** when an account's limit gives no reset time, Settings says when Follow-up checks again, instead of when the work continues.
- **Phone:** the X of an image you open full screen sits below the status bar, so you can tap it.

## 2.11.0 (2026-12-27)

We made Follow-up easier to set up and faster with lots of workspaces, and fixed lots of small things.

- **Setup:** connect Slack, Telegram, Linear, your calendar and GitHub from Settings, step by step.
- **Assistant:** everything you write on Slack or Telegram now goes to your Assistant. It asks the right agent and answers you in its own words.
- **Needs you:** reply to any item or card, even with only an image. When an agent's conversation is full, **Compact and continue** gets it going again.
- **Workspaces:** ask any agent for a separate workspace and it starts one in a single step. A weekly archive review, off by default, shows which finished ones are safe to archive.
- **Pull requests:** add a stack to a merge queue that uses a label. A failed check no longer hides behind a passing one with the same name.
- **Updates:** if you installed from Paseo's plugin list, you now only get versions it has reviewed. Updating from inside 2.10 or older still moves your copy to npm once; **Reviewed versions only** in Settings → General brings it back.

<details><summary>All 104 changes since 2.10.3</summary>

### Home and Needs you

- The servers you connected to Pi (1.0.4 or later) can be sources too. Claude Code now reads your sources itself, so a morning's reads use no model there either.
- The new workspace is followed from the start, its goal is what you asked for, and you can undo it for 10 minutes. It works without a project and on your other hosts too.
- When an agent needs you to decide something you asked for on Slack or Telegram, your Assistant tells you in its own words instead of the agent posting there. Several at once come together, and what you settled in Paseo is left out.
- The Pull requests page can hide Paseo's sidebar while it's open: turn it on with the page's new Display button. Leaving the page brings the sidebar back.
- Reply to anything in Needs you and to any card an agent shows: secret requests, merges, permissions, old tasks. Your words go to the agent that asked, and the row stays until it's done.
- The Reply on any item in Needs you, or on a card, now sends an image on its own too.
- When you need to send or paste a text yourself, it now sits whole on the item in Needs you, with a **Copy text** button. On Telegram and Slack it comes as its own message.
- Needs you stays quiet when an agent on another host finishes routine work for its parent. You still see its requests and errors.
- A deploy check that can't work now names what is missing, on waiting tasks, to the agent that sets one, and in one Needs you row after three hours.
- Put your Slack chat with the Assistant on your Android phone's home screen: Settings → Agents → Slack → Details has the steps and the line to copy. The DM link there now opens the chat, not only Slack.
- Later in a right-click menu, and each choice in the Display menu, now opens beside the menu when you point at it, like other menus. Right, Left and the arrow keys work there too. On a phone nothing changes.
- On a big install, Home's live updates send only what changed, so much less data reaches the app.
- On a big install, Follow-up does less work behind every change: its sidebar number is counted once for a burst of changes, and dates and times are written faster.
- On the Pull requests page, ⌘F (Ctrl+F) opens the search, like `/`. Press it again to select what you typed.

### Questions and answers

- Ask your Assistant something only an agent knows and it now does the talking: the answer goes to the Assistant, which tells you what matters in its own words, where you asked. Slack, Telegram and its chat work the same.
- Ask any agent for a separate workspace and it starts one in a single step, with its own agent and your words exactly as you wrote them. The chat shows a card with Open.
- Connect Linear, Slack and your calendar from one card, in Settings → Sources or the Assistant. With Claude, Connect opens claude.ai and the card turns green by itself once Follow-up can read the tool.
- When your Assistant can't answer on Slack or Telegram (out of usage, stopped, busy or off), Follow-up tells you there why and until when, keeps your message, and it gets answered once the Assistant is back.
- On Slack and Telegram, a decision your Assistant puts to you has a button per option under its message. Press one and it's recorded; the message says what you chose.
- Connect Linear for all your agents, not only Claude: the card can connect it through the MCP Proxy plugin. Sign in from a Paseo browser tab or your usual browser, and it turns green by itself.
- Weekly archive review, off by default (Settings → Following): AI reads your finished workspaces, and one card shows which are safe to archive, which have loose ends and which it can't prove. Only what you pick is archived.
- The Morning brief and AI priority now include your issues from every Linear server you have connected, not only the first one found. If one can't be read, its issues stay and the others still refresh.
- On Slack and Telegram, when your Assistant is still out after ten minutes, an agent's answer or decision comes to you directly, marked as such. Your Assistant is told, so you don't get it twice.
- Follow-up takes your time zone from the device you use, not from any browser that opens Paseo, so the morning brief and "tonight" stay on your clock.
- When an agent's conversation is full, its card now offers Compact and continue instead of a Retry that fails again. Messages it couldn't read are then sent again.
- Send again on an answer that Progress still shows open now sends its picture too, not only the words.
- "You replied" stays after a reload on every row and card, and an image in a Reply is checked against the agent that will read it.
- With more than one person paired on Telegram, an answer or a decision now goes to the person who asked, not to whoever wrote last. One whose send failed is tried again, and none arrives twice.
- Opening the app reads less: release notes load when you open them, and your questions and the Pull requests count are read once.

### Repairs and PRs

- A copy of Follow-up from npm can switch to **Reviewed versions only** in Settings → General. Nothing is downgraded: the next reviewed version that's newer than yours comes from Paseo's plugin list.
- Installed from Paseo's plugin list? Follow-up now gets only versions that list has reviewed; for betas, use **Move to npm** in Settings → General. Updating from inside 2.10 or older still moves that copy to npm once.
- You can now sign in to GitHub from Settings → Pull requests: press Sign in, enter the one-time code on GitHub, and your pull requests are read right away. It also tells you when a login ran out.
- Repositories that merge by a label: add a stack to the merge queue from the Pull requests page, see where it stands, and take it out again. Follow-up finds the label from what landed before, or you set it in Settings.
- PRs in a label merge queue update within about 15 seconds while you look or an agent waits. `wait_for_checks` tells the agent when its PR merged, left the queue, can't merge or only needs an approval.
- Set the merge queue's Needs a person label in Settings, and an agent gets the reason and next step when a PR can't merge. If that doesn't fix it, the PR comes back to you in red. You can also fast-track a stack by label.
- More merge queues work: one where every PR of a stack needs the label, and one you join another way, where a ready PR shows what the queue's check says. Set either in Settings, Pull requests.
- With Auto-send on, repairs for a PR go to the agent that opened it for its task, wherever it runs. The main agent gets only what that agent's one try left open.
- You can now set up Slack from Settings: one button opens Slack with your own app filled in, two boxes check its tokens as you paste them, and a one-time code connects you.
- You can now set up Telegram from Settings: one button opens BotFather, one box checks your bot's token as you paste it, and pressing Start in its chat connects you.
- The weekly archive review now notices a new file inside a folder git ignores, and keeps that workspace. A folder too big to check is named on its row, so you decide.
- If Follow-up restarts while the weekly archive review is archiving a workspace you picked, that workspace now stays, as its row says, instead of sometimes being archived anyway.
- Your main agent now hears about every merged PR in its next turn, without being woken for it. An agent that already heard a PR's checks passed isn't told again when it waits once more.
- With Follow-up on two machines, Open workspace on a PR's page always opens the workspace on its own machine, and the PR's actions go there too. Sometimes nothing happened.
- When an agent leaves a task to a person until another PR merges, the task now goes back to the agent once that PR merges or closes.
- New workspace view (beta): in All pull requests, merged and closed PRs outside a stack are now behind a toggle at the end of the list. Before, each kept its own row.

### Summary and Linked items

- Everything you write on Slack or Telegram now goes to the Assistant, in every thread. A reply to an agent's message brings that message along, so the Assistant knows what you mean and passes it on.
- Images you send or forward to the Assistant on Slack or Telegram now reach it as images. If one can't be fetched, you're told why.
- Slack setup now offers Follow-up's icon for the app you make, with links to the image and to the page in Slack that takes it.
- Works well with also offers MCP Proxy, by lerenn: one place to connect Linear, Slack and other tools for all your agents. It shows once Paseo's plugin list has a version that installs.
- With Follow-up on several hosts, Settings connects Telegram and Slack on the one your Assistant runs on, and names it. A connection another host already has keeps working and shows there too.

### Providers and helper agents

- The servers you connected to Codex can be sources too, also on a machine without Claude Code. Codex reads them itself, so a read uses no model.
- New in Settings → Agents: "Tell the main agent about task updates together", so finished and stuck work arrives as one message instead of many. It starts as a dry run that only logs what it would say.
- Agents on providers that take no system prompt, such as ACP agents, now get Follow-up's instructions with their first Follow-up tool result. Before, they only got them if they asked.

### Agents and tools

- Coordination tips now give a main agent one short how-to when it runs a second agent, instead of tips sized by its task count, and the busy-hour line names the agents that write most.
- Background AI work no longer waits because another account is near its limit. When its own is, it says which limit.

### Setup, Settings and updates

- An MCP endpoint's key now goes in a box in Settings: paste it and it's checked and saved, no key file to make first.

### Performance

- A reminder now reaches your agent on time while the machine is busy, as long as the agent is still open in Paseo. When the machine is very short on memory, or the agent was unloaded, it waits.
- Follow-up uses less CPU while idle.
- Opening a workspace on a big install takes less work while Follow-up catches up: a long run of changes now arrives together instead of one by one.
- Follow-up uses a little less memory while it starts.

### Phone

- Code blocks in Follow-up copy the way Paseo's own do: a small icon in the corner when you point at the block, always there on a phone.

### More

- A secret request shows its whole reason.
- Stopping an agent right after Follow-up sent it a message now pauses Follow-up in that workspace, like any other Stop.
- A decision sent to Telegram with more than ten pictures now names the cards whose pictures were left out.
- Buttons on a decision keep working when Follow-up couldn't save the message right after sending it.
- Compact again sends your waiting messages when it worked, even if the agent repeats an earlier “Compaction failed”.
- An agent whose message was refused is told so.
- If Claude Code can't list its servers, sources from Codex and Pi keep working, and the row says what went wrong.
- Two decisions that read alike, such as starting a workspace for each of two issues, both reach you now. Before, the second could disappear without a word.
- An agent you stopped stays stopped when an older turn's error arrives late, and a resent /command still runs as one.
- A big Follow-up list now opens from the copy your browser kept, instead of being read whole from your computer each time.

### Fixes

- Code blocks on cards now copy whole with one press. Selecting by hand no longer picks up the line numbers.
- An image on its own is now enough to send: answers, replies, notes, asks to the Assistant and new work no longer need words beside it. The answered card shows the picture you sent.
- A reminder you paste back to an agent no longer stops the check at the end of that turn.
- Setting up sources no longer adds servers to your agents or asks you to paste a sign-in address. The Assistant finds what your agents already have, tests it, and tells you where to connect the rest.
- An agent asked at the end of its turn to update Follow-up no longer gives up when it can't find Follow-up's tools: the check says where they are, and another way when they really are missing.
- A failed check is no longer hidden when another workflow has a passing job with the same name. Follow-up could say all checks passed on such a PR.
- A `/compact` you type that works no longer shows as the agent finishing with an old “Compaction failed” as its reply.
- Home no longer says "1 running" for a few seconds on an agent that has just finished or failed.
- After a Follow-up update, agents in the middle of a turn are no longer told that Follow-up's tools stopped working when they still do (Paseo 0.17.5 and newer).
- Giving your Telegram bot a new token no longer loses a message that was still waiting, and disconnecting Slack while its tokens are being checked now keeps it disconnected.
- Follow-up no longer keeps finished PRs, merge requests and workspaces in memory until it restarts.
- When an agent runs `codex exec` or `claude -p` itself, the answer no longer comes back empty: Follow-up's instructions stay with the agent.
- On agents without Follow-up's hook, writing to the agent just as it finishes no longer makes Follow-up skip its reminders at the end of that next turn.
- A long reply from one source no longer uses up the hourly AI budget. A source that waits for room says when it goes on, then does, instead of reading as failed.
- With Follow-up on several hosts, a project's tracking, base branch and team rule are no longer cleared on your other hosts when one host can't read its projects. Settings sync also no longer waits for a slow Paseo.
- Closing setup on one machine no longer puts away an unfinished setup on another machine you use with the same app.
- The Slack and Telegram lines no longer get stuck when an answer from Slack or Telegram stops halfway, and turning Slack off stops a voice clip that was still being transcribed.
- A pull request's image that stops loading halfway now gives up after 15 seconds, and an answer from npm that stops halfway no longer holds up the update check.
- "Wake a task's owner when nothing moves it" no longer counts tasks that wait for a review or a chosen date, and also covers agents that go idle without a word or lose a background job. It is still a dry run.
- A turn that goes on is no longer shown as failed. When a message was stopped before it ran, Needs you shows it with Resend.
- Replies you send from Follow-up no longer stop the agent's running turn.
- Compact and continue no longer gets stuck when a waiting message is very long.
- A change saved just before Paseo stops unexpectedly is no longer lost when an agent or the app asks Follow-up something as it starts again.
- An agent started by another agent is now linked to the task its brief names, and can register that task's PRs itself. The main agent no longer has to do it for them.
- If a second Follow-up starts on a data folder that is already in use, running agents are no longer told that their Follow-up tools stopped working.
- Agents that get Follow-up's instructions in a chat message no longer get the same message again after every plugin reload or update.
- When GitHub no longer finds a pull request, Follow-up keeps saying when it last checked it, instead of only for a moment after each try.
- An update that went in while Paseo's connection dropped is no longer shown as failed. Follow-up checks which version runs, watches it as usual and goes back to the old one if it doesn't work.
- A bug report now says why the last update failed.
- What an agent changes, such as a task's status or a new question, no longer waits for a running refresh to finish before it shows. That could take 10 seconds or more.
- With lots of workspaces, a change in one no longer makes Home work out all the others again.
- On a workspace with many agents, one agent starting or stopping no longer sends every agent's state to the app again: lighter on slow connections.
- Follow-up's sidebar row, and What's new while it's open, no longer redraw on every update, only when the count moves.

</details>

## 2.10.3 (2026-12-24)

We fixed Linear issues that went missing after Linear changed its tools, and workspaces missed while Paseo starts.

- Your Linear issues are back. Linear renamed its tools, so Follow-up said Linear wasn't connected. It now reads both the new tools and the old ones.
- Workspaces you open while Paseo is still starting are followed once it is up. Before, the ones opened in its first seconds could be left out.

<details><summary>All 3 changes since 2.10.2</summary>

### Summary and Linked items

- Your Linear issues are back. Linear renamed its MCP tools, so Follow-up said Linear wasn't connected. It now reads both the new tools and the old ones.
- When a connected tool changes in a way Follow-up doesn't know, New says so instead of "isn't connected".

### Agents and tools

- Workspaces you open while Paseo is still starting are followed once it is up. Before, the ones opened in its first seconds could be left out.

</details>

## 2.10.2 (2026-12-24)

We fixed how updates and What's new behave, setup on phones, and messages you forward to the Assistant.

- Follow-up now tells you about a new version and waits for you to install it, unless you turn on Install automatically. A choice you already saved stays.
- What's new stays closed after you close it, also when Follow-up runs on two machines with different versions.
- In a phone browser, setup opened again from Settings now appears instead of closing by itself.
- A message you forward to the Assistant on Slack or Telegram arrives whole, with who wrote it, and never counts as your answer. If an image or file can't be delivered, you're told.
- The Assistant can start a workspace right after you approve it on its card.
- Archiving a workspace closes its open questions, and Later in Catch up holds for a merge the workspace is waiting on.

<details><summary>All 10 changes since 2.10.1</summary>

### Home and Needs you

- Later in Catch up now holds for a merge or anything else the workspace itself is waiting on. The card used to come back on the next refresh.
- Installing Follow-up from a source folder works again on Paseo 0.21.5 and later. Paseo used to refuse to build it.

### Questions and answers

- Archiving a workspace now closes its open questions, and unarchiving opens them again. An answer to one still on screen says the workspace was archived instead of only "not sent".
- A message you forward to the Assistant on Slack or Telegram now arrives whole, with who wrote it, and never counts as your answer or approval. If an image or file can't be delivered, you're told.

### Setup, Settings and updates

- Follow-up now tells you about a new version and waits for you to install it. It installs updates on its own only if you turn on Install automatically, in setup or Settings → General. A choice you already saved stays.

### Fixes

- An agent whose role or PR workflow changed just before a Follow-up update now gets its new instructions. Before, they could be marked as delivered without reaching it.
- The Assistant can start a workspace right after you approve it on its card. It no longer says you didn't ask for it.
- In a phone browser, setup opened again from Settings now appears instead of closing by itself, and What's new is no longer marked as read before you see it.
- The version beside **Home** no longer sometimes sits lower than the title on a busy computer.
- What's new no longer comes back after you close it when Follow-up runs on two machines with different versions. Once closed, it stays closed on that device.

</details>

## 2.10.1 (2026-12-23)

We fixed the things people hit in 2.10.0, mostly in pull requests, Needs you and AI jobs, plus many smaller things.

- A workspace shows its open PRs first, with merged and closed ones behind a toggle. After you merge a PR, its Merge button no longer comes back.
- Tasks that wait for a deploy now go after you merge from Follow-up. Older ones that were stuck may start right after this update.
- Dismissing one item on a Needs you card in a chat keeps the others. A card you answer with Done has one Reply; its Add note link did nothing, so it's gone.
- Summaries, AI priority and sources now run on models from Pi extensions and your own endpoints. When a source's tools need an ID from another of its tools, Follow-up looks it up, or says what's missing.
- Helper agents on providers other than Claude Code and Codex now start in a mode that asks for permission, where the provider has one, unless you chose full permissions. They wait until you answer.
- AI jobs on Codex now run without any tools, web search included. If your Codex can't turn them all off, the job stops and asks you to update it.

<details><summary>All 26 changes since 2.10.0</summary>

### Home and Needs you

- When an item in Needs you names a pull request or an issue by its number, the number is now a link, also when the agent didn't link it. Links the text doesn't name show under it.
- When an agent renames a task that waits on you, its card in Needs you takes the new title, and an ask you already answered isn't asked again.
- AI jobs on Codex now run with none of its tools, web search included. If your Codex version can't turn them all off, the job stops and tells you to update Codex.

### Repairs and PRs

- An agent waiting on checks is now told when Follow-up can't read the PR, instead of waiting for hours.
- A workspace's Pull requests section shows open PRs first. Merged and closed ones are always behind a toggle, which says how many aren't deployed yet.
- After a merge from Follow-up, tasks that wait for the deploy now go. Before, Follow-up never read the merge commit of a PR it merged itself, so its deploy stayed unknown and those tasks waited forever.

### The Assistant and AI priority

- Summaries, AI priority and sources now run on any Claude, Codex or Pi model you can pick, including your own endpoint's or a Pi extension's. If a model can't run, the message names it and says where to change it.

### Agents and tools

- A main agent's message count now includes reports that arrive while it is working, so the advice to split up its work appears when it is really busy.
- A source whose tools need an ID from another of its tools, as Jira's do, can now be turned on: Follow-up looks the ID up. When it can't, the source's row says what is missing.
- Follow-up's background process uses about 10 MB less memory.

### Setup, Settings and updates

- The "still needed?" row comes back at once when you press Show now in Settings, and a hide or show reaches your other hosts right away.
- Settings → Sources: workdays you pick while a new time zone is still saving stay the days you picked.

### More

- The Assistant, and a workspace's other agents, can ask you for a key or token. The field shows where they ask, and the value goes straight to a file, never into their chat.
- A settled line shows a pull request as a short link instead of its full address.

### Fixes

- An agent can no longer ask you about something you can't see, like "the card above" or "the text in chat". What it's about is linked right on the item in Needs you.
- Dismissing or answering one item on a Needs you card in a chat no longer hides the others. The open ones stay, and each settled one becomes a short line in its place.
- PRs with more than 100 checks are read in full: agents hear when the checks finish, and these PRs no longer use up your GitHub limit, even after they merge.
- "All checks passed" no longer comes from an old read when GitHub can't be read, and waiting on a reopened PR no longer answers that it's closed.
- A card you answer with Done now shows Done and one Reply. Its Add note link did nothing when pressed, so it's gone; Reply opens a field for anything more than "done".
- Helper agents on providers other than Claude Code and Codex no longer start with full permissions unless you chose that. They use a mode that still asks, and wait for you when they need permission.
- A late reminder no longer tells your agent that Follow-up was down when it wasn't. It says what held it up, like a machine short on memory, or gives no reason.
- On PRs with many checks, the PR panel no longer keeps saying a check is running after it finished, and Rerun says so when nothing could be rerun.
- On the Pull requests page, a PR with more than 50 checks now shows when a later one failed or is still running, instead of looking ready to merge.
- Reloading or updating Follow-up while it is still starting up no longer cuts it off before it saves its latest changes.
- After you merge a PR, its Merge button no longer comes back while GitHub catches up, on any screen or in another workspace.
- Merge on the Pull requests page now says what happened, and a PR that was already merged reads as merged, not failed.

</details>

## 2.10.0 (2026-12-22)

We made Follow-up snappier and easier to use: most clicks answer right away, finished work gets out of your way, and the Pull requests page is clearer. We also improved the Assistant and fixed lots of small things.

### Snappier

- Most settings, Keep, Drop, Mark important, Later, Done, Stop following and Archive show their result as you click, even on a slow connection. If a change fails, it goes back.
- Opening a workspace responds right away, and the Pull requests page opens on the list from your last visit.
- Press a button there while the list is still loading and it runs once the list is in. If that PR changed meanwhile, nothing happens and the page says so.

### Finished work leaves

- Once every PR is merged or closed, no agent is working, nothing waits on you and git has nothing unsaved, a workspace reads Finished and moves to Ready to archive.
- Archive N clears them all after one confirm. It wakes no agent and skips anything with unsaved work.
- Every other idle workspace says in one line what keeps it, like an open PR or 3 changed files.
- Tasks nobody touched for two weeks ask once, in one "still needed?" row: Keep or Drop each, or press × to hide the row for 2 weeks or stop it asking. Nothing is dropped without your answer.

![Home's Ready to archive list with three finished workspaces and one confirm that says what archiving them does](https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/46dd37963ead0350830bafc60edb775015220c65/docs/screenshots/follow-up-notes-2100-archive.png#900x563)

### Pull requests

- Group by stack now keeps your sections: a stack's PRs sit together, connected, inside each one. Every section shows what it's sorted by.
- On GitHub, each comment you leave on a description or an image is its own thread the author can resolve. Click a comment's quote to jump to what it's about.
- Copy an open PR's link with one button or ⌘⇧C (Ctrl+Shift+C). In a repository that ships through Graphite, it's the Graphite link.
- Copy stack gives you a list with links and line counts, ready to paste in Slack or Linear.

![The Pull requests page grouped by stack: a stack's pull requests connected inside Ready to merge, with a line saying one more is in Returned to you](https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/398b15a47e4c140fa74e6a5acb463ff77e38397c/docs/screenshots/follow-up-notes-2100-stacks.png#900x563)

![A comment on a pull request's description, shown under the words it quotes, with Reply and Resolve](https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/398b15a47e4c140fa74e6a5acb463ff77e38397c/docs/screenshots/follow-up-notes-2100-threads.png#900x563)

### Needs you

- One request is one item: when an agent and another plugin ask for the same thing, you see one card with the plugin's button on it.
- A decision card shows the pictures and links its agent attached, and no longer repeats its title as the question.
- When an agent needs a secret, you can paste it right on the card in its chat.

### The Assistant

- What it needs from you is listed at the top of its panel.
- Bigger jobs run in their own workspace, and it tells you when they finish.
- It answers simple status questions itself instead of asking an agent.
- Ask it something on Telegram and the answer comes back there, with buttons when it needs a decision. Agents can send you pictures there too.
- Beta: talk to it in a Slack DM, through your own Slack app. It's off until you turn it on in Settings → Agents → Slack.

### Smaller changes and fixes

- Pull requests: the page remembers where you drag its divider, a PR reviewed only by bots counts as having no reviewers, and GitLab's archived projects no longer show.
- Workspaces without a project are followed like any other, under No project.
- Text: everything an agent writes, and a PR's description and comments, follow Paseo's Content size. Long titles end at a whole word.
- Agents: one waiting for checks no longer hears "all checks passed" while a required check is missing, and the agent on a task can update it itself.
- Sources: signing in waits for you instead of expiring, and Slack's own MCP server works as a source.

<details><summary>All 96 changes since 2.9.2</summary>

### Home and Needs you

- Big jobs you give the Assistant now run in their own workspace, with a sidebar, tasks and cards. It tells you where the work went, and again with a link when it finishes or needs you, wherever you asked.
- Finished work leaves Needs you on its own: once every PR merged or closed, no agent is working, nothing is waiting on you and git holds nothing unsaved, the workspace reads Finished and moves to Ready to archive.
- Workspaces that only ever held another plugin's helper agents now count as background workspaces: hidden from Home, the sidebar, counts and search unless Show background is on.
- Tasks nobody touched for two weeks ask you once, in one "Still needed?" row in Needs you: Keep or Drop each. None is dropped without your answer. Its × offers Hide for 2 weeks or Don't ask again, with Undo.
- Waiting tasks now say when nothing named will wake them, a task's set time goes to the agent that owns it, and a question you answer "later" comes back tomorrow or at the time you name. Settings has a switch.
- In a narrow Home pane, the Assistant's action items and sources row now fit: Open a workspace shortens to Open, and a source that needs you, such as a sign-in, always shows in full.
- Archiving a workspace takes it off Home and the sidebar at once, whether you archive from Follow-up or from Paseo. It comes back if the archive fails or you undo it.
- An answer option written with code, like `30_000` ms, now reads as code on Home's answer chips and in the card that shows a cut option whole, instead of showing its backticks.
- Done on an agent's card, the x and Not needed on a task now take the ask out of Needs you the moment you click, and bring it back if something fails.
- Answer chips on Home show an option's code and bold as they look in the question, not as raw backticks and asterisks.
- Opening settings from a page's gear or a settings search now stays on the setting while the rest of the page loads, instead of drifting off screen.
- Stop following now clears the workspace from Needs you: Follow-up's own PR flags on its agent (a merge conflict, red checks) leave with the following instead of staying for good.
- A Needs-you card for a blocked task shows the task's whole title, not one cut off mid-word.
- On the Pull requests page, actions on selected PRs start at once instead of waiting for a fresh GitHub search, and a row's final word ("Auto-merge on", "Reviewers asked") shows as soon as the write is done.
- Undo's take-backs (back to draft, auto-merge off, a review request taken back) now say what they're doing on the row while they run.
- Clicks that change a workspace (Mark important, Stop following, a switch) show up at once even while Follow-up is checking your PRs, instead of a few seconds later.
- Opening a workspace on Home, or tapping one on a phone, responds at once: the row and the pane's title show in the click's own frame, and the rest of the pane follows right after.
- Mark important, Later, Bring back, Make main agent, Resume, Pin, Unpin, rename and the Auto-send switch show their result the moment you click, even on a slow connection. If the change is refused, it goes back and a note says why.
- On Telegram, /send right after a voice note now sends as soon as the note is transcribed, instead of 30 seconds later.

### Questions and answers

- A question's background, its options and every other line an agent writes in Follow-up now follow Paseo's Content size, not only its formatted messages.
- The Assistant's asks are real questions: the top of its panel lists them, its row counts them, and an answer in the panel, the chat, Telegram or Slack settles them everywhere.
- Questions about pull requests that have since merged or closed stop asking.
- Tasks whose PRs all landed (merged, or released where you name a release) close by themselves after a settle time, unless an agent on them is still at work; a new PR or question reopens them. Starts in a dry run.
- Talk to the Assistant from a Slack DM: messages sent close together arrive as one, answers come back in the thread, and a reply in an agent's thread goes to that agent.
- Decisions asked while it handles a question from Slack come with a button per option, and the answer to a relayed question comes back to the thread it was asked in.
- The Assistant on Slack, a second line next to Telegram (off by default): your own Slack app over Socket Mode, so the machine needs no public address, answering only you in one workspace.
- Slack's own MCP server now works as your chat source: the brief reads your DMs and mentions through it, and Sources and Compass read conversations through it.
- Settings → Agents → Slack: turn the Slack line on, copy the app manifest, connect through the Assistant (the tokens go in as secrets, never typed into Settings), set the one member it answers, and copy the link that opens the DM.
- A decision an agent asks while handling your Telegram question arrives on Telegram with a button per option; tap one or reply with its letter.
- Answered or closed in Paseo, the Telegram message says so. Optional: send every open question to Telegram while you're on it (off by default).
- Agents can send you pictures on Telegram: one image, or an album of up to 10, with captions. A card's pictures can go too, and a decision about a card with pictures brings them along on Telegram, right above the question.
- Replies with another plugin's card (a chart, a form) now show the card in the Chat section, as in the agent's chat.
- An agent's answer to something you asked the Assistant comes back to where you asked it: the message the agent gets says how to answer, and the answer lands on Telegram or in Your questions.
- The Assistant answers status questions such as "are we ready for the release?" itself from what Follow-up already knows, and asks an agent only when its judgement is needed.
- A brief's links, a question's links and a removed linked item show their code and bold the same way.
- An agent asking again on the same blocked task updates its open card instead of adding a second one.
- Following several workspaces at once in Settings answers at once, and an Auto-send choice you make right after turning Follow on is kept.
- On a card with several questions, a question you answer on its own now leaves the card at once, and the count reads what is left.
- A question you ask on Telegram gets its answer on Telegram, however the agent answers it, and you can reply to that message to continue with the agent.
- If an agent hasn't answered after 10 minutes, Telegram gets one short status, and the answer still follows.

### Repairs and PRs

- Copy stack now copies a pasteable list: one linked line per PR with its line counts, which pastes as links in Slack and Linear.
- Forgejo pull requests show their real status, reviews and Forgejo Actions checks when the paseo-forgejo plugin is installed, instead of "checks unknown".
- On GitHub, each comment on a PR's description or image is now its own thread the author can resolve, shown back in place in the description.
- On the Pull requests page, ⌘⇧C (Ctrl+Shift+C) copies the open PR's link.
- In a repository that ships through Graphite, Copy Graphite link copies the PR's Graphite page, and Copy GitHub link sits in the PR's menu.
- A pull request's description, reviews and comments now read at regular text size, and follow Paseo's Content size setting.
- Workspaces without a project are now followed like any other: agents can enroll and register PRs in them, and lists show them under No project.
- The Pull requests page remembers where you drag the divider between the list and the open PR, after a reload, an update and on your other devices.
- A pull request reviewed only by bots or by its own author now counts as having no reviewers, so Add reviewers works on it and it shows under No reviewers yet.
- Following a workspace again brings back its merge conflict, failed checks or review threads when they still hold, instead of staying quiet until the PR changes.
- On the Pull requests page, a button pressed while the list is still updating now runs when the update lands, unless that PR changed; then it says so and does nothing.

### Summary and Linked items

- Voice clips sent to the Slack line are transcribed with your dictation engine and reach the Assistant like typed messages. Clips from Slack's phone apps (AAC) need ffmpeg on the host; Settings shows whether it's there.

### Providers and helper agents

- The main agent hears tasks nothing moves in one list, at most hourly and each once; tasks still being worked on stay quiet. Off: Settings → Agents → One list of tasks nothing moves.
- When nothing moves a task for a while, the agent above it can hear it once, then the next one up. It starts as a dry run that only logs. Off: Settings → Agents → Wake a task's owner when nothing moves it.

### Agents and tools

- The main agent now hears how many tasks its coordinators finished since its last turn, each once, with no extra turn and no backlog at install. Off with One list of tasks nothing moves.
- An agent working on a task, and any agent it started, can now update that task's status and evidence on its own, without going through the main agent.
- Follow-up now logs requests to the main agent that end their turn with no task, to judge a reminder before agents ever hear it. Settings has a switch.

### Setup, Settings and updates

- Settings switches and choices change the moment you click them, even on a slow connection, and stay usable while they save. "Change N followed" saves in one go.
- The Pull requests page opens on the list from your last visit at once, and updates it in place.
- Settings → Sources and Shipping PRs: switches and choices change the moment you click them and stay usable while they save. Two quick changes in a row now both stick.

### Performance

- The Follow-up page downloads about 12 KB less, so it opens a little faster.
- Follow-up starts with less memory: its worker cleans up once after loading, so its start-up peak is about 60 MB lower.
- Follow-up keeps about 1 MB less in memory when you have many workspaces.
- Summaries reuse the agent list Follow-up already has where possible, instead of asking Paseo for it each time.

### Phone

- On a phone, pressing a comment's quote scrolls the Pull requests pane to its place in the description and outlines the comment.
- On a phone with the keyboard up, the / list on a workspace's reply box opens above the box again, instead of under the keyboard.

### More

- A pull request's page now copies its link in one press, beside the button that opens it in your browser.
- Ready to archive has Archive N: one confirm archives them all through Paseo, without waking any agent, and skips any with unsaved work.
- Every other idle workspace says in one line what keeps it, like an open pull request or "3 changed files".
- Pressing a comment's quote takes you to that text or image in the description and marks it.
- Pull requests: Group by stack now keeps your sections. Inside each one, a stack's pull requests sit together, connected, where its most urgent one sorts; the stack cards are gone.
- Every section shows what it is sorted by, and a stack split over two sections says where its other pull requests are.
- Follow-up now tracks pull requests in local workspaces started by an agent on another Paseo host.
- The Assistant's panel says "Finished" once for a workspace that finished today, then what its agent said.
- The workspace view's list width now follows you to your other devices too.
- Signing in to a source from Follow-up now waits for you to paste the address back instead of expiring first.
- Testing a source you signed in to from Claude Code works without signing in again, and a failed read says why.
- Icons and short buttons show their name when you rest the pointer on them, in the desktop app too.
- Telegram redaction rules now match the text you read, so an id written with HTML entities or split by bold or italic markup is still redacted.
- Titles, names and labels that are too long now end at a whole word with "…" everywhere, so a shortened one never reads as complete.
- Stop following takes the workspace's row and Follow-up's flags on its agents off the list right away.

### Fixes

- Cmd+Shift+C (Ctrl+Shift+C) on the Pull requests page now shows a short toast saying which link it copied.
- The Pull requests page no longer lists open GitLab merge requests from archived projects, which you could never act on or clear.
- With more than one host, archiving a workspace from Paseo takes it off Follow-up's lists at once, and an archived workspace no longer flashes back before its agents leave the list.
- A picture or link an agent attaches to a decision now shows on its card, on your phone too, instead of only the options.
- When an agent asks you for a secret, the Needs-you card in its chat now shows the secret's field and Write, the same as the sidebar, so you can give it right there.
- A Needs-you card about something other than a PR, such as renewing a login, no longer shows "Rerun failed checks".
- An agent waiting for checks no longer hears "all checks passed" while a required check was cancelled or never reported. It hears how many passed and which required check is missing.
- Taking PRs out of a workspace no longer refuses because of a task that's already done or not needed, and no longer reports an error after it worked. The exclusion keeps the stack name you gave.
- At a larger Interface size, a narrow Home row no longer draws "+N" over its time, and a red chip is never cut to a sliver.
- One request is one item in Needs you. When another plugin asks for the same thing an agent's blocked task asks (a sign-in, say), the task's card shows the plugin's button and the plugin's row no longer sits beside it.
- A question card no longer repeats its title as its body: a short decision reads once, then its context and options.
- An answered card with one question no longer shows it again under the title when an agent gave it a title that says the same in other capitals or without the question mark.
- An agent can no longer register a PR in a repository that doesn't exist, such as a mistyped org; it's told the slug to check.
- An agent can now take out one wrongly registered PR, with a reason, without editing files.
- A source that only Codex lists no longer blocks connecting a Claude source with the same name.

</details>

## 2.9.2 (2026-12-21)

Two fixes for 2.9.1.

- Follow-up connects again to a Paseo on this machine that has a password set (Paseo 0.22 and later). There's nothing to configure.
- A Home row no longer flickers between its PR chip and "+1" when the chip only just fits.

<details><summary>All 2 changes since 2.9.1</summary>

### Home and Needs you

- Follow-up connects again to a local Paseo that has a password set, on Paseo 0.22 and later, with nothing to configure. A Paseo it reaches through `PASEO_DAEMON_URL` on another machine still needs `PASEO_PASSWORD`.

### Fixes

- A Home row no longer flickers between its PR chip and "+1" when the chip only just fits.

</details>

## 2.9.1 (2026-12-20)

Five fixes for 2.9.0.

- Follow-up's sidebar is one row by default, with buttons for Catch up, Dispatch, Pull requests and Settings. If you had turned One row off, turn it off once more in Settings → Chats & display.
- With one row, a count sits at its button's corner and no longer covers the icon.
- A PR link's hover preview opens right against the link, so the pointer reaches it without crossing a gap.
- Open in terminal makes sure the tab it typed into is the one in front, and says so when it can't.
- Installing or updating Follow-up gets the exact, checked versions of the voice note decoder it was tested with.

<details><summary>All 5 changes since 2.9.0</summary>

### Home and Needs you

- Follow-up's sidebar is now one row by default, with buttons for Catch up, Dispatch, Pull requests and Settings. If you had turned One row off, turn it off once more in Settings → Chats & display; it stays off after that.

### Repairs and PRs

- Open in terminal now checks that the tab it typed the command into is the one in front, brings it forward if another terminal tab stayed in front, and says so plainly when it can't.
- A PR link's hover preview now opens right under the link (above it near the bottom of the window), so the pointer reaches it without crossing a gap.

### Setup, Settings and updates

- Installing or updating Follow-up now gets the exact, integrity-checked versions of the voice note decoder it was tested with, never newer ones picked at install time.

### Fixes

- With one sidebar row, a count no longer covers its button's icon: it sits at the icon's corner, so Pull requests and Catch up stay recognisable with any number.

</details>

## 2.9.0 (2026-12-19)

Talk to the Assistant from Telegram, act on pull requests from anywhere, see what the Assistant's brief is built on, and run several hosts as one.

### Talk to the Assistant from Telegram

- Write to the Assistant from your phone through your own Telegram bot, by text or voice note. Voice notes become text on your machine.
- The Assistant answers in the same chat. Agents can message you there too, and your reply goes back to the one that asked.
- Connect a bot from a secret you attach, then pair with one tap on a link. The pairing code never reaches the Assistant.

### Pull requests, faster to act on

- Hover a PR link anywhere to preview it beside what you're reading: status, checks, reviews and description. Click opens it in Pull requests.
- Merge uses your repository's merge queue, on GitHub and Graphite: each PR shows its place, and the menu has Remove and Fast-track.
- Group the Pull requests page by stack: each stack is one card with its progress, what holds it and one Merge.
- Rerun failed checks from Home, the side panel, Needs you or the Pull requests page, GitLab pipelines too.

![A PR link in a workspace's chat with its preview open beside it: the PR's title, review status, checks, reviewers and description](https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/dbb37fe072a6a4f79e33ccb44132b194725b2a04/docs/screenshots/follow-up-notes-290-pr-preview.png#900x563)

### The Assistant shows its work

- Today's brief shows the sources it read as logos. One that failed or needs a sign-in shows red or amber, and a tap says how to fix it.
- Every item in the brief shows what it's based on, and one click opens it.
- The Assistant answers with live PR cards, and can read your sources through one MCP endpoint you set in Settings → Sources.

![Today's brief beside the Assistant's chat: the logos of the sources it read, and each item with the Slack message or Linear issue it's based on](https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/dbb37fe072a6a4f79e33ccb44132b194725b2a04/docs/screenshots/follow-up-notes-290-brief.png#900x563)

### Several hosts act as one

- Your settings are the same on every host: change one anywhere and the others follow.
- Settings → General starts with a Hosts card with each host's version, and Update all brings every host to the same one.
- There's one Assistant, on one host, so nothing runs twice. The Pull requests page lists every host's PRs once, and Dispatch has a Host row.

### Agents ask you properly

- Secrets go both ways: paste a key an agent asks for into Needs you and it only gets a file path, and a key an agent makes for you arrives on a card, hidden, never in the chat.
- A command an agent wants you to run has Copy and Open in terminal, which types it into a terminal tab for you to check.
- Needs you shows each ask as its own item, and what you pick or type on a question card stays there when the agent asks again.
- Follow-up's pill shows every agent under a chat, at every depth, with a line on what each one is doing.
- A turn stopped by a usage limit waits quietly with its reset time instead of asking for you.

### Follow-up activity

- One page for what Follow-up does on its own: whether it's healthy, what runs and when, what it did and what it cost. Activity on Home opens it.
- It counts every GitHub request Follow-up makes. When a limit runs low your clicks go first, and a read whose answer didn't change costs nothing.

![The Follow-up activity page: whether Follow-up is healthy, what runs and when, and what it did](https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/dbb37fe072a6a4f79e33ccb44132b194725b2a04/docs/screenshots/follow-up-notes-290-activity.png#900x563)

### Works well with

- Setup ends with an optional Works well with step, also in Settings → General: Navigator and Smart Session, what each adds, and Install.
- With the Dictation plugin, Follow-up's text boxes get a mic. It's local, shows your words as you speak, and keeps the recording if anything fails.

![Setup's Works well with step: Navigator and Smart Session, what each adds next to Follow-up, with Install](https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/dbb37fe072a6a4f79e33ccb44132b194725b2a04/docs/screenshots/follow-up-notes-290-works-well.png#900x563)

![An answer box recording with the Dictation plugin, the words showing as they're spoken](https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/7ee2991da03eaba28c7f5b0386a118fa1826ea4b/docs/screenshots/follow-up-notes-290-dictation.png#900x563)

### Your sidebar, and faster on a phone

- Follow-up can take one sidebar row instead of four, with buttons that keep their counts. Turn on One row in Settings → Chats & display.
- On Paseo 0.21, Use Follow-up's view makes Follow-up the whole sidebar in one click, and its text follows Paseo's text sizes.
- The sidebar shows your last workspaces the moment Paseo opens, and Follow-up starts sooner, on a phone most of all.

![Paseo's sidebar with Follow-up as one row on top, its Catch up, Dispatch, Pull requests and Settings buttons beside it, next to Home](https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/dbb37fe072a6a4f79e33ccb44132b194725b2a04/docs/screenshots/follow-up-notes-290-one-row.png#900x563)

### Smaller changes and fixes

- Pull requests: a PR opens at once, before the list loads; drafts sit in Drafts; the page remembers your repository, tab and sort on every device; a cancelled check no longer reads as failed.
- Handing work between agents: a new agent is linked to the task it was handed, a quiet one is reminded to report, and a coordinator's PRs send their failures to it.
- Updates: installed from Paseo's plugin list, Follow-up now updates itself there too, with the Beta channel and rollback.
- Needs you and chats: Catch up says when your note was sent, a pick sent from the message box shows on its card, and workspace labels sit in its header.
- Everywhere: every button's hint shows on hover or long-press, and loading shows placeholders shaped like the content.

Secret requests take their idea from the [Blind Secrets](https://paseo.sh/plugins/grigoreo-fox/blind-secrets) plugin.

<details><summary>All 164 changes since 2.8.1</summary>

### Home and Needs you

- On a Paseo that allows it, Follow-up's agents pill can stand in for Paseo's subagents pill: pick it in Paseo's Settings → Chat.
- A plugin's Needs-you button can open a link or take one input.
- Follow-up can take one sidebar row instead of four: Follow-up's row, with buttons for Catch up, Dispatch, Pull requests and Settings that keep their counts. Turn on One row in Settings → Chats & display → In the sidebar.
- Triage a repository's issues from the Pull requests page: an Issues tab with one key per decision (yours, duplicate, not planned, done, hand to an agent), each with Undo.
- Loading states across Follow-up (Home, Catch up, Dispatch, Activity, Settings, the workspace panel) now show soft placeholders shaped like the content, or a spinner, instead of "Loading…" text.
- Follow-up activity is one page for what Follow-up does on its own: whether it is healthy, what runs and when, what it did and what it cost. It replaces the usage page and the log. Open it from Activity on Home.
- When something fails or waits, Home's Activity button shows a dot, and "Why", "See GitHub use", "History" and "Details" links lead to the cause.
- When an agent asks you to run a command, Needs you shows the whole command with Copy and Open in terminal, which types it into a terminal tab named after the command in that workspace for you to check and run.
- Rerun failed checks from Follow-up: on a pull request in Home and the side panel, on the Needs you card about it, and on the Pull requests page (one pull request or a selection). Agents can do it too.
- Agents can ask you for a secret, like an API key, instead of asking in chat: paste it into its row in Needs you and it is saved to a file on the agent's machine. The agent only gets the path.
- Dispatch's project choices and Catch up's cards show each project's own icon, the one Paseo's sidebar shows.
- An agent can put Paseo's own sidebar back, as well as switch to Follow-up's view.
- When an agent opens without Follow-up's tools, Home shows a notice and that agent's chat a card saying why and how to fix it, once.
- Catch up has its own icon: a card with the next one tilted behind it, in the sidebar, on Home's Catch up button and in the command menu.
- On a phone, a note you're dictating keeps its full height, Dispatch's buttons clear the home bar, and Report an issue keeps what you type in view.
- Needs you shows each ask as its own item: a question's card shows only that question, never another ask's words beside it.
- On a phone, a PR waiting on others offers Auto-merge in its row menu.
- A turn stopped by a Claude or Codex usage limit now waits under Waiting on others with its reset time, instead of a Needs you and Catch up card. Without Smart Session's Pause at the limit, a single quiet line points to it.
- On Paseo 0.21 and later, Follow-up asks Paseo how each new agent session takes its instructions, instead of guessing from the agent's provider.
- Follow-up's text now follows Paseo's interface size (Settings → Appearance), so a larger size makes Follow-up larger too. Needs Paseo 0.21 or later.
- The Pull requests page remembers what you set: its repository and List or Stats tab, PR stats' period and sort, and the activity page's period, across reloads, updates and your other devices.
- With your list grouped by project, each project's header shows the project's icon from Paseo's sidebar. Needs Paseo 0.21 or later.
- In dark mode on Paseo 0.21, the lines between pull requests and in Home, Catch up and chat lists are quiet again instead of near-white.
- Past eight repositories, the Pull requests page's repository menu has a search field: type part of a name, then pick with the arrows and Enter. Dispatch's project and model lists search the same way.
- On Paseo 0.21 and later, setup and Settings make Follow-up the whole sidebar in one click with Use Follow-up's view, and an agent can do it for you when you ask.
- Follow-up opens faster on a phone: the workspace list it downloads leaves out finished history (merged PRs, settled repairs, answered questions), less than half what it was. The workspace view, Activity and search still read all of it.
- The sidebar shows your last workspaces the moment Paseo opens, on your phone too, then updates them as fresh data arrives. Before, a phone or a new browser tab started with an empty sidebar until the host answered.
- On a phone, the sidebar appears a little sooner after Paseo opens: the first frame draws only the rows that fit on screen.
- Opening Paseo is lighter on a busy host: the Follow-up pill now sets itself up only for the chats on screen.
- Catch up says what you sent: a note or a More context ask shows Queued, then Sent with its time, under the card and in More context.
- A note from Catch up goes straight to the agent that owns the card.
- Agent messages, briefs and cards in Follow-up now follow Paseo's Content size, and code follows Code size, as in Paseo's own chat.
- An agent that makes a password or key for you can hand it over on a card: it shows hidden, with an eye to reveal it and Copy, and never passes through the chat.

### Questions and answers

- The Assistant answers with live PR cards.
- Today's brief shows the sources it was built from as logos on its date line. A source that failed or needs a sign-in shows in red or amber, and tapping it says why and how to fix it.
- Every item in the brief shows what it is based on (the issue, pull request or message, and when), and one click opens it.
- With the Dictation plugin installed, Follow-up's text boxes get a mic: answers, notes, replies, Ask, Dispatch and more. It's local, shows your words as you speak, and keeps the recording if transcribing fails.
- Source discovery now finds your Pi MCP servers and only asks the coding agents you have turned on in Paseo. Pi's servers are listed with a note on why the brief can't read them yet.
- With several hosts, Read, Reply, Make a task and Ask again on another host's answer, and every other action on its row, now act on that host instead of failing with "No question".

### Repairs and PRs

- Drafts show only in the Pull requests page's Drafts section and wear GitHub's draft icon and a muted "Draft" everywhere; hovering a row's status icon now says what it is, like "Checks: 11 passed".
- Repeated GitHub reads ask whether anything changed, and an unchanged answer costs nothing.
- The Pull requests page can add a failing optional check to a tracked pull request's repairs, like the workspace view.
- The Pull requests page can group by stack: each stack is one card with its progress, what holds it and one Merge, the next PR to merge at the bottom and merged ones folded away.
- Agents can say which files a task edits. Tasks touching the same files count as one when Follow-up suggests how to split work, and a file in several open PRs shows in Agent's tasks ("AGENTS.md is in 4 open PRs").
- When the main agent hands a task to a coordinator, that coordinator's PRs send their failing checks and fixes to the coordinator, and the main agent gets one short line on which are green or failing.
- With Follow-up on two hosts, the Pull requests page lists every host's PRs once, and Send fix, Add to repairs and Open workspace go to the host whose workspace tracks the PR.
- Follow-up counts every GitHub request it makes, by what made it, and warns when one of its reads uses more than a fifth of an hourly limit. Agents' own gh commands are counted too, by name only.
- When a GitHub limit runs low, your clicks go first, then agents' tools, and background reads wait.
- Rerun failed checks works on GitLab merge requests too: it retries the merge request's latest pipeline.
- A new agent whose first message names one of your open tasks is linked to it: the task lists the agent, and the agent can register its own PRs and update that task. Turn it off in Settings → Agents → Hand-offs link their task.
- Merge uses your repository's merge queue: "Add to merge queue" on Graphite (its label) and GitHub, queue state on every PR ("Queued, 3rd", "Removed from queue"), Remove and Fast-track in the menu, and a per-repo override.
- The Pull requests page's pane has the PR's ⋯ menu in its header, on a phone too, so Copy link, Mark as draft, the merge queue and the other row actions are there while the PR is open.
- Picking reviewers starts with the people Follow-up suggests (the ones last asked on that repository) when nothing is saved, on the Pull requests page and in a workspace's PR sheet alike.
- The pane's waiting line names the ask about that PR when its workspace has one.
- Without grouping, every PR in a stack shows it at a glance: a rail joins it to the rest of its stack, and its place says which stack on hover.
- Settings → General → Developer can send Follow-up's reports to one of your workspaces on this machine instead of GitHub: each becomes a private task for its agent, and a repeat of the same bug adds to it.
- On a phone, a dictation bar's Done and Retry stay in view above a sheet's buttons, so you never scroll to stop a recording.
- Settings → PR statistics, its Turn on sheet and the reviewer lists now show placeholders shaped like what is loading, instead of a spinner or a "Loading…" line.
- A workspace with PRs in several repositories keeps each repository's own rules: the agent is told which ones it merges itself, and which workflow and review command each one uses.
- Pull requests: review bots' badges and buttons in comments now show, SVG badges included, inline at text height and still opening their links; an image that can't load shows its alt text instead of a broken icon.
- With Follow-up on two hosts or more there is one Assistant, on one host (its header names it); only that host writes today's message and runs Compass, AI priority and PR statistics, so nothing runs twice.
- Hover a PR link anywhere in Follow-up to preview the PR: its status, checks, reviews, description, conversation and files. Click it to open the PR in Pull requests; Cmd-click still opens GitHub.
- PR links in agent cards and linked items preview and open the PR too; the workspace's PR sheet has Open in Pull requests, and a PR's pane names its workspace's waiting item.
- Pull requests opens the PR you clicked at once, before the list loads, and a PR you previewed draws instantly. Loading shows skeletons and spinners, never static text, and a failed read offers Retry.
- A PR's Stack section on the Pull requests page folds its merged PRs into one "4 merged" row where they sit; press it to show them, press again to fold.
- A PR link's hover preview now opens beside the chat or panel the link sits in when there's room, instead of covering what you're reading; it opens below or above as before when the side has less room.

### The Assistant and AI priority

- With an MCP endpoint set, the priority ranker, the Summary, Linked items and the Linear queue read through it too, and Settings counts their reads.
- AI priority reads back to the start of your last workday, so on a Monday it sees what people asked for on Friday, and it reads more of your Linear queue.
- When the Assistant asks you to do something, its pinned row on Home, in the sidebar and on phones now says "Asks you", as it already did for a decision.

### Providers and helper agents

- When an agent hands off a task and the agent doing it goes quiet, Follow-up reminds it to report and, after 30 minutes, tells the main agent; growing task lists get one tip on splitting the work (Settings → Agents → Coordination tips).
- Settings → Agents sets how long secrets you gave agents stay on disk: 30 days by default, and never past the workspace's archive.
- When an agent gets none of Follow-up's tools, it and Settings now say the real reason with its fix (Enable tools off, the provider's Paseo tools off, or a Pi without MCP) instead of always blaming your tool settings.
- When your Paseo tool settings block some of Follow-up's tools for a provider, Settings → Agents says which ones and where to allow them, and the agent is told too, so it says so instead of trying a tool it can't use.
- When Paseo's own settings turned its tools off, the notice, the agent's card and Settings → Agents now show Turn on beside the reason. Agents can only ask you: their request waits for your Approve in Needs you.
- Behavior change: if you turned Paseo's tools off for a host (Enable tools) or a provider, Follow-up no longer slips its own tools in through its bridge; those agents get none, and Follow-up says which switch turns them on.

### Agents and tools

- When a chat has subagents, Follow-up's pill counts every agent under it, at every depth, and opens the whole tree with a line on what each one is doing. A permission prompt two levels down now shows above the message box.
- Agents can read the tree of agents under a chat with a new tool.
- When other agents' reports keep the main agent busy, its line in the workspace view says so ("20 messages in the last hour · 14 from agents") and the agent gets one tip to hand areas to coordinators.
- Agents read the whole Follow-up activity page with one tool.
- An agent made the main agent mid-session can now tell you what it needs, and Follow-up never asks an agent to use a tool its session doesn't have.
- A background job stopped with Ctrl-C or a hang-up now always reports the exit its command returned. Before, it could report the stop signal's code instead when the command ended at the same moment.
- A task's line says what is moving it now: the agent at work under its owner, a PR's checks, your answer, or how long ago it stopped. Turn it off in Settings → Agents → What moves a task.
- A background job that ended while nobody was listening no longer keeps its agent looking busy.
- Coordination tips, hand-off links, What moves a task and the agent-messages threshold now stay the same on every host, like Wait for background jobs.

### Setup, Settings and updates

- Installed from Paseo's plugin list? Follow-up now updates itself there too, with the Beta channel and rollback; the first update moves it to npm and keeps your settings. Copies that can't update say why and how to fix it.
- With Follow-up on two hosts or more, your settings are the same on every host: change one anywhere and the others follow. If two hosts were set up differently, one card asks which host's settings to keep.
- With Follow-up on two hosts or more, Settings → General starts with a Hosts card: each host's Follow-up version and what its update is doing. Update or Update all brings every host to the same version.
- Setup ends with an optional Works well with page, also in Settings → General: install Navigator or Smart Session in one click, and a plugin you already have doesn't show.
- Sources can come from one MCP endpoint you set in Settings → Sources → Connections, with its key in a file only you can read. It is tried first; when it can't be reached, Connections says why and sources are read the usual way.
- Issue triage is off until you turn it on in Settings → Pull requests, where you also choose the repositories, which issues show and which buttons appear.
- Updates never replace a copy of Follow-up you installed from a local folder or a Git checkout, even one you swap in while an update is being checked.

### Performance

- Follow-up uses about 4 MB less memory on the machine that runs it.
- Follow-up gives back the memory a busy period used once things go quiet, instead of holding up to about 45 MB of it.
- The app loads about 150 KB less code when Follow-up opens, so it starts a little faster, especially on phones.
- Follow-up's worker settles its memory once after start-up, so its idle memory sits at a steadier level.
- Follow-up's sidebar does no work while the drawer or the sidebar is closed in the web and desktop app.

### Phone

- Dictating in Follow-up's boxes on a phone: when the screen locks, a call comes or the mic is taken, what you said is kept and transcribed. A dropped connection or a reload never loses a recording.
- Follow-up opens about 0.8 seconds sooner in the Paseo app on your phone, and a little sooner on a computer too.
- Follow-up shows your workspaces sooner when it opens, especially on phones.

### More

- Write to the Assistant from your own Telegram bot, by text or voice note: it answers in the same chat, and agents can message you there too, with your reply going back to the one that asked.
- Telegram pairing now guides you with a one-tap link and clear bot replies, the pairing code never reaches the Assistant, a lone message goes in about 3 s instead of 30, and a failed reaction is tried again.
- Follow-up has a new icon, drawn to match the other plugins.
- The Assistant's panel has a one-line row of the sources it can read now, with what isn't live and a Connect button.
- Secret requests take their idea from the [Blind Secrets](https://paseo.sh/plugins/grigoreo-fox/blind-secrets) plugin.
- When the Assistant passes your words to an agent, the agent's chat shows them as a message sent by the Assistant, not as if you had typed them there. The message still says the words are yours.
- The Assistant's workspace header in Paseo now reads just "Assistant" instead of showing an old folder name beside it.
- In a pull request's description, the Comment button over selected text now takes the click even where it overlaps the Conversation header.
- Dictating in Follow-up's boxes: a crash or closed tab loses a few seconds at most, never a whole part. When your device can't store the recording, the bar says to keep the page open instead of "Saved on this device".
- With Follow-up on two hosts or more, Dispatch has a Host row: pick the machine the new workspace starts on. It picks where you started work last, and the Assistant can start work on another host too.
- With Follow-up on two hosts or more, Follow-up activity's AI usage adds up every host, says each host's part, and names any host it couldn't count.
- After a dropped connection, Follow-up catches up with only what changed while you were away, instead of reloading every workspace.

### Fixes

- On a phone with Paseo 0.21.2 or later, the sidebar list no longer ends with an empty band above Paseo's buttons.
- A question an agent asks just before it stops now shows as its question card in the chat, instead of a one-line "Waiting on your answer" with nothing to answer.
- Today's headline now says how many things still need you ("Nothing new since yesterday · 3 need you"), so it never reads as nothing to do while work waits on you.
- The Chat section shows each message another agent sends as its own row, and the agent's replies on either side no longer run together.
- Adding reviewers to many pull requests at once no longer reads "timed out" on a slow machine when the reviewers were asked: each PR shows when it really finishes, and Undo still takes back exactly who was asked.
- Fixed card images flickering between one and two columns several times a second when your scrollbars take space: scroll views now keep the scrollbar's room, and a card's width no longer ping-pongs.
- A task set to follow a PR's merge or deploy no longer waits forever when that PR is closed without merging: it goes to the agent at once, saying the PR closed unmerged.
- A closed pull request never shows as an open row on the Pull requests page.
- With Follow-up on two hosts, reloading the app no longer starts Home and the sidebar empty: each host's last list and Needs you show at once.
- The GitHub limit in Follow-up's activity page no longer jumps between two numbers, and Follow-up slows its own reads as soon as either of GitHub's counters for your account runs low.
- A handed-off task waiting on open PRs or a re-check date no longer brings back "Hand-off quiet" every time its owner goes idle; it waits for the PR or the date, and is said once.
- On a desktop, clicking the mic in Home's "Search, or ask the Assistant" box starts a recording again; the mic no longer slides away from the pointer mid-click.
- Follow-up's agent hook acts only when an agent's turn runs it. Loading it from another program no longer leaves that program waiting for input that never comes.
- Every icon-only button now says what it is when you hover it, or long-press it on a phone. The Assistant's row of sources names each one and what it reads there.
- Sources that no known app matches get their own icon or first letter, so they no longer all look the same.
- Recording into a setting of a feature that's off (like the Sources notes) no longer looks greyed out: the settings show at full strength while you dictate or type there.
- Settings → Updates no longer says going back to the old plugin id failed when the old version is running again after a move from 1.x.
- Agents no longer stop to file an end-of-turn report after a turn that only answered in words, which saves a model request each time. Their last Needs-you item stays as it was.
- An agent ending its turn with a long "nothing needed" note no longer has it refused and retried. The note is shortened to fit on one line instead.
- An agent can no longer bundle two asks into one Needs-you line; anything else you must do gets its own card with its own Done.
- Home's sources line no longer keeps a failure after a later check or read of that source worked.
- On a wide screen, a workspace's panel no longer draws one column for a moment before its columns, and a first click in it (such as More context on a question) is no longer lost.
- Opening a workspace that tracks hundreds of pull requests no longer uses up your GitHub limit: merged pull requests aren't read again, closed ones are only checked for a reopen, and open ones still update at once.
- Clicks on the Pull requests page's rows can no longer be refused for good after the computer's clock jumps: the "list just changed under the pointer" check now uses a clock that only moves forward.
- Merging a stacked pull request after its parent merged no longer lands it in the parent's leftover branch. The Pull requests page says the parent merged and offers Retarget to main in one click, with Undo.
- AI priority no longer skips a ranking when the model's answer comes back slightly malformed: it repairs the answer, keeps every usable item, and asks once more only when nothing could be used.
- A restack goes to the agent a minute after its parent merges, even when Auto-send has used its hourly pace. A repair that waits longer now says since when and why on its pull request and in the sidebar.
- PR stats: each column now reads as one. The number sits right after its bar, and the extra room goes between columns, so a short number no longer looks like it belongs to the next column.
- When an agent gets none of Follow-up's tools while your Paseo settings are on, Follow-up no longer blames a setting or tells you to restart Paseo: it names the cause it can see, or says the settings are on.
- Paseo's own helper agents (commit messages, branch names) no longer show "Agents on ... get none of Follow-up's tools" on Home.
- Registering a PR in another team's repository no longer tells the agent that the developer merges everything: a repository set to Agent merges keeps it.
- Cancelled checks no longer read as failed: Follow-up waits for the newer run that cancelled them, and a required check cancelled with nothing newer (a time limit, a manual cancel) reads "Check cancelled" with Rerun one click away.
- Opening a PR from a link no longer makes the Pull requests page jump: the PR's pane is its full width from the first frame, and its waiting line already has its place.
- A child agent that Session Guard paused while it sat idle no longer holds the whole workspace: repairs and messages to the main agent go out when the main agent is free.
- Opening Paseo is lighter on a big install: Follow-up no longer downloads your whole workspace list on every open.
- When a question is open and you ask the agent something else, its answer now shows in the chat instead of folding under the turn's details, and it no longer replies a second time about the open question.
- An answer that reached the agent no longer shows "not sent" when the connection drops before the reply. Follow-up checks first, and the notice goes away by itself once the answer is recorded.
- On a phone, the "not sent" notice and failed-send rows in Needs you show their whole text, with the buttons on their own line.
- A source preview or Retry you click is no longer held back by the hourly limit on background reads.
- What you pick or type on a question card stays there when the agent keeps working and asks the same question again.
- Catch up no longer shows an agent's ask again after you dismissed it, so the cards after it (like an answer to read) show up.
- When you put an answer in an agent's message box and send it, the question's card in the chat now shows the option you picked and when, instead of "You replied".
- After an update, the workspace list no longer builds on a copy the previous version kept; it reads the list whole once, so nothing the new version adds goes missing.
- Sources from your own Claude Code MCP servers (not only claude.ai connectors) now show their tools on hosts without mcpproxy, and Test lists a server again when it came up empty.
- If an agent's first search for a Wait tool finds nothing because Follow-up's tools are still connecting, it searches once more instead of running a long command without Wait.
- On a card with several decisions, Add note always opens its note field.
- A control's hint now shows when you hover it, or long-press it on a phone, next to the control. The pill popover's "Don't flag finishes", "Flag finishes again", "Read & mute this turn" and "Open Follow-up" each explain what they do.
- While a review request or merge is on its way, the Pull requests card now says which PR each waiting line is about.
- An Add reviewers card in the chat now ends as "Reviewers requested" after you click it, instead of "No longer needed".
- A note or answer with a line that starts with "Continue" now shows whole in the chat's answer card.
- An agent can again close or re-date a task whose title starts with a word like Merge. Only a new or changed title is checked for being PR upkeep.
- Home's Needs-you and Updates rows no longer show a workspace's labels (such as Deferred) beside the ask, where they read as its state. Labels show on the workspace's own row and in its header, and hovering one says what it is.
- Telegram messages can no longer be lost or reach the Assistant twice after a failed save and a restart, a restarted Assistant, or a switch to another bot.

</details>

## 2.8.1 (2026-12-15)

One fix for 2.8.0.

- **Merge always acts on the PR you aimed at.** Pull requests rows no longer move under your pointer, and a click on a row that just moved does nothing. An unconfirmed Graphite merge says so instead of "failed".

<details><summary>All 1 change since 2.8.0</summary>

### Fixes

- The Pull requests page no longer moves rows under your pointer, and a click on a row that just moved does nothing, so Merge always acts on the PR you aimed at. An unconfirmed Graphite merge says so instead of "failed".

</details>

## 2.8.0 (2026-12-11)

A Pull requests page, GitLab merge requests, one Home for all your Paseo hosts, and the Assistant.

### The Pull requests page

- Every open PR you're on, in sections by what it needs from you: your review, returned to you, ready to merge, no reviewers yet.
- Open one to read its description, conversation and changed files in tabs, with colored patches and the exact words that changed.
- Approve, merge, turn on auto-merge or add reviewers from a row or for several PRs at once, with Undo where it can be taken back.
- Comment on a paragraph or draw a box on a screenshot, then send it all as one review: Approve, Request changes or Comment.
- Send fix hands a PR's waiting repairs to its agent in one click. The page works from the keyboard: J and K move, A approves, M merges.

![A pull request open on the Pull requests page with two comments on its description, and the Submit review box picking Approve with a short summary, ready to send as one review](https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/95e7eb236b2fa2a2709cec276c87b15010de214a/docs/screenshots/follow-up-notes-280-review.png#900x563)

### GitLab merge requests

- Merge requests on gitlab.com and your own GitLab show like pull requests: pipelines, approvals and open discussions.
- Failed jobs, conflicts and open discussions go back to the agent, as they do on GitHub.
- The Pull requests page lists them beside your GitHub PRs, with Merge, Approve, Add reviewers and reviews on the description.

![The Pull requests page: PRs in sections by what each needs from you, and a GitLab merge request open beside the GitHub pull requests, with a comment on its description and a box drawn on its image waiting to be sent as one review](https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/95e7eb236b2fa2a2709cec276c87b15010de214a/docs/screenshots/follow-up-notes-280-gitlab.png#900x563)

### Several Paseo hosts, one Home

- With two or more Paseo hosts, Home, Catch up, the sidebar and every Needs-you count are one list across all of them.
- Answers and actions run on the row's own host, and Display → Host shows one host at a time.

### The Assistant

- The Overseer is now the Assistant. It writes you a daily message: what changed since yesterday, your main tasks and asks from chat.
- Click it for one panel with today's message, what's moving and your conversation, on Home, in the sidebar or on your phone.
- It can connect your tools: it finds what your agents already reach, tests each with one read, and adds what's missing after you OK it.
- Compass is now Sources, and it reads the MCP servers your Claude Code already has, claude.ai connectors included.

![The Assistant's panel: today's message with action items from Slack and Linear, your main tasks and what changed since yesterday, beside a conversation asking what's blocked](https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/fc95f7ff58ad21eea4e143df896df32376cbe2a0/docs/screenshots/follow-up-notes-280-assistant.png#900x563)

### Home and Needs you

- Filter to one project, star a workspace so it leads Needs you, and filter Home to what's ready to archive.
- Alike asks group: PRs that need the same reviewers are one row with one button, and rows waiting on someone else fold into one quiet line.
- Mark a task Not needed with a short reason. Only that task closes, and no agent gets a message about it.
- The workspace you're in is marked in the sidebar and on Home, and when it's scrolled away a marker jumps back to it.

### Setup and Settings

- Setup is a few short pages: what Follow-up adds, what it needs, what it may do on its own, your sidebar rows and Send to Paseo.
- Follow-up adds four sidebar rows: Follow-up, Catch up, Dispatch and Pull requests. Turn any off in the setup or in Settings → Chats & display → In the sidebar.
- Settings has a Pull requests category, and a usage page shows what Follow-up itself spends on models.

![Setup's page on what Follow-up may do on its own: send fixes to agents, ask agents to say what they need, approve prompts in Bypass, each with what it costs](https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/fc95f7ff58ad21eea4e143df896df32376cbe2a0/docs/screenshots/follow-up-notes-280-setup.png#900x563)

![Paseo's sidebar with Follow-up's four rows on top: Follow-up with its gear, Catch up with a count, Dispatch with its key, and Pull requests, then your workspaces](https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/1db6a259abef75b5d4909b35542f01d8d3ea9514/docs/screenshots/follow-up-notes-280-sidebar.png#320x385)

### Agents and chats

- File links in agent text show as short chips you click to copy the path, and code blocks have a Copy button.
- In a chat, an answer Follow-up delivered reads as the answer you gave.
- Dispatch suggests the project your task names, and its workspaces get Paseo's AI name instead of your first sentence cut short.
- On Paseo 0.21, an agent waiting on agents it started counts as working, so it no longer shows as finished.

### Fixes

- Home fits a narrow window and the side panel without cutting words.
- The deploy check no longer uses up your GitHub budget, and Follow-up never sends your agent work for someone else's PR.
- Opening an agent's chat no longer loads its whole history, and setup and What's new no longer freeze Paseo behind its approval sheet.

<details><summary>All 110 changes since 2.7.5</summary>

### The Pull requests page

- A Pull requests page: every open PR you're on, in sections by what each needs from you, with its description beside the list.
- The sidebar has a Pull requests row, and PR stats moved under the page's header.
- Approve, merge, turn on auto-merge or add reviewers from a row or for several at once, even for PRs no workspace tracks.
- Auto-merge, Ready for review, Mark as draft and Add reviewers show a toast with Undo for 8 seconds; Merge and Approve can't be taken back, so they have none.
- Add reviewers asks in one click and says who: your saved reviewers, else the people last asked on that repository. Add them to every PR in No reviewers yet, or a selection, at once.
- A tracked PR with a fix waiting has Send fix: it sends the queued repairs to the workspace's agent in one click, from the row, the pane or a selection. Send to an agent on your own PR asks to fix review comments only when there are some.
- The pane shows the description with its images, tables, task boxes and collapsible sections, then the review conversation, then the changed files with their +/−; open a file to read its patch in place. A line at the top jumps between them.
- Changed files show as a list or a folder tree, with a filter to find a file, and the page remembers which you picked.
- A file's patch is coloured by language, like a code review tool, and the exact words that changed are marked on each edited line.
- It also shows the PR's linked issue, assignees and every check, lets you add reviewers or refresh in place, and has Edit on your own description. On a narrow pane or a phone each fact opens in place.
- Reply to, resolve or unresolve a review thread from the pane. Agents can read the same threads and, when you ask, reply or resolve them, except where a repository's review comments are left to people.
- Comment on the description: select text (or long-press a paragraph on a phone), write a comment, and it waits under that paragraph until you send it. Comment on an image by drawing a box around what you mean, or on the whole image.
- Approve has Request changes and Comment beside it, and once you have written comments it becomes Submit review, which sends them all as one review with your verdict.
- Sent reviews show in the Conversation, with your boxes drawn on their images and quotes that jump to their place in the description.
- Search with / or the search icon, by title, number, author, repository or workspace name. Add section makes your own section from GitHub search words, and each section's gear sorts, folds, hides, renames, moves or deletes it.
- Rows have a menu (⋯, right-click or long-press) to open, copy, send to an agent or run the section's actions, and the stack rail can copy the stack.
- The page works from the keyboard: J and K move, X selects, M merges, A approves, Enter opens the pane, G jumps sections; S shows the keys and P opens the page from Home.
- People's GitHub and GitLab pictures show on the page and in PR stats, with initials while a picture loads or when it can't.
- The page opens on its last list at once, refreshes in place and stays up to date while it's on. With several GitHub accounts each keeps its own rows, and the page says when part of it is from the last read.
- List and Stats share one repository picker and keep the same header, and the gear opens the page's own settings. Descriptions show headings at their sizes, and links with images, bold inside italics and table headings as GitHub shows them.
- Screenshots in a pull request's description, reviews and comments show as pictures in the pane, private repositories included, sized to the column and opening larger on a click.
- Opening a PR keeps a section's Show all open, the pane's Conversation count includes reviews and resolved threads, and a draft no longer says Can merge.
- A PR's Description, Conversation and Files look like tabs, with counts in badges and the one you are reading picked. On a phone, stack rows keep their titles readable.

### GitLab merge requests

- Follow-up works with GitLab merge requests, on gitlab.com and your own GitLab, through the glab CLI: pipelines, approvals, open discussions and merge status show like any pull request's.
- Failed jobs, conflicts and open discussions go back to the agent, and agents in a GitLab project are told glab's commands. Reads are paced per GitLab host and slow down when it rate-limits; your Refresh and actions never wait.
- The Pull requests page lists your merge requests beside your GitHub pull requests; with GitLab alone it reads "Merge requests".
- Merge, When ready, Add reviewers and Approve work on them, Approve with Undo for a few seconds; when GitLab says no, you see its own reason.
- Comment on a merge request's description or draw a box on one of its images, and send it all as one review. The box is drawn into a copy of a PNG; on other pictures the comment shows the original and says where the box is.
- Not on GitLab yet: Ready for review and Mark as draft (the page says why when it skips one), Graphite, merge queues, deploy checks and PR statistics.

### Several Paseo hosts

- With two Paseo hosts or more, Home, Catch up, the sidebar view and every Needs-you count are one list over every host: the same groups, one set of counts, and rows from your other hosts named.
- Answers, sign-offs and opens act on the row's own host, and the detail pane names it.
- When your hosts run different versions of Follow-up, the sidebar view is drawn by the newest one, whichever host Paseo loaded it from.
- Display → Host shows one host's workspaces, with the same line saying how many need you elsewhere.
- With Follow-up on more than one host, its settings say which host they belong to, with a link to each other host's settings.

### The Assistant

- The Overseer is now called the Assistant.
- The Assistant has a message for your day: what changed since yesterday, your main tasks and asks from chat, each with Open a workspace. Its row shows a dot until you read it. The Morning brief row on Home is gone.
- Clicking the Assistant opens one panel with today's message, what's moving and your conversation with it, from Home, the sidebar or your phone. It replaces Home's brief pane.
- The Assistant can connect your tools: Set up has it find what your agents already reach, test each with one read and add what's missing after you OK the exact command, sign-in included.
- Ask the Assistant to start work on a particular model and thinking level, and it starts that agent. If the model isn't available here, it tells you which ones are.
- Settings → Compass is now Settings → Sources, and a new install starts with it off until you turn a source on.
- Sources no longer needs mcpproxy: Follow-up uses the MCP servers your Claude Code already has, claude.ai connectors included, and reads one only after you turn it on.
- AI priority and the daily message reuse the Pull requests page's search for your review requests, so Follow-up makes fewer GitHub calls.
- The Assistant's intro says its workspace stays off Follow-up's lists; Paseo's own sidebar still shows it.

### Home and Needs you

- Filter to one project: from Display → Project or a row's menu (Show only), Home, the sidebar view, the badge and Catch up show only its work, with one line saying how many need you elsewhere.
- The Display menu is in three sections, Which workspaces, Arrange and Each row, and each value says what it does, such as Background: Hidden.
- Mark a workspace important from its row menu. Its rows lead Needs you everywhere, right after anything blocked on you, and wear a small star so you can see why.
- Needs you groups alike asks: PRs that need the same reviewers are one row with one button that asks on all of them, and rows waiting on a reviewer or another person fold into one quiet line at the end, out of the count.
- Home's "N to archive" count is a filter: press it to list just the workspaces ready to archive. Clock-time snoozes read "Until 18:00", and a priority note from Paseo itself no longer carries a "Paseo" chip.
- A task you know no longer matters can be marked Not needed from its row, with a short reason. Only that task closes, the reason shows in Activity, no agent gets a message, and a message already queued for it is not sent.
- Home's Add reviewers names the same people as the Pull requests page, including people last asked on that repository. Triage access can add reviewers; read-only rows no longer offer it.
- The workspace you're in is easy to find in the sidebar and on Home: its row has a bar on its left edge, stays shown in folded groups and filters, and when scrolled away a marker with its name jumps back to it.
- Catch up can have its own row in the sidebar, carrying the Needs-you count.
- Settings → Chats & display → In the sidebar switches each of Follow-up's sidebar rows (Follow-up, Catch up, Dispatch, Pull requests) on or off, beside a live picture of your sidebar.
- Paseo's Settings → Sidebar lists those rows as "Follow-up: Catch up" and "Follow-up: Dispatch".
- Dispatch has one icon everywhere it shows, so the plain + is Paseo's New workspace alone. Follow-up's sidebar row has a gear that opens Settings in one click.
- Display › Show › Branch, Project and Labels show on wide Home rows too, on a line under the row. Under Grouping › Project rows no longer repeat their project.

### Questions and answers

- In an agent's chat, an answer Follow-up delivered reads as the answer you gave. Show original shows the whole message the agent got.
- Unread Answer rows preview the agent's answer instead of repeating the question, and settled updates drop old priority notes.

### Repairs and PRs

- A workspace's PR sheet shows its description, review conversation, changed files, linked issues and assignees, the same as the Pull requests page's pane, read only while it's open.
- On large screens it opens wider, with its facts beside the description.
- A pull request marked Changes requested reads as waiting on the reviewer once you have answered: pushed a fix, asked them to review again, or replied on their comments.
- Draft pull requests read as drafts instead of waiting on review and merges.
- When the main agent checks and finds work left, the workspace row says Done wasn't declared and why, with Ask to finish again in its menu, instead of a failed delivery with Retry.

### Agents and tools

- Links to files on your computer in agent text show as short file chips, such as `retry.ts:42`. Click one to copy its full path.
- Code blocks in agent text have a Copy button, so a command an agent asks you to run is one click from your clipboard.
- On Paseo 0.20.3 and later, Follow-up's rows show for every agent's tool calls in a chat, whichever provider the agent runs on.
- You can paste and attach images when you reply to or start an Antigravity agent.
- Rename title with AI lets you choose how long names can be: 4 to 10 words and a character limit, in Settings → Agents → Summaries.
- On Paseo 0.21, an agent waiting on agents it started counts as working: it no longer shows as finished, Done waits for it, and archiving its workspace warns that an agent is still working there.

### Dispatch, Settings and shortcuts

- When the task you type in New names one of your projects by name, folder or repository, New suggests it instead of the last one used. Name several and it asks which. Common words like app or web don't count alone.
- See what Follow-up itself spends on models: Home's meter line shows its part of your 5-hour window and opens a page with where it went and the one setting that makes a heavy line cheaper.
- A total that leaves out calls with no price says so, such as "for 3 of 5 calls".
- Choose what Follow-up's header button opens: the workspace view as a tab, or the side panel beside the chat. Press it again to go back or close the panel. Settings → Chats & display.
- On Paseo 0.20 and later, Search from anywhere and New from anywhere are listed in Paseo's Settings → Shortcuts, where you can change their keys, and their Command Center rows show the key.
- A key set to None isn't listed there until you pick one in Follow-up's Keyboard settings, and New is listed only while Dispatch is on.
- On Paseo 0.20, the Search key (Ctrl/Cmd+Shift+K) wins over the file editor's delete line. Change it in Paseo's Settings → Shortcuts.
- Catch up, Dispatch and Pull requests in Paseo's sidebar carry Follow-up's mark, so you can tell them from Paseo's own rows.
- Workspaces Dispatch starts from your own words get the AI name Paseo gives a workspace from its New workspace button, instead of your first sentence cut short. Issue and PR workspaces keep their key and title.

### Setup and Settings

- Setup is a few short pages: what Follow-up adds to your agents, chats and pull requests, what it needs (GitHub, GitLab, your agents), what it may do on its own (each with its cost), In your sidebar and Send to Paseo.
- In your sidebar has the same picture and switches as Settings, and Send to Paseo has its own page that says what it is and sets it up there.
- Send to Paseo says what to do next in each state, in setup and in Settings. Finishing setup without it installs nothing.
- Skip setup on any screen, phone included; skipping saves nothing. Updates are an explicit choice in setup.
- Prompt approvals for agents in Bypass or Full access start off on a new install, and setup asks about them.
- Settings has a Pull requests category with shipping, reviewer lists and stats. Agents gains With your agents, and General gains What Follow-up changes.
- Changing auto-send asks whether to apply it to the workspaces you follow now.
- What's new and Settings' update card end each version with "See all N changes": every change in that version, by area, opens in place.

### The new workspace view (beta)

- The new workspace view opens on an Overview of the whole workspace: goal, resources, Needs you as one card you answer in place, the main agent's chat, PRs, tasks and agents, filling a wide screen. Not needed is on its tasks too.

### Fixes

- In a narrow window (the side panel's 860), Home's columns fit and nothing is cut mid-word: Dispatch and Open full show their icon (name on hover), Catch up reads "Catch up · 2", and Home's version steps aside.
- A pull request on a host Follow-up can't read shows as merged or closed once the agent records it, instead of staying open in lists and counts.
- The deploy check no longer uses up your GitHub budget: it reads a few bytes per merged PR, a failed read waits before trying again, and the PR pane shows its last read with when GitHub resets instead of an error.
- Testing Slack while setting up your sources works again: reads now match each tool's current inputs, and a failed read says why in plain words, with the full message under Details.
- Follow-up no longer sends your agent work for someone else's pull request, even when you can push to its branch, and your own review comments are never treated as something to fix.
- Opening an agent's chat in Paseo no longer loads its whole history: Follow-up's cards stopped stretching across later turns.
- Agents on a custom provider that extends Claude Code or Codex get each turn-end check once, and Sources and the other helpers run on them.
- Clicking a sidebar row that just left your list opens its workspace or agent, or says it's gone, instead of doing nothing.
- Dispatch opens empty after you start something. Before, it could open on the words of the last task you sent. Its keyboard shortcuts start what is on screen, not what was there when it opened.
- With several GitHub accounts, a repository whose owner isn't in your account map no longer follows whichever gh account is active: Follow-up uses the first signed-in account that can see it.
- On macOS, Follow-up works when your Paseo folder or temp folder is reached through a symlink.
- On macOS, Follow-up starts again on its own after it was stopped abruptly, instead of waiting on what the stopped copy left behind.
- A rare error when Follow-up saved your settings or setup progress twice at once is gone.
- In the workspace view, cards no longer jump between columns when you fold a section, answer the last question or come back to a workspace. The agent card stays under Needs you.
- On a phone, the sidebar's list no longer runs under Paseo's bottom bar: its last rows end above it again.
- In PR stats, each column's name sits over its own bar and number. In a narrow window the table becomes a list sorted by one column.
- The Assistant starts workspaces for GitHub issues it proposed when you reply "start them" or "yes", instead of refusing them for lacking a Linear key.
- A pull request an agent opens and then registers no longer shows twice in its workspace when the repository's name has capital letters.
- Merge works for pull requests into an integration branch such as dev when the default branch is another one, instead of asking you to refresh the stack.
- An answer an agent found only by reading files or running read-only commands stays its visible reply; Follow-up no longer asks it to sync after that turn.
- An agent is no longer asked again and again to record an answer on a card it no longer has.
- When a pull request that a waiting task depends on merges or deploys, the agent that recorded the task gets a message about it, even while it's idle.
- Setup and What's new no longer freeze Paseo or cover its plugin approval sheet: on desktop and phone they wait for that sheet or another Paseo dialog to close, and Follow-up's dialogs never pull focus back from Paseo's.

</details>

## 2.7.5 (2026-12-09)

Fixes for 2.7.4.

- **Red labels stay in sight.** On Home, a label like Conflict or failed checks stays on its row while a long line of text shortens. Only a row too narrow for both the label and the time folds it into "+N".
- **Phones show the same labels.** Home rows on a phone show Conflict, Approved and the other pull request labels, just like on desktop.
- **The reply box fits after a resize.** After you drag Home's divider, the reply box keeps the right height instead of staying too tall or scrolling inside.
- **An agent's preview reads as that agent.** A dry run reads what it would change with the agent's own access, so it never shows the agent something its action couldn't read.

<details><summary>Full changelog since 2.7.4</summary>

### Home and Needs you

- On a phone, Home rows now show the same labels as on desktop, such as Conflict and Approved, next to the pull request.
- On Home, a red label such as Conflict or failed checks now stays on its row while a long line of text shortens. Only a row too narrow for both the label and the time folds it into "+N".
- The reply box keeps the right height when its pane changes width, such as after dragging Home's divider, instead of staying too tall or scrolling inside until you type.

### Fixes

- An agent's dry run reads what it would change as that agent, so it never shows the agent something its own action couldn't read.

</details>

## 2.7.4 (2026-12-09)

Fixes for 2.7.2.

- **Send shows wherever the message does.** A message that waits for your Send has its Send button everywhere it shows, including its row and its page in the new workspace view.
- **A busy main agent counts as in use.** When it works on its own cards, tasks or checks, its repairs go out on their own instead of waiting for your Send.
- **One Read.** An answer to your question, an agent's update and a notice that only informs have one Read everywhere, and a click takes it off the list at once. If Follow-up can't save it, it comes back with a note saying why.
- **Updates say what the agent said.** An update from an agent that didn't state what it needs shows the agent's last line instead of "No ask stated".
- **Times agree.** The status pill under a finished turn shows the same time as the card above it.
- **Steadier with several daemons or hosts.** Each Paseo daemon keeps its own agent hooks, and with two hosts in one window an answer survives a reload and display choices stay per host.

<details><summary>Full changelog since 2.7.2</summary>

### Questions and answers

- Changed: an answer to your question, an agent's update and a notice that only informs now have one Read everywhere, and a click takes it off the list at once. If Follow-up can't save it, it comes back with a note saying why.

### Agents and tools

- The Agents tab keeps a main agent's subagents in view when it goes idle. Before, the "N subagents" row vanished until its next turn.

### Fixes

- The status pill under a finished turn now shows the same time as the card above it, instead of when the agent was first flagged.
- Running two Paseo daemons under one user account no longer breaks Follow-up's agent hooks: each daemon keeps its own, and stopping one leaves the other's in place.
- With two Paseo hosts open in one window, an answer you send on one host is no longer lost if the page reloads before it is confirmed, and display choices made on one host no longer undo the other's.
- Fixed: a message that waits for your Send now has its Send button everywhere it shows, including on its row and its page in the new workspace view.
- An agent's card in a workspace no longer disappears when Paseo answers a refresh in an unexpected way.
- An update from an agent that didn't say what it needs now shows the agent's last line instead of "No ask stated", and the chat says it in plain words.
- Fixed: a main agent busy with its own work (its cards, tasks, checks it waits on, messages from other agents) now counts as in use, so its repairs go out on their own instead of waiting for your Send.

</details>

## 2.7.2 (2026-12-08)

Fixes for 2.7.1.

- **Paseo with a password just works.** Follow-up connects with nothing to configure when Paseo listens on a numeric address or a socket path. For a host name such as localhost, set PASEO_PASSWORD or PASEO_PASSWORD_FILE.
- **Hooks follow your home folder.** Follow-up's Claude Code and Codex hooks find your home folder through $HOME, so settings files shared between machines work for every user. Codex asks you to approve the hooks once more in /hooks.
- **What's new links work.** Each version ends with a link to its full changelog on GitHub, and links in the notes open instead of showing as plain text.

<details><summary>Full changelog since 2.7.1</summary>

### Repairs and PRs

- What's new ends every version with a link to its full changelog on GitHub, and links written in the notes now open instead of showing as plain text.

### More

- Follow-up connects to a Paseo that has a password set, with nothing to configure, when Paseo listens on a numeric address or a socket path. For a host name such as localhost, set PASEO_PASSWORD or PASEO_PASSWORD_FILE.

### Fixes

- Fixed: Follow-up's Claude Code and Codex hooks now find your home folder through $HOME, so settings files shared between machines work for every user. Codex asks you to approve the hooks once more in /hooks.

</details>

## 2.7.1 (2026-12-07)

Fixes for 2.7.0.

- **Agents ask before installing outside code.** Setting up Send to Paseo or installing an update from an agent now waits in Needs you for your Approve or Decline.
- **Home's brief matches Needs you.** It no longer says "Nothing needs you." while Needs you lists another plugin's ask, an issue nobody's on or an approval request.
- **An answered review isn't sent again.** Follow-up no longer re-sends /fix-pr for a change request the agent already answered; a new review still goes out.
- **Paseo 0.20:** the pill's pop-up has its margins back and scrolls when tall.
- **Catch up on a phone:** a question opened beside its card scrolls again, and Skip workspace, which never did anything, is gone (swipe left to skip).

<details><summary>Full changelog since 2.7.0</summary>

### Home and Needs you

- On Paseo 0.20 the pill's popover has its margins back and scrolls when tall, with Open Follow-up kept in view; the New tab list now names the side panel "Follow-up side panel".

### Questions and answers

- On a phone, a question opened beside its card in Catch up scrolls again, so a long question's last option and Send are always in reach.

### Fixes

- An agent can no longer install or start outside code on its own: asking to set up Send to Paseo or install an update now waits in Needs you for your Approve or Decline.
- A change request the agent already answered (a push after the review, or its acknowledged reply) no longer sends /fix-pr again while the reviewer hasn't re-reviewed; a new review still does.
- Home's brief no longer says "Nothing needs you." while Needs you lists another plugin's ask or an issue nobody's on, and its Needs you today list now lists those rows and approval requests too.
- Catch up no longer shows Skip workspace or lists Shift+J, which never did anything. On a phone, swiping left skips the card. The agent list keeps updating after the computer's clock is set back.

</details>

## 2.7.0 (2026-12-07)

Answer from Needs you, a quicker Dispatch, and Settings search.

- **Answer from Needs you.** Pick an option on the row, with a few seconds to Undo. Finished turns and merges go to a quiet Updates group that doesn't count toward the badge. Sign off is now Read.
- **Your other Paseo plugins** can ask you things in Needs you too.
- **Dispatch is quicker:** a pick closes it at once, with Undo in a toast. ⌘↵ runs the green action.
- **Settings has search**, even when you type on the wrong keyboard layout. Dispatch and Compass each have one switch to turn them off.
- **Shipping PRs has Workflows**: merge method, review and fixes per repo. Plus fewer tokens for agents and many smaller fixes.
- **Try the new workspace view (beta).** One list, what needs you on top, the item you pick open beside it. Turn on New workspace view (beta) in Settings → Chats & display.

![Home's Needs you: Billing retries with its lettered options on the row, and Large CSV exports sending option C with Undo beside it](https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/1f1ee997cb405132afeffd0e70c73830b555db41/docs/screenshots/follow-up-notes-270-answer.png#976x549)

Tip: Follow-up can be your sidebar. In Paseo's Settings → Sidebar, set View to Follow-up: Needs you.

<details><summary>Full changelog since 2.6.1</summary>

### The new workspace view (beta)

- The new workspace view is a beta for now: the previous view stays the default. To try it, turn on New workspace view (beta) in Settings → Chats & display.
- The workspace view puts what you reach for first: Needs you, then Resources and cards, with Agents, PRs and Tasks last and folded. Resources lists what you or an agent pinned, with pin and unpin on each row; found links sit under it.
- Beside a workspace's Follow-up tab, the side panel shows the view's list (Needs you, Resources, Cards, Agents, PRs, Tasks) instead of "Showing in the tab"; a click opens the item in the tab, whose reader takes the full width.
- A question open in the new view shows its Remove x again (desktop and phone), and so do the question dialog, the pill and the peek. Before, it stayed invisible until you hovered a spot nothing pointed you to.
- In the workspace view, a short question shows its answers right under it. A long one runs its first lines full width, then the rest beside the answers. Phones and the side panel always stack.
- On a large monitor the workspace view uses the width: a question's text keeps a readable line, its answers get more room, its context stands unfolded beside them, and a card's reply box sits beside the card.
- The workspace view's Overview says what each PR waits on and who moves it, groups alike PRs, folds the goal to two lines, never cuts the PR count to "0 of …", says why a queued fix waits, and paints a fix red only when nobody handles it.
- On a phone, the Overview's auto-send pause box puts Send now under its text, and the Agents list says a compacting main agent is compacting, as the Overview does.
- The workspace view's section buttons never cut their name, count or status: on a phone or a narrow side panel the status moves to its own line, so PRs keeps "1 to fix" and Tasks "1 waiting on you".
- The workspace view's list sits on the right and resizes, one plain Back follows history, lists show only unsettled items with "Show all N", and working agents spin.
- In the side panel and on a phone, the workspace view shows Needs you under a fixed row of tiles (Resources, Cards, Agents, PRs, Tasks) that open their lists in place. The tab shows at most 5 rows a section, then "Show all N".
- In the workspace view, the "N subagents" row only folds and unfolds the tree. It no longer opens the main agent's chat in the reader; the agent row above it does that. A click on it leaves the highlight on the row the reader shows.
- A resource row in the workspace view opens the resource; Details, Copy link and Unpin sit in one … at its end. Controls shown on hover no longer vanish under the pointer (that Unpin, a toast's Undo, the agent peek).

### Home and Needs you

- Other plugins can put what they need you for in Needs you: one row each, ranked with the rest, with a button that fixes it. Items with no workspace or agent you track show at the top of Needs you on Home and in the sidebar.
- Right-click a workspace (or long-press it on a phone, or open the workspace view's ⋯) to copy its name or its ID.
- The brief on Home now opens with your day: its shape and today's meetings. On a phone it lists what needs you today.
- Dispatch is quicker: picking an action closes it at once, and a toast follows the work with Open workspace and Undo, or says what went wrong. ⌘↵ runs the green action from anywhere; ⌥↵ and ⌥⇧↵ run the next two.
- Answer a question from its Needs-you row, on Home, in the sidebar and in the workspace view: pick an option, with a few seconds to Undo. Read shows the whole question, every option explained, first.
- The Overseer answers "when did we decide X?" from past conversations, using Transcript Search when that plugin is installed.
- In the sidebar, Home and the workspace view, hovering or focusing a cut question line or answer shows its full text, with the answer's consequence. Wrapped answer chips sit closer together.
- Report an issue is simpler: no agent to pick. Each report gets its own workspace that asks you in Needs you, files after your yes, shows you the link and tidies itself away.
- Search all of Follow-up's settings from the field on top of any settings tab: results from every tab as you type, and picking one opens its tab and points at it.
- With Follow-up's sidebar list showing, ⌘⇧K (Ctrl+Shift+K) first puts the cursor in its filter. Press it again to search all of Home with what you typed.
- A PR ready to merge in Needs you now offers "Let the agent merge in <repo>", the same one-click choice (with Undo) the add-reviewers row has.
- On Paseo 0.19, each workspace carries Follow-up's sidebar word ("Merge", "Question", "Done") as workspace metadata, so other plugins can show it too.
- A Review or Action an agent asked about pull requests leaves Needs you on its own once those pull requests merge or close. One asked about pull requests that had already merged or closed stays until you handle it.
- An agent that starts working on another agent's message reads as working in Needs you, on Home and in the panel at once, instead of idle or Finished for a few seconds.
- Removing a card, a Needs-you item or a "Nobody's on it" row is instant, with no confirm step and Undo in the toast; Undo is instant too, a card back where it stood. Either comes back with a short note only if the server refuses.
- Needs you counts and reads the same everywhere: one count, one row per ask with the right icon, Done on every Action card, and Merge on approved PRs while the agent still runs.
- Narrow Home rows no longer leave a lone "·" or a cut "1.", a PR summary names the first PR and how many more, a row no longer repeats its workspace name, and short options like "4%" show whole.
- Your questions: the chat card shows the answer's first line and opens the whole answer in place; the workspace view lists unread answers in Needs you, the rest behind one Your questions row.
- Questions lead with their title. The question number now follows it in small grey text instead of opening the title in bold, on Needs you, the workspace view, the question sheet, Catch up and search.
- "Waiting on you" counts only what Needs you lists, and an answered task reads "Answered · waits on the agent".
- News has its own quiet Updates group under Needs you: finished turns you asked for, merges and answers to your questions. Only Needs you counts toward the badge, and Read (or Read all) clears an update. Sign off is now Read.
- Search in Settings, a workspace's sections, your question history and Linked now finds what you meant when you typed on the wrong keyboard layout, like Home's search.
- Rows that would read the same in the workspace view show which is which, a workspace with another plugin's item stays in Needs you after a turn ends, and Read shows only where it clears something.
- Home and the sidebar list can each show only workspaces active in the last day, week or month (Display → Active), set separately like the sort. Anything that needs you, is working, snoozed or pinned still shows.
- Setup now offers "Use Follow-up as your sidebar": a picture of the spot and where to pick it (Settings → Sidebar → View). Shown only on Paseo versions with sidebar views, until Follow-up is the sidebar.
- On a phone, the sidebar's status badges fit on one row that scrolls sideways, and the filter above them is slimmer, so your first workspace sits 56 px higher.
- Short answer chips such as "CSV" now always show in full on Home and in the workspace view, instead of being cut to "C…".
- Phone sidebar status badges sit closer together, fitting more in view before you swipe.

### Questions and answers

- Agents can read back a card they showed you, so they update it without starting over, and a wrong tool call now tells them what was wrong with an example of the right one.
- The waiting line is a count that opens that group. Agents read the brief with daily_brief.
- A task waiting on you always comes with a way to answer it in Follow-up (Done, its options or your own words), including tasks saved by older versions, instead of only "Answer in chat".
- A Done check the agent answered without declaring Done isn't sent again. The row says Done not declared with its reason; Ask to finish again in the menu sends a new check in one click.
- When Paseo comes back after being unreachable, your answer leads the message to the agent, and Try now on a waiting answer responds at once even while Paseo is slow.
- Questions look the same in the chat and in the view, and take less room: lettered options, your note or own answer written inside the option, More context beside Send, and a link the question names shown once.
- A half-written answer to a question is kept: your pick, note or own answer and pasted images stay when the question leaves the screen and comes back, or after a reload, and the chat and the workspace view show the same draft.

### Repairs and PRs

- Turn off Summaries or Follow-up's cards in chats and nothing of them runs. Setup is one page, with each choice's cost. Review comments can be Fix only (people write every GitHub comment) or Off. AI priority starts off on new installs.
- Shipping PRs has Workflows: named bundles of tool, merge method, review and fixes. Each repo picks one; new repos get one by rule (your own vs the rest). Existing settings carry over unchanged. Agent changes report only what changed.
- Setup and Settings → Chats & display now show Send to Paseo: see each PR's workspace and what it needs on GitHub and Graphite. Install it in one click, then pair Chrome; Follow-up shows each step's state.
- A waiting task names the agent it waits on while that agent is running, next to its PR or re-check date.
- A workspace moved to another host with Transfer keeps its Follow-up tasks (timed ones too), linked items and PRs; the old host says where they went instead of "Didn't go out". A copy brings the links.

### Agents and tools

- Agents spend fewer tokens on Follow-up: its tool descriptions and instructions are a third smaller, no bookkeeping reminder after a turn that only answered, a chat question takes one call, and the first call no longer fails.
- Dispatch and Compass each have one switch at the top of their settings tab. Off turns the whole feature off: nothing runs, nothing shows, and its settings wait for you.

### Setup, Settings and updates

- Follow-up has its own language setting (Same as Paseo, or a language it ships). Agents read and set it with display_settings and set_display; Settings shows it once a second language ships.
- After an update, What's new shows the new version's notes and opens by itself, without reloading the app.
- Agents can update a task by its id without repeating its title, and a refused task update shows them a correct example.

### More

- Every "working" spinner now turns in step, at the same angle as the others, instead of each at its own point in the turn.
- The Working filter shows every workspace with an agent at work, including ones that also need you; its count matches. Each workspace is still one row in the list.

### Fixes

- A card an agent shows, a question it asks you, or one you ask in chat now shows in the chat as a live card that opens it in Follow-up (the workspace view's reader); its follow-on calls fold into it.
- A PR in a repository you can't merge in (read-only or triage access) no longer asks you to merge it or add reviewers. Its row says it waits on the repository's maintainers.
- Going Back, or switching workspaces with Workspace Switcher, no longer hides Follow-up for a moment: the header button, pill, sidebar view, Home and the workspace view draw at once with what they showed, then update.
- A "Nothing needed" line in the chat stays that one quiet line after you send the next message. It no longer turns into a card that says "You replied".
- Follow-up uses far less data on slow connections: a change in a busy workspace sends only what changed, and opening the app no longer downloads every agent's details.
- A fresh install no longer spends your Claude usage in a burst: Auto-send acts only on problems that show up after it is on, Follow-up's background AI work has an hourly budget, and Summaries and repairs go out a few an hour.
- A repair that reports back no longer gets an extra bookkeeping step at the end of its turn, and that step is much shorter when it does run.
- Answering a question on a phone no longer blanks the Follow-up tab, and an item Follow-up can't draw now leaves out just its row, not the whole view.
- A workspace that needs you while its agents are still working now says both: its Needs you row shows how many agents are running.
- A workspace's Chat section no longer spins forever for a closed agent with no saved chat; it says there is none.
- Setup no longer pops up again on the phone after it was finished or closed: a finished setup stays finished, Close holds on every device, and the app waits for its saved state before deciding.
- Needs you no longer says part of a PR waits on a person after that conflict, review or check is already fixed, and an agent can take back a part it flagged by mistake.
- A click on a question row's title opens it instead of answering it, phone options are easier to tap, and picking an option no longer blanks Home. "All pull requests, base to top" now reads "See all pull requests".
- Answer options are one compact list everywhere, tightest on phones, every consequence whole in the workspace view. On a phone, long answer lists no longer pin over the question; only Send stays pinned. Wide stacked answers stop at 720 px.
- Home and the sidebar view list a workspace once: a pinned workspace with a queued repair and a question no longer shows as two rows; its one row says "1 repair queued".
- Needs you no longer keeps showing a row that's already gone, such as a Deferred message not sent after Defer cleared it, and pressing a row that's gone now says so and refreshes the list instead of doing nothing.
- Put in the message box and Copy no longer mark a question answered. It stays open until you send the message, then counts as your pick.
- A chat message no longer marks an agent's card answered or done. Every card (questions, Actions, Reviews) has Reply, and settles only on Done, your Reply, or the agent recording that your message answered it.
- A finished workspace no longer shows "Send 1 task" with nothing to press. It shows Ready to finish with Ask to finish; with the main agent closed, it says so, the button opens it again, and Agents reads closed, not idle.
- Catch up works on the Android app again: its cards, question cards included, draw instead of "This card couldn't be shown", and one card that fails shows one line with Skip while the rest of the deck works.
- Home: a pinned update's Read button no longer draws over the row's time. The title and line now leave room for it.
- Fixed: an open question no longer drops out of Needs you while another agent works or is in Later, a question you put off is never offered through a linked card, and a removed question's old options never come back.
- A Needs-you card that only pointed at an open question ("Waiting on your answer to Q30") now shows that question itself, in the card's place.

</details>

## 2.6.1 (2026-12-05)

One fix for 2.6.0.

- **No more "Stop hook error occurred" under your agents' messages.** Follow-up's turn-end reminders now reach the agent quietly, never cut into your next message, and never pause the workspace as if you had stopped the agent.

<details><summary>Full changelog since 2.6.0</summary>

### Fixes

- Follow-up's turn-end reminders no longer show "Stop hook error occurred" in the chat, cut into your next message, or pause the workspace as if you stopped the agent.

</details>

## 2.6.0 (2026-12-01)

A new workspace view, a redesigned sidebar, agents that show you their work, and lots of fixes.

- **Clicking a workspace in the sidebar opens its new workspace view**, with all you need to run it: PRs and checks, what needs you, each agent's chat with a reply box, your questions, tasks and activity.

![The workspace view in its own tab: the workspace's PRs and their progress, a question waiting in Needs you, and the main agent's chat](https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/fff4f157b61c243b26e30d02c754214d448fbb51/docs/screenshots/follow-up-notes-260-view.png#1120x512)

- **The sidebar got a redesign.** It looks like Paseo's own list, with your pins on top and status counts you tap to filter.

![Follow-up as Paseo's sidebar: status counts under the filter, the Overseer and two pinned workspaces on top, then Needs you](https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/0c9372cdce273746b4afedc333646a09cea9ddad/docs/screenshots/follow-up-notes-260-sidebar.png#321x380)

- **Agents can show you things.** Screenshots, benchmarks, tables or a report show up as cards in the workspace view, by the question they're about.

![An agent's card in the workspace view: before and after latency as bars for p50, p95 and p99, a table of endpoints with the change, and a link to a flame graph](https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/623dd096324dbbe2df5043f2ca116aa252c61627/docs/screenshots/follow-up-notes-260-cards.png#550x441)

- **Works with the Progress plugin.** Its runs show on the agent's line, and their questions and stuck tickets land in Needs you, answerable right there.
- **Ask an agent something** from the panel or Home, or with /ask in its chat; the answer stays in Your questions. Rest the pointer on an agent's line for its latest steps.
- **Works with any agent Paseo runs**, and repairs reach agents Paseo put to sleep.

Agent cards, questions you ask in chat and Follow-up beside the chat can each be turned off in Settings.

<details><summary>Full changelog since 2.5.1</summary>

### Home and Needs you

- What an agent shows sits in the workspace view under its own title: a question's evidence right under Needs you, the rest after your questions. Each one folds, can be opened large, kept or removed with Undo.
- Rest the pointer on an agent's line in the panel or on Home to see what it is doing right now: its current steps, its latest reply and any permission waiting on you. On a phone, tap the line.
- Double-click a workspace in Home to open its chat, including from search results.
- Answering is instant: send, copy or put an answer in chat and the question leaves Needs you, with every count. If the send fails, it comes back with your pick, words and images, the reason, and Retry.
- Runs of the Progress plugin show in Follow-up: the agent line reads the Progress ticket and count, and Progress questions and stuck tickets appear in Needs you, answerable from there.
- Progress questions answer from Home, the panel, Catch up and the phone with Progress's own reply, and Copy gives that same reply.
- Follow-up's pill leaves Progress questions to Progress's own pill while Progress is on, and Activity shows when a Progress run started and finished.
- A one-time line on Home says Progress runs now show here, and Settings → Agents says which plugin's question setting applies to which questions.
- Every section of the workspace panel now collapses, like Agent's tasks, Needs you included.
- The sidebar view and Home each remember their own sort, so the sidebar can show Recent while Home shows Priority. Your current sort stays on both until you change one.
- The sidebar view looks and works like Paseo's sidebar: your Paseo pins are a Pinned section on top, with the Overseer first, and each row adds Follow-up's line under the title.
- Home and the sidebar view share one Display menu: group by status, project or nothing, sort, show the branch name as the title, pick what each row shows, and filter by project or label.
- The sidebar view shows a small row of status counts under the filter bar, like "12 Needs you" and "4 Working". Tap one to show only that status, tap it again to show everything.
- Home's status counts now match the list when a Project or Labels filter is on.
- Every running workspace says what each agent is working on and what it's doing now, on Home and at the top of the panel: "Capping the retry gap 2 of 4 · working 6m".
- A first install opens a welcome popup with what Follow-up does and a Set up button, and setup now runs inside it. Close it any time: Home shows Finish setup, which opens it again where you left off.
- One workspace view in Home's pane, the right side panel and a new main-area tab, laid out from its width (one to three columns). Each agent's Chat section and the reply box sit together, read without waking the agent.
- Opening a workspace from Follow-up's sidebar list opens its view or its main agent's chat (Settings → Inbox & display → Opening from the sidebar and Home); Cmd/Ctrl-click opens the other.
- Permissions appear in Needs you with Allow and Deny; amber now marks only what needs you, and section help sits behind a ? icon.
- Your questions: ask an agent from the panel or Home, or type /ask in its chat, and the answer stays with Done, Reply and Make a task for 30 days.
- An answer you haven't read shows in Needs you and Catch up. When the agent answers in its chat instead, Follow-up keeps its reply as the answer.
- An agent you unarchive and talk to again shows up in Follow-up again: its workspace is followed again, a Done workspace goes back to working when you give it new work, and its questions and decisions reach Needs you.
- When a workspace has an open question, its row, the pill and the pill's popover lead with the question instead of a merged PR, and Sign off steps back below it.
- Home rows say it once: no chip repeats the row's word ("Asks you" beside Question, "Approved" beside Merged), and in a narrow Home the line keeps its words while a failing check's chip stays whole.
- On a phone, Home's status counts wrap onto a second line when they don't fit, so the last one is never cut off at the edge. The Later choices in the pill wrap the same way.
- Agent text shows its formatting everywhere: questions and their titles, agent replies in Needs you, Activity notes, card and PR titles read code and bold instead of raw backticks and asterisks.
- Menus and popovers stay visible above the sidebar footer and other app chrome, flip at window edges, and scroll when space is tight.
- The Overseer on Home shows its recent conversation even while it's resting, read from its saved transcript, the same way an agent's chat shows in the workspace view. It is never woken just to show it.
- The agent peek on Home and in the panel now closes once your pointer is off the line and the peek. Before, it could stay open until you pressed Esc or clicked somewhere else.
- Later is named in Home's item pane at every width, and Catch up's key hint is one quiet "S keys".
- "Needs you" stays on one line in the messages strip, and Merge's blockers read as a plain list ("A missing approval, failed required checks").
- The reply box under Chat keeps your draft per agent through folds, leaving and reloads. On Paseo 0.16 and later its words are the agent's own composer draft, so the chat tab shows the same text; pasted images stay in the box.
- Opening Follow-up asks the server for less: settings, usage and your Linear queue are each read once when Home opens, not two or three times.
- Opening Home, Catch up, Settings or a chat is faster: Follow-up works out what needs you once per change instead of once for every place that shows it.
- Long lists open in pages now. Show all on Activity, tasks, pull requests and the long lists in Home, Settings and What's new shows 25 at a time with Previous and Next, instead of drawing every row and stretching the sidebar.
- Searching a list still finds matches on every page.
- Typing in Home's search keeps up with you: each key shows at once, and only the results whose highlight changed are drawn again.
- A workspace's Follow-up view opens at once, even in a big workspace: it shows what Follow-up already knows right away and fills in the rest, like task notes, in place a moment later.
- Open chat from the workspace view's More menu (Home's pane and the side panel) and the tab's Open chat now dock Follow-up in the side panel beside the chat, like Home's Enter. Before, they opened the chat alone.
- Settings → Inbox & display → Show Follow-up beside the chat: turn it off to open just the chat.

### Questions and answers

- Agents show you what they want you to see right in the workspace view: before and after renders, options side by side, benchmarks, a test matrix, migration steps or a report. It reads on phones too and stays current.
- A question can point at what it is about, so the evidence sits right under it.
- A question you ask an agent in its chat now lands in Your questions by itself: the agent puts it there before it starts answering, and its answer is kept with it.
- The chat shows one quiet line, "Added to Your questions". An answer that arrives while you're looking at that chat counts as read; otherwise it counts once you write in that chat again.
- On the card, a chat answer shows its first 3 lines, with Read all for the rest.
- Brief cards wait until their agent is loaded again, and outdated cards are dropped while waiting.
- Agent status keeps recent history visible in busy workspaces with many withdrawn or removed questions and cancelled or superseded messages. Closed PRs are included in paged history too.
- With a Codex agent, an answer Follow-up keeps from its chat is the whole final reply, without a stray line at the top.
- A question you ask in an agent's chat shows on Your questions without a leading "Also," or similar.
- Recent workspace history stays visible even when current tasks and questions carry long notes. Complete evidence stays available a page at a time.
- Activity shows an answer still on its way as "Sending · <answer>", without a "took" time.
- Question titles start with a capital letter, and a question shows one age everywhere: its row, Catch up and its card agree. On a phone or a narrow panel the age moves under the title so the title keeps its width.
- Enter in Follow-up's reply and answer boxes now works like Paseo's message box: on desktop it sends and Shift+Enter adds a line, or, if Paseo is set to send with ⌘↵, only ⌘↵ (Ctrl+Enter elsewhere) sends.
- The brief card drops lines that only say where it came from, such as "Stated by the agent". A line that says where to act stays, and on phones it shows under the header with no ⓘ to tap.
- Your questions is more compact: Add image and Send are small icons inside the ask field, and the note about where answers land sits behind a ? beside the title.
- More context matches: Add image is an icon inside its field, and its note about what happens while the agent answers sits behind a ? beside its title.
- The agent card in the workspace view has one header line: the agent and its state on the left, the chat's help, fold and open buttons on the right.
- An image you open from an agent's card now covers the whole window, above the other cards, with Previous and Next at the bottom. Before, in the two-column view it opened under the next column's cards, shifted and cropped.
- Agent cards and questions you ask in chat can be turned off in Settings → Agents → Questions. Off, agents aren't given the tool or told about it.
- A numbered or bulleted list in a question now puts each item's words right after its number, not halfway across the card.

### Repairs and PRs

- Repairs now go out on their own to any agent you messaged in the last 3 days, even one Paseo has put to sleep. Before, most repairs waited because the agent had been idle for an hour.
- At most 2 repairs run at once across your workspaces, so waking agents never overloads Paseo. The rest go out as those finish. Change both in Settings → Following → Advanced.
- A closed pull request now counts as done everywhere: it sits with finished work, fills the progress bar in a muted tone, and the counts say how many merged and how many closed.
- Codex agents get Follow-up's end-of-turn reminders before you approve its hooks in Codex's /hooks: they come as a message after the turn. Setup's checks say how to approve the hooks.
- In a short window, such as a phone turned sideways, a dialog's buttons stay on screen. Open on GitHub, Turn on, Rename and Send to agent sit under the content, which scrolls.
- Dispatch sends a GitHub issue or PR to the project that has its repository, and asks when none does, instead of guessing the last project you used.
- Dispatch shows the workspace already working on a GitHub issue or link you paste.
- The Auto-send switch has one name everywhere, and Settings says the default is for new workspaces.
- A PR whose required checks never started says "Checks not started" instead of "Waiting on CI".
- Scheduled check-backs and requested checks results now arrive after an hour idle, even when Paseo has unloaded the agent. Archived workspaces and agents still cancel delivery.
- A workspace waiting on a person says what part waits, such as part of the conflicts on a pull request, instead of repeating "waits on a person".
- The pull request chip counts every PR with failing checks, including one whose latest GitHub read was incomplete.
- Agent lines and pull request rows share the same status words and name the repository for PRs outside the workspace’s own repository.
- Internal: CI's scale check is steadier.

### The Overseer and AI priority

- Every helper and agent feature now works with any agent provider Paseo runs, not only Claude Code and Codex. With only Pi or OpenCode you get AI priority, Compass, Summaries' linked items, turn-end reminders and waiting for long commands.

### Providers and helper agents

- Setup lists only the providers you have or use, never Claude and Codex as missing.
- Settings → Agents → Show Progress runs turns it off.

### Agents and tools

- When a workspace is still archived, an agent's tools tell it so and what to do instead of quietly doing nothing.
- An agent that calls a Follow-up action from the command line where it can't run is now told why and where to run it, instead of "Unknown tool".
- Agents load far fewer of Follow-up's tools: each gets what its role uses and looks up the rest, so a main agent's tool list is about a quarter of its old size.
- Background jobs reliably report their result after the agent’s shell closes, including on Codex and the desktop app.

### Setup, Settings and updates

- The plugin listing keeps requirements and setup guidance without repeating installation instructions.
- The workspace view has one settings gear; Follow-up settings is also in its More menu.
- On a phone, Settings scrolls the tab you're on into view instead of leaving it cut off at the edge.
- Settings reads more plainly: the Compass warning says why in everyday words, and a few labels and notes were tidied.
- Agents can update a task by the short start of its id, and a wrong id now lists the open tasks to pick from instead of a dead end.
- What's new is wider on desktop, so screenshots in the notes are easier to read. It still fits small windows, and phones keep the full-width sheet.
- Progress 1.19 runs show correctly: when Progress rewrites its run file to keep only a job's latest report, Follow-up reads the new file again instead of losing the update.
- A release candidate now opens What's new with its version's notes, as a stable release does. Betas stay quiet.

### Performance

- Agents spend less of their context on Follow-up: its instructions are given once per session, not again after every compaction, every resume or, on Codex, every turn.
- Opening a workspace's Follow-up panel downloads its details once instead of two or three times, so a phone does much less work in the seconds after it opens.

### Phone

- Before and after images compare at a glance on a phone: one switch flips them in place, or press and hold the image.
- Dispatch on a phone asks for the project above the actions.
- On a phone, tapping an agent line in the side panel opens what the agent is doing, as it does elsewhere, instead of only selecting it.
- Catch up's button says what it counts ("Catch up · 6 asks"), and on a phone its bottom bar names each move.
- On a phone, Report an issue keeps Cancel and Send pinned at the bottom instead of below the fold.
- Rotating a phone or tablet, or resizing a window past the phone width, keeps open sheets and typed drafts instead of closing and clearing them.

### More

- You can see at a glance whether it is still current: a live dot while the agent works, an amber note when it stopped, and a thin edge on rows that just changed.
- Typing `/` in an agent's reply box lists that agent's commands and skills, like Paseo's own composer. Use the arrow keys and Enter or Tab to pick one, or Esc to close the list.
- Agents on Copilot, Cursor, Kimi, Kiro and other ACP agents now get Follow-up's instructions too.
- In Paseo's desktop app, a localhost link (such as http://localhost:8787) opens in Paseo's own browser, in its workspace, so it reaches pages served on the machine your agents run on. Other links still open in your browser.
- A collapsed section still shows its count and a short line, and stays as you left it on this device.
- Report a bug about a workspace from its ⋯ menu. The agent that files it looks at that workspace to diagnose, and the public issue gets only counts and states, never names or text.
- Pin to top and Unpin are in each row's menu, and the Running group is now called Working.
- Agents can name what they're working on, with the steps before and after it, when they sync. Nothing is shown when they haven't, and the line costs no AI.
- Internal test cleanup waits for Compass reads to finish.
- Disabled actions look disabled; "which project?" is muted.
- A project that isn't a Git repo starts in its folder.
- Bold around inline code at the start of a bullet now reads bold, not wrapped in asterisks.
- Codex agents are now reminded to say what they need from you when a turn ends, the same as Claude Code agents.
- A button you can't press yet is grey instead of a faded green, and drops its keyboard hint.
- Report a bug and Report an issue are one name: Report an issue.
- Recent steps shows agent replies and your messages as formatted text: inline code, bold and italics, links, lists, quotes and code blocks, instead of raw Markdown marks.
- Chat has a steady height and scrolls inside: it stays on the newest step (Latest takes you back if you scrolled up), Show earlier messages reads further back without waking the agent, and Show more opens a long message in place.
- Chat's header has a button that opens the agent's own chat tab. Beside that agent's chat, the side panel leaves Chat out, since the chat is already on screen.
- The reply box grows with what you write, then scrolls; on desktop you can also drag it taller.
- Reporting a bug about a busy workspace works again: the agent gets a short view of that workspace (open work in full, finished work as the newest few and a count) instead of a reply too big to read.
- While a workspace's Follow-up tab is showing, the side panel shows one line (its title and "Showing in the tab") instead of a second copy of the view. Behind another tab, the panel shows the full view.
- Typing `/` in a reply box no longer stretches the chat card: the command list now floats over the chat just above the box (or below it when there's no room above), and the box keeps its place and its keys.
- `/` now works mid-message too, after a space or a new line, as in Paseo's own composer: it lists the agent's skills, and picking one replaces just that word and keeps the rest of your message.
- Code in agent text draws in a monospace font on Linux, where it could fall back to a proportional one.
- What an agent shows you in the workspace view has a small ? beside its ⋯ menu. Hover or tap it to see which agent made it and that Remove in the ⋯ menu takes it away.
- Images you attach to a reply and New's dialog open the same way, at the top of the page.
- When Follow-up can't reach Paseo, its log and Report an issue's diagnostics now say why instead of "unreachable" or "unknown".

### Fixes

- An agent that asked through Progress, or only updated its Progress run, no longer gets the turn-end reminder.
- The larger view no longer fails when Spec, agent and recovery is open.
- A row that waits on someone else now says who: Reviewer or Person, instead of Blocked.
- An image attached to a message now shows as a small thumbnail in Chat, Recent steps, Your questions and every other place Follow-up shows an agent's or your words, instead of a raw image link. Click it to see it larger.
- When the image is no longer on the host, or comes from the web, it shows as a quiet "Image" chip; a web image opens in your browser instead of loading by itself.
- Waiting for checks no longer reports a result right after a push from the previous commit, or before the new commit's checks start. When a repository runs no checks, it says so.
- Done no longer waits for the agent to explain why a pull request was closed.
- When an agent compacts its conversation, Follow-up no longer marks it finished or replaces its last ask. The ask stays open as it was.
- A suggested project no longer flips after Paseo starts.
- The amber mark on blocking rows is one per row, so two asks side by side no longer read as one bracket; the sidebar view's group heads match Home's, and the Overseer row has one subtitle everywhere.
- On a phone, the keyboard no longer covers what you're typing: the Overseer's reply box, Home, the workspace panel and Settings move up above it, like Paseo's own message box.
- With another plugin that asks you questions, an agent no longer asks the same decision again as a Follow-up card at the end of its turn.
- A waiting task's line no longer repeats what it waits for when its title already says it.
- A question in the chat now shows its note, links and task, the same as in the panel.
- Recent steps is now called Chat, and it no longer collapses and loads again: folding, unfolding and the card moving column keep the messages on screen and refresh them quietly.
- Reporting an issue through an agent no longer files the same report twice. A repeat points at the issue already filed, and a lost answer from GitHub is checked before anyone is told nothing was filed.
- Answering, dismissing or scheduling through an agent no longer returns the whole workspace's history.
- On a phone with a large font size, Home's search hint no longer breaks onto a cut-off second line. A field too narrow for its hint shows a shorter one, like "Search or ask".
- Opening a workspace on its agent's chat now docks Follow-up in the side panel beside it, from the sidebar list and from Home. Home no longer opens a second Follow-up tab next to the chat.
- Filtering the sidebar now shows the same results as Home's search: one list, closest match first, archived workspaces included.
- A repair the agent is already working on now says "Sent", and the line above the repairs names the agent once instead of repeating its name on every row.
- An agent that asks you something through another plugin's question tool is no longer told to sync Follow-up for that turn on providers without Follow-up's hook.
- Waiting for checks no longer reports on a commit you already replaced. A result that waited for the agent's turn to end is dropped if a newer commit was pushed meanwhile, and the wait carries on to the new one.
- Follow-up stays quieter while you read: it no longer resends whole workspaces every time it checks your pull requests, so taps and scrolling no longer stutter when a check lands, most of all on phones and in big workspaces.
- Busy workspaces load faster: the app no longer downloads a workspace's whole question and message history to draw it.
- Picking or closing a question in Needs you no longer redraws the whole workspace view on the desktop: only the card you touched changes.
- A card in the workspace view that can't be drawn now shows "This card couldn't be shown" with the reason, and the rest of the view keeps working, instead of the whole Follow-up tab failing on a phone.
- Follow-up now connects when Paseo listens on a socket path, so answers and repairs no longer stay queued as "Paseo unreachable".

</details>

## 2.5.1 (2026-11-28)

One fix for 2.5.0.

- **Follow-up keeps working with Tailscale on.** With Tailscale on, Paseo listens on more than one address and Follow-up's tools failed to connect. Follow-up now uses Paseo's main address.

<details><summary>Full changelog since 2.5.0</summary>

### Fixes

- Fixed Follow-up’s tools failing after turning on Tailscale in Paseo. Follow-up now connects to the main address when the host listens on several addresses.

</details>

## 2.5.0 (2026-11-26)

Send a task at the time you pick, and read every release in one scroll.

- **Tasks can go out at a set time.** Pick At a time in Send on a schedule, or let an agent set its own check-back. The task reaches the agent once at that time, even with Auto-send off.
- **What's new is one scroll, like Paseo's.** Every version newest first, with its date and an Installed tag on yours. Nothing to open, and each version's full changelog is one click away on GitHub.

<details><summary>Full changelog since 2.4.2</summary>

### Repairs and PRs

- A task can be sent to its agent at a time: pick At a time in Send on a schedule, or let an agent set its own check-back. It arrives once at that time, even with Auto-send off.

### Setup, Settings and updates

- What's new is one scroll: every version's changes, newest first, with its date and an Installed tag on yours. Nothing to open, and each version's full changelog is one click away on GitHub.

</details>

## 2.4.2 (2026-11-26)

A shorter, current plugin page.

- **The plugin page says what Follow-up is today:** one inbox for every agent, what it does, how to install it, and a link to what it reads and writes.

<details><summary>Full changelog since 2.4.1</summary>

### More

- The plugin page is short and current: what Follow-up does today, how to install it, and a link to what it reads and writes.

</details>

## 2.4.1 (2026-11-26)

Two fixes for 2.4.0.

- **The search key always lands in the search.** Holding it a moment or typing before Home has drawn no longer leaves the cursor outside Home's search, and what you type goes into it.
- **What's new shows its bold.** The bold leads in release notes now reach the app, on desktop and on the phone.

<details><summary>Full changelog since 2.4.0</summary>

### Home and Needs you

- The search key now always puts the cursor in Home's search, even when you hold it a moment or start typing before Home has drawn. What you type goes into the search.

### Setup, Settings and updates

- What's new shows the bold in release notes. 2.4.0's fix dropped it on the way to the app.

</details>

## 2.4.0 (2026-11-26)

Start new work in one step, rank it by what the people you follow ask for, and use Follow-up with any agent provider, GitHub or not.

- **Dispatch starts new work** from a Linear issue, a link or a sentence: Follow-up makes the workspace, starts the agent and tracks it. Agents and the Overseer can start work too once you agree.
- **Compass ranks by what matters to your team.** Pick the people and sources whose words set your priorities. AI priority ranks by them, and the morning brief shows what moved in your Linear queue.
- **Any provider, GitHub optional:** agents on OpenCode, Pi, Copilot, Cursor and more get Follow-up's tools, and everything but the PR features works without the GitHub CLI.
- **PR statistics** show who opens, merges and reviews PRs, and how long PRs wait for a first review, for the repositories you turn on.
- **Setup fits your machine:** it skips what you can't use, shows each helper agent on one line, and its tour covers Dispatch.
- **Paste or drop images** into replies, Dispatch and the Overseer. Agents wait for CI without polling GitHub, and tasks come due on their own. Plus many smaller fixes.

<details><summary>Full changelog since 2.3.0</summary>

### Dispatch

- Dispatch: start work from your Linear issues, a pasted link or a sentence. Pick an action (Create PR, Plan as artifact, Investigate and more) and Follow-up creates the workspace, starts the agent and tracks it.
- Open Dispatch from Home's button, the sidebar's Dispatch row, ⌘K (typing "new" finds it too), or its key from anywhere: ⌘⇧N in the desktop app, ⌘⇧O in a browser tab (Settings → Display).
- Agents can start new work for you from a Linear issue, a GitHub issue or PR, a link or a sentence: they show what they would start and where, and start it only once you agree. A start can be undone for 10 minutes.
- The Overseer now starts new workspaces the way Dispatch does, so it picks the project your team's work usually goes to and says why.
- Home shows what Dispatch just started, with Undo for 10 minutes.
- In Dispatch's text box, Shift+Enter starts a new line, and the arrow keys move through a task of more than one line. Search all of Linear runs from its row.
- Dispatch's text box is the main element now: wide, at the top, and it grows as you write.
- Dispatch suggests only issues you could start. An issue another workspace already has, linked or with a PR that names it, folds into one row at the end of My issues, and Enter there opens that workspace.
- Settings → Dispatch: reorder, hide or reset its actions, pick which project each Linear team's work goes to, and set the base branch per project.
- Settings → Agents → Dispatch picks the agent Dispatch starts; it's the Overseer's until you choose one.
- The sidebar's Dispatch row is optional: switch it off in Settings → Dispatch. Dispatch stays on Home, in Command-K and on its key.
- Settings → Dispatch suggests hiding Paseo's own New workspace row, since Dispatch starts workspaces too.
- A new agent's first message is short: the issue, a line to read all of it itself, what to do, and your own words. Neither Dispatch nor the Overseer pastes the issue's description into it any more.
- Dispatch's first message to the agent no longer repeats your words, and branch names end on a whole word.
- Typing in Dispatch no longer makes the preview flicker, and a project or agent you picked stays while you type.
- On a phone, Dispatch's other actions wrap instead of cutting off their names.
- The Overseer starts only the issues you approved: picking Skip for one decision on its card keeps that issue from starting.

### Compass and the morning brief

- Compass: pick the people whose words set your priorities, like your product lead's DM. Each workday morning Follow-up notes what they asked for, in their words, and AI priority ranks by it.
- Settings → Compass is one list of everything that sets your priorities, the people you follow and your Linear queue, chat, calendar, mail and review requests, each with its role.
- Settings → Compass reads as one list: every source and built-in input has the same row, Add a source sits right under your sources, and Connections no longer repeats a row's failure.
- Compass reads more than chat: a doc or a notes file on this machine, a Linear project or milestone, a GitHub label or milestone, and your calendar's meetings, which date the work they match. Trackers and calendars need no model.
- A Compass source can read everyone in a team or customer channel, the newest 40 messages each read, and your reading notes can narrow it.
- Tell Compass how to read each source in your own words ("P0 means today"), and teach it your names for things with a glossary. Agents can set it up for you too.
- Compass also reads during the day while Follow-up is open: every 2 hours by default, or set it in Settings → Compass → When. The Overseer now knows what Compass heard.
- Compass on screen: the panel's new Why it matters shows where AI priority ranks the workspace and the notes behind it, with the quote, who said it and until when.
- From a Compass note you can open the message, ask the Overseer about it, tell the workspace's agent, change its date, move it or unpin it. An agent can pin a note in your words.
- Home's reason line and Catch up show a workspace's Compass note with the compass glyph.
- When someone you follow in Compass says an issue nobody has started is urgent, it shows in Needs you as "Nobody's on it", beside issues raised in your Linear queue. Less urgent ones sort first in Dispatch, with who asked.
- This week's plan comes from Compass: give a source Posts the plan and the newest plan they share is picked up as soon as Compass reads it, with how many items have no issue. Find it for me's person and channels move over on their own.
- In Settings → Compass, pick where this week's plan comes from. Find it for me looks for the newest artifact link from the person and channels you pick, or paste a link, or turn it off.
- When no plan shows up this week, the brief keeps last week's and says so, with a field to paste the new link.
- This week's plan is read and never changed: Follow-up now refuses any attempt to publish, edit or delete the plan, whatever the plan's text says.
- The morning brief shows what moved in your Linear queue since you last read it: new urgent issues, raises, due dates that moved, and issues that left. Urgent issues with no workspace come with Create PR and Plan right there.
- The morning brief says what Compass heard since you last looked, in the same "Since" block as your Linear queue, and Home's brief line says who it heard from.
- Follow-up reads your whole Linear queue every workday morning, not just the 75 newest issues, and tracks what changed: raised from Low to High, new and urgent, a due date moved, or left your queue and why.
- AI priority weighs what changed in your Linear queue, and an urgent or newly raised issue with no workspace shows as not started.
- Choose which Linear states count as your queue, when the morning sweep runs, your time zone and your workdays. Agents can change these too.
- The morning sweep and AI priority's hours follow your own time zone and its usual working week. Agents can read the queue and sweep it.
- "47 issues by priority" opens your whole queue, grouped by priority, with No workspace and Changed filters and Start… on every issue.
- Your Linear queue shows who opened each issue and how long ago, or "opened by you" for your own. Hover for the exact date and time.
- An issue raised to Urgent or High that has no workspace shows in Needs you until you start it or remove it.
- A raised issue that already has a PR in a workspace no longer shows in Needs you.
- Settings → Compass now lists every source the brief reads: your issue tracker, chat, calendar, GitHub and Paseo, each with what it adds and whether it's working. Mail is there too, off until you turn it on.
- The brief now reads today's meetings, and you can pick how far back it reads chat (24, 48 or 72 hours). Agents can turn sources on and off too.
- A source that failed says why and offers Retry. One that needs a sign-in tells you where to sign in.
- A server the morning brief doesn't know can still feed it: turn on Ask for it in Settings → Compass → Sources. Preview what it would find first, then turn it on.
- Ask uses a fast model to pick a few read-only lookups each morning and sums up what needs you. Every lookup is checked first, and it never changes anything.
- Follow-up finds each source by the tools mcpproxy offers, so a renamed server still works. It only ever calls read-only tools.

### Any provider, GitHub optional

- Follow-up now works when your agents run on OpenCode, Pi, Copilot, Cursor or any other provider Paseo supports, not only Claude Code and Codex: they get Follow-up's tools, the Needs you call and, on Paseo 0.17, its instructions.
- Helper agents never default to a provider you don't have: with no Claude installed, summaries, AI priority and the Overseer run on what Paseo has. Settings → Agents says in one line what agents on other providers don't get.
- On a provider other than Claude or Codex, jobs that read other people's words no longer run there, and Settings → Agents says which.
- On Paseo 0.17, agents get Follow-up's standing instructions once, in their system prompt, so Codex agents no longer get them repeated with every message.
- On Paseo 0.17.2 and later, a message Paseo holds until the agent's turn ends reads "Queued", and a message that had to stop the agent's turn says so.
- A new agent in a project Follow-up follows by default now gets Follow-up's tools from its very first session, and starts a little faster.
- GitHub is now optional. Without the GitHub CLI, workspaces, Needs you, questions, Catch up, the Overseer, tasks and Compass all work, and setup offers GitHub instead of failing.
- Each GitHub feature (PR status, merge, reviewers, waiting for checks, PR stats) says in one line what's missing and how to turn it on. Installing and signing in is picked up without a restart.
- While GitHub is off, a workspace's Refresh checks for it again at once.
- Setup skips steps with nothing to set on your machine, says Follow-up works with every agent Paseo runs, waits for a provider still loading, shows each helper as one line with Change, and its tour shows Dispatch.

### Home and Needs you

- The search shortcut (⌘⇧K by default), ⌘K "Follow-up: Search" and / now always put the cursor in Home's search, also from Catch up, PR stats or Settings, while Home is still loading, and when you opened Home before.
- On Paseo 0.17.1 or newer, Done shows as a green badge on the workspace's sidebar row instead of a label, with its own switch in the sidebar's Show menu.
- Archive a workspace from its row menu. It asks first and says what archiving does to that workspace, such as uncommitted changes in its worktree being lost.
- The row menu no longer offers Copy PR link.
- A closed agent's real ask with nothing new for 3 days moves to a folded Older group under Needs you, out of the count. It comes back if the agent runs again.
- Needs you no longer lists closed agents' flags that ask nothing, or flags from archived workspaces.
- The chat's "No ask stated" card now points at what Needs you is waiting on instead.
- An ask shows once in Needs you: when the agent's note at the end of its turn is about a blocked task, it folds into that task's card instead of sitting beside it.
- A blocked task that needs you to do something, not decide, now has a Done button instead of asking you to write a decision.
- Done on an action card is one click everywhere: the panel, Home and the chat card show one Done button, with Add note and Reply instead beside it, instead of an option to pick and then Send.
- On an action card, Sign off shows ✕ instead of ✓ and is never the main button, because Done is what tells the agent. The card has no Q1 chip.
- On an action card, Add note and Reply instead fit beside Done in the narrow panel. Done keeps its Ctrl ⏎ hint where there's room, and Ctrl+Enter sends Done on the chat card too.
- Sign off & next and `/ok next` skip the rows Needs you no longer shows.
- Report an issue and Rename title with AI also open on the screen you're looking at.
- Home with nothing followed offers Dispatch on desktop too.

### Agent's tasks

- Tasks no longer sit forever as "Manual". Each task now says what moves it: waiting for its pull request, due because it merged or deployed, due because you answered the question it waited on, or a re-check date.
- When a task comes due, its agent is reminded at the end of its turn to do the check and close it, or to set a new re-check date. It is reminded at most twice, and nothing is closed for it.
- A due task the agent ignores twice shows as stale. Finished tasks are cleared from storage after 30 days.
- The workspace panel's Tasks card is now "Agent's tasks": one line by default ("6 open · 2 due · 1 stale"), amber only when the agent let a task go stale. Open it to see what moves each task, due ones first with the agent's note.
- The workspace panel's header line names the task the agent owes next, and question cards in the panel show the question before its context.
- In the workspace panel, the next message to the agent and the PR repairs in it have their own card, and finished tasks are listed in Activity.
- Polish in the workspace panel: stale tasks are a clearer amber in light mode, "in Activity" under the tasks is a link, the Questions tab counts only real questions, and a question without options just asks for your answer.
- Adding a task that looks like one already open no longer makes a second copy. The agent gets the open task's id and updates it, or says it really is a separate task. Repeating its own exact title updates that task.
- The Follow-up skill no longer tells agents that tasks are manual. It says what the tool says: a task comes due when its pull requests merge or deploy, or on its re-check date.
- A task waiting on your decision no longer shows a second card for a question you already have or answered. The task shows which question it waits on, and an extra card from before closes as "Already asked as Q1."

### Repairs and PRs

- What Follow-up sends the agent (conflicts, review comments, failed checks) now reads "repairs" everywhere: Messages, Needs you, Home, Activity, Settings. "Tasks" means only the agent's own to-do list.
- When an agent says part of a repair waits on a person, such as one review thread that needs the reviewer's call, that part shows in Needs you and on the workspace's Home row, with Open #N and Hand back to agent.
- Later messages tell the agent to leave a part that waits on a person and count only the threads it acts on. An agent that says it is already on it keeps the part.
- An agent can say it is already on a repair. Follow-up then waits for that work instead of sending the same items again, and it no longer shows as a failure.
- A review that keeps getting new comments no longer sends "do this" then "never mind" seconds later: the agent gets an update saying what is new, and only a review that is really gone reads "No longer needed".
- Repairs keep going out on their own when a subagent is stuck in an error or never goes idle, and older stuck or duplicate repairs tidy themselves up after the update.
- Agents wait for CI without polling GitHub: they ask Follow-up once and get one message when the checks finish, so your GitHub limit lasts longer.
- Activity says which PR changed on GitHub ("#12 changed on GitHub") instead of "1 repair updated on GitHub".
- Long stacks are easier to scan: the stack bar groups PRs instead of drawing a thin line, and the Pull requests list folds runs of PRs that are just in review, so the ones that need fixing stay in view.
- Home's PR chip and the panel's status line now show the worst PR in a workspace, so a failing PR further up a stack is never hidden behind a green check.
- Home's PR chip now counts the PRs with failed checks, the same number the panel's status line shows.
- A PR that holds a merge now says "checks failed", in the same words as the PR rows.
- On a phone, the stack bar is no longer a row of tiny tap targets. Tap the PR rows below it instead.
- Home and the workspace panel stay fast on stacks with hundreds of PRs.
- Add reviewers asks the people the row names in one click, with no sheet in between. Click it on several rows in a row: each one goes out, and the rows stay where they are.
- Send to Paseo can now show when a PR's agent is closed, instead of the PR looking like nobody owns it.
- Send to Paseo can color its button by how a PR's workspace is doing (needs you, working, ready to merge), using the same colors as Home.

### PR statistics

- PR statistics: see who opens, merges and reviews PRs, and how long PRs wait for a first review, per repository you turn on. Open it from Home's header icon or ⌘K "Follow-up: PR stats".
- Sort the PR statistics leaderboard by PRs opened, merged, wait for a first review, reviews given or review turnaround, for this week, last week, 30 or 90 days. A person opens their PRs and the reviews they gave.
- Turn PR statistics on per repository in Settings → Following → PR statistics. It reads GitHub slowly in the background, stops whenever GitHub's limit runs low, and stays on this machine.
- Turning on PR statistics works while your machine is busy: the cost estimate still loads, and if it can't, the dialog says why and still lets you turn them on.
- Refresh on the PR stats page and on a workspace reads right away even when the machine is busy; only background work waits.

### Images

- Paste or drop images into Dispatch, the Overseer, More context, question and brief answers, and reply boxes on desktop. They go to the agent with your words.
- Every field that takes images has an Add image button that opens your file picker on desktop and in the browser.
- Each attached image shows as a small thumbnail you can remove. Past six images or 5 MB, or for an agent that can't read images, the field says so before you send.
- Agents can attach image files too when they answer or start work for you.

### Fixes

- What's new shows the bold in release notes, and a version's one-line preview no longer shows markdown.
- Dispatch opens again after you visit Home a second time. It used to land on Home with nothing open.
- Asking the Overseer to start workspaces in chat works again, including "create workspaces for these" with several issues. It no longer asks you again on a card.
- Workspaces with very long stacks work again: PR status, Merge when ready and Add reviewers no longer fail with "Too big: expected array to have <=50 items" past 50 PRs.
- When Follow-up does hit one of its own limits, it says what didn't fit in a plain sentence instead of showing raw error data.
- With a row menu open, Enter no longer opens the selected workspace behind it.
- A workspace whose agent is working again no longer sits in Needs you as "Finished · No ask stated".
- Follow-up gives back memory more reliably once a busy stretch is over.

</details>

## 2.3.0 (2026-11-22)

Clear what doesn't need you, find the workspace you meant, and spend far less of GitHub's limit.

- **Dismiss anything in Needs you**, questions included, with the small × in its corner. Remove and Keep sit side by side, the agent isn't messaged, and Undo brings it back. A removed item returns by itself when something about it changes.
- **Search finds what you meant**, even typed on the wrong keyboard layout, in any language. Search from anywhere is now ⌘⇧K (Ctrl+Shift+K), since Paseo 0.17 uses ⌘/.
- **Ask for More context anywhere:** the panel, Home, the question dialog, the chat pill or your phone.
- **Repairs reach your main agent as soon as it's free**, even while its subagents keep working, and a waiting repair says what it's waiting for.
- **Far less of GitHub's limit:** Follow-up reads a PR in full only when something on it changed, and pauses its checks if the limit runs low.
- **Settings are tabs** on Follow-up's own settings page on Paseo 0.16 and later, and Home lists its keys when you press S. Plus many smaller fixes.

<details><summary>Full changelog since 2.2.0</summary>

### Home and Needs you

- Dismiss anything in Needs you with the small x in its corner: an agent's ask, a merge or reviewers ask, repairs waiting on you, and the rest. The agent isn't messaged, and Undo brings it back.
- On Home, Enter opens the selected workspace's chat however you picked it, including pressing Enter again right after a search. O does the same, as in Catch up.
- Press S on Home (or the keyboard button by settings) to see every Home key.
- Ask for more context on a question from the panel, Home, the question dialog, the chat pill or your phone, not only in Catch up. The answer shows on the question wherever you look at it.
- Search finds workspaces typed on the wrong keyboard layout, with a quiet hint and your text kept intact. Desktop uses physical keys; Hebrew and Russian also work on phones and pasted text.
- On Paseo 0.16 and later, Follow-up's settings categories (General, Following, Reviewers, Agents, Inbox & display) are Paseo's own tabs on the Follow-up settings page, and every Settings link opens the right one.
- When the agent says only a person can move something, such as a stale review the reviewer must re-review, Needs you shows it as that PR waiting on its reviewer, with Ask for re-review, instead of "The tasks didn't finish".
- Search from anywhere is now ⌘⇧K (Ctrl+Shift+K): Paseo 0.17 uses ⌘/ for its model picker. If you picked ⌘/, you’re moved to ⌘⇧K; change it in Settings → Display.

### Questions and answers

- A dismissed item comes back by itself when something about it changes, like a new push or a new failure. In Catch up, Shift+D dismisses any card.
- The card for a new agent or workspace stays after it's created and opens it.
- With Claude agents, the Done card and a question's number now show in the chat.
- When the limit runs low, Follow-up pauses its checks and leaves the rest to your agents. The Pull requests card says when it updates again.

### Repairs and PRs

- Repairs reach your main agent as soon as it's free, even while its subagents keep working.
- A waiting repair says what it's waiting for, like the main agent's turn, a permission prompt or Session Guard, and Send now still sends it the moment the main agent is free.
- Follow-up checks your PRs with a small fraction of GitHub's hourly limit, even with lots of PRs: it reads a PR in full only when something on it changed.

### Setup, Settings and updates

- The panel's Project settings button now opens Following.

### More

- Keep is where the keyboard lands, so pressing Enter twice never removes anything, and neither does a double-click on the x.
- Dismissing asks for a second click on the same spot, so a stray click doesn't dismiss anything. The first click turns the x into a small red Dismiss button; clicking elsewhere, Esc, or waiting a few seconds puts the x back.

### Fixes

- Dismiss a question that no longer matters. The agent isn't messaged, and Undo brings it back. In Catch up, Shift+D does it.
- Removing an item from Needs you now shows Remove and Keep side by side, so backing out is one obvious click.
- A removed item now says Removed everywhere you see it, on its card and in question history, matching the toast.
- Needs you no longer shows a repair that stopped mattering: once its PR merges or the problem is gone, it clears on its own.

</details>

## 2.2.0 (2026-11-18)

Catch up walks you through everything that needs you, one card at a time.

- **Start Catch up from Home or ⌘K.** On a phone, swipe left to skip a workspace or right to go back; Skip on the bar skips one card. On desktop, use the keyboard and queue beside the card.
- **Ask for More context** right on a card. Your workspace's agent explains it, and the card comes back with the answer. More context and Later open beside the card, above the bar on a phone.
- **Write your own answer in one step:** pick Something else, type, and send. Use Add note to explain a picked option.
- **See what's new after stable updates.** Turn off Show What's new after updates in Settings → General if you prefer. Home also announces every available stable version when Updates is set to Tell me.
- **Steadier answers:** your field and Send stay above the phone keyboard, and unconfirmed messages keep checking and retrying, including answers an older version gave up on. Plus many smaller fixes.
- Follow-up has a new icon.

<details><summary>Full changelog since 2.1.0</summary>

### Home and Needs you

- Catch up has a key for every move on desktop: A–H pick, W writes your own, ⌘↵ sends, J/K skip and go back, M asks for context, L later, O opens the chat, R the queue. S shows them all; X leaves.
- Catch up: once a question has an answer, Send to agent is on the move bar. More context and Later open right where you are, a sheet above the phone's bar or a popover on desktop, never below the card.
- Agents can ask the card's workspace main agent to explain it in plain words, and read what Catch up will show you next. The answer comes back on its own, with no waiting around.
- Catch up walks everything that needs you one card at a time, from Home's "Catch up · N" or ⌘K. Ask for more context and the deck moves on; that workspace comes back as your next card with the answer. Desktop shows the queue beside the card.
- On a phone the card follows your finger: drag left to skip the whole workspace (shown underneath), right to go back, or let go early and it springs back. Skip on the bar skips one card.
- Skip workspace, at the top right of the card beside the workspace name, skips every card of that workspace at once (Shift+J on desktop).
- More context asks the workspace's main agent, so its answer lands on the card.
- Catch up's Skip says what it skips ("Skip question", "Skip permission") and that the card comes back after the rest.
- On a phone, what you type and its Send button stay on screen. While you write an answer or a note, Sign off and the reply box step aside and the page scrolls the field above the keyboard.

### Questions and answers

- A note on a picked option opens with Add note and says which option it goes with.
- Answers that an older version gave up on go back to checking after the update.

### Repairs and PRs

- A message to a busy agent, or one Paseo kept refusing after a crash, now still reaches the agent: Follow-up checks the agent's chat more thoroughly and sends again when it isn't there.

### Setup, Settings and updates

- Follow-up has a new icon.
- What's new now opens after any update that brings new release notes, not only a major one. Betas still install quietly.
- Don't want it? Turn off Show What's new after updates in Settings → General. Release notes stay one tap away.

### Fixes

- Follow-up now sees a Graphite sign-in made with newer gt versions.
- Home now says when any new stable version is out, including minor and patch releases, if Updates is set to Tell me. Betas stay in Settings → General.
- Writing your own answer to a question is one step everywhere. Pick Something else, type, and send. The box no longer sits there as a note before you pick anything, in the panel, on Home or on a phone.
- An answer Follow-up couldn't confirm no longer ends as Failed and waits for you. It keeps checking the agent's chat and sends it again once the chat shows it never arrived.

</details>

## 2.1.0 (2026-11-17)

Answers reach the agent even when Paseo is busy, search is one key away, and artifact links have their real names.

- **Answers reach the agent on their own.** They wait in a queue and retry until they land, even while Paseo is busy or unreachable, without arriving twice. The card says when the next try is.
- **⌘/ opens Follow-up search from anywhere** (Ctrl+/ on Windows and Linux). Walk Home and the sidebar view with ↑/↓ or j/k, and Enter opens the chat.
- **Find things faster:** search inside a workspace's Pull requests, Tasks and Activity, and the sidebar filter puts name matches first.
- **Artifact links show their real names** instead of "Untitled artifact", or where they came from and when if the name was never seen.
- **New:** Follow-up's own icon, a resizable side pane on Home, the Overseer in the sidebar view, and Report an issue can start in a new workspace.
- **Steadier and lighter:** Follow-up starts on its own after Paseo restarts, keeps one connection to Paseo, gives memory back after a busy stretch, and tells you when it can't save instead of failing silently.

<details><summary>Full changelog since 2.0.1</summary>

### Home and Needs you

- Follow-up has its own icon now, in the sidebar, the workspace header button and the panel tab, instead of the pull request icon. While a workspace needs you, the icon's dot turns amber.
- Walk Home and Follow-up's sidebar view from the keyboard: ↑/↓ or j/k move between workspaces, Home and End jump to the ends, and Enter opens the chat.
- Drag the line between Home's list and the right-hand pane to make the pane wider or narrower. Follow-up keeps the width you pick, and on a keyboard you can move it with the arrow keys.
- Press ⌘/ (Ctrl+/ on Windows and Linux) anywhere in Paseo to open Follow-up Home with the cursor in its search, even while you're typing a message. Pick another key, or none, in Settings under Inbox & display.
- Search inside a workspace's Pull requests, Tasks and Activity: the search icon in each section's header finds a PR by number, title, branch or failing check, a task by its title or evidence, and anything in Activity, including folded items.
- Filtering the sidebar list puts workspaces whose name matches first, then matches in a branch, PR or linked item, then matches elsewhere in the row.
- On a narrow Home list, a row's badges and pull request chip now make room (shortening, then hiding the least important) instead of covering when the row last changed.
- A task scheduled for a time now starts at that time, not up to a minute later.

### Questions and answers

- Sending repairs answers at once, even when Paseo is slow. Follow-up queues the message and sends it as soon as the agent is free; the message line says why it's waiting.
- An answer and the repairs waiting for the same agent now go together as one message, so the agent wakes up once instead of twice.
- Your answers reach the agent on their own. If Paseo is busy or unreachable, Follow-up keeps the answer and retries until it lands, and the card says when it tries next. Once Paseo is back, the answer goes out within about 15 seconds.
- An answer that can't be confirmed after several tries shows Failed with Retry, instead of waiting silently for you to resend it.
- On a phone, Report an issue's Send to list scrolls again, and the new workspace and new agent options come first.

### Repairs and PRs

- Lists inside sheets and popovers scroll on a phone, and the reviewer field in a PR sheet stays above the keyboard.
- Follow-up keeps one connection to Paseo while it runs, instead of reconnecting every minute or two between checks.
- The deploy check reads Cloud Run in Follow-up itself instead of starting gcloud for every fleet read; gcloud now only hands out the access token, once every 45 minutes.

### The Overseer and AI priority

- Overseer forwards and reports handed to an agent are kept and retried until they arrive.

### Summary and Linked items

- Rename title with AI works with linked artifacts and fixes long or quoted suggestions before showing them.

### Providers and helper agents

- Report an issue can start the report in a new workspace, with an agent on the default model.

### Agents and tools

- Rename title with AI works for workspaces beyond the first page, including background workspaces.

### Setup, Settings and updates

- Release tooling waits for delayed registry updates after npm accepts a version, rather than treating the version as failed.
- Retrying an accepted release resumes verification when npm reports that the version was already published.

### Performance

- Follow-up gives memory back after a busy stretch: once agents and the app go quiet, the worker returns to its usual size instead of staying at its peak.
- Follow-up does less work while agents are busy.
- Follow-up sends the app less data when it refreshes your workspaces, so the worker uses less memory.

### More

- Agents can read Follow-up's message queue and retry or cancel a waiting message, like you can.
- Artifact and spec links reuse names from local publish and read receipts across workspaces. Existing unnamed links fill at startup, chosen names stay intact, and unnamed artifacts show their source and date.
- Follow-up reliably frees its previous session when the app restarts, so tracking can resume.
- The action is now called Rename title with AI in menus, ⌘K and the dialog.

### Fixes

- A message to an agent that can't go out (an Overseer forward or a report) now shows in Needs you with Retry and Cancel.
- Fixed: an answer card could reach the agent twice when Paseo was slow to confirm it. Follow-up now checks the agent's chat before sending anything again.
- Follow-up's sidebar view now shows the Overseer, with its state, like Home does. Tap it to open the Overseer's chat, or to start it.
- Saving reviewers, agent settings and the PR workflow no longer stalls on a slow disk, and Needs you no longer waits while the inbox saves.
- A setting that can't be saved now shows an error instead of failing silently; your change is kept and saving keeps retrying.
- A message waiting to go out now says "Next try at 12:04" instead of "retrying at 12:04", so its status line no longer repeats the Retrying label.
- Suggestions stay editable when they need a change, and a busy host no longer refuses a rename click.
- The sort menu now says only when your workspaces were last ranked, without the run's cost or a note about Home.
- If Follow-up can't save your tracked work, it now says so and keeps retrying instead of failing silently.
- Follow-up no longer stays down after Paseo restarts while the previous Follow-up is still stopping. It waits for that one to exit and starts on its own, and says it is waiting meanwhile.

</details>

## 2.0.1 (2026-11-14)

Fixes are easier to follow, merging takes one click, and Follow-up runs much lighter.

- **Tasks:** what Follow-up finds on your PRs (conflicts, review comments, failing checks) is now a task with one clear state, and Tasks shows what goes to the agent next and when.
- **One-click merge,** and a No review setting per repository that lets agents merge their own PRs.
- **Answers:** add a note to your pick on a decision card, or put your answer straight into the agent's message box.
- **New:** Rename with AI, Report a bug from Settings or any error, and a card in the chat for each agent or workspace an agent creates.
- **Lighter:** about half the CPU and much less memory, and on Paseo 0.16 changes show up live instead of by polling.
- Plus many smaller fixes.

<details><summary>Full changelog since 2.0.0</summary>

### Home and Needs you

- Rename with AI: pick it from a workspace's menu (Home, the sidebar view, the panel's new More button) or ⌘K, and Follow-up suggests a short name from the Summary, PRs and linked items. Edit it or accept it; Undo puts the old name back.
- What Follow-up finds on your PRs (conflicts, review feedback, failing checks, restacks) are now ordinary tasks in the workspace's Tasks, each with its PR and one plain state: Queued, Sent, Needs you or Done.
- Needs you, Home and the chat pill say "tasks" everywhere, and the Send in Needs you names the agent and doesn't repeat the task list.
- Home remembers which groups you folded. Needs you always opens, so nothing waiting on you hides behind a fold.
- A pull request without reviewers asks once in Needs you, naming the suggested reviewer ("Add reviewers to … : Ravi"), instead of a second reviewers card beside it.
- Home's "Follow-up is fixing" is now "Sending": messages on their way to an agent, with when and why each goes out, and Send now where it would go through. A send that waits on you stays in Needs you.
- Every Needs you row about a PR opens it in one click: an Open #N link beside its action, and each #N it names is a link.
- Agents get each inbox row's PR links from inbox_list.
- A copied answer, or one put in the chat, stays in Needs you as "Your Q1 answer isn't sent yet" until it reaches the agent. Sending it from the chat, Send on that row (one click) or Sign off clears it. Before, Copy cleared it at once.
- On Paseo 0.16, the recovery agent runs in the background: no tab, no notification and no sidebar row. Its progress shows in the workspace panel.
- The "has no reviewers" row has a "Let the agent merge in" link that switches its repository to No review, with Undo.
- Switching a repository to No review clears its "Add reviewers" asks everywhere at once (Needs you, the header, the pill and Home); Undo brings them back.
- Search results look like the rows of your list, with the words you typed highlighted where they appear. A match in a branch, PR or linked issue shows on the second line.
- The Follow-up sidebar view has a filter and Home's sort. The sort is one setting for Home and the sidebar, the same on every device, and agents can change it when you ask.
- A task names the agent working on it and whether it is working, idle or closed, instead of a stale "Agent working", with Open agent. The status line and Home spin only while that agent really runs.
- An answer you copied or put in the agent's message box now reads "not sent yet" on the chat's card, in the question and in Activity, like Needs you, instead of "Answered" with a check. It reads Answered once it reaches the agent.
- In menus on a phone, the check beside the chosen sort and the action icons now sit centred beside their item, sized to match the text.
- An open question shows once in the panel and on Home, under one name: the agent's ask and its question are one card in Needs you, with other questions as headers below. Blocked tasks say what they wait on.
- Right-click a workspace in the sidebar view to open its menu.
- A task an agent marks blocked only asks you something when it is blocked on you, with a real question. Tasks waiting on a pull request or another agent show as Blocked in Tasks instead of in Needs you.
- On Paseo 0.16, Home, the sidebar and the pills update the moment something changes, on every device, instead of checking every 15 to 60 seconds. An open Follow-up now sends almost nothing while you aren't using it.
- Follow-up's worker makes less short-lived garbage under load: the workspace list re-serializes only the workspaces that changed, and the Needs-you inbox is saved at most once every 2 seconds.
- Needs you, the usage meters and a workspace's Summary answer at once instead of waiting on Paseo; what's new arrives on the next refresh.

### Questions and answers

- Decision cards: "Add note" under the options lets you send a pick with a note ("A, but keep the BOM off"). One tap still sends; with a note typed, each option reads "Send A with note".
- A note sent with a picked option on a decision card (by an agent's brief_action today) now reaches the agent and shows on the chat's answer card. Before, only Something else kept its words.
- You're asked only when the same problem was sent twice with no change, and the card says which one.
- When an agent creates another agent or a workspace, the chat shows a card for it: its name, model, live status and what Follow-up knows (an open question, PR state). Tap it to open the agent or workspace.
- Paseo 0.16: **Put in chat** on a question adds your answer to the end of the agent's message box to edit before sending. It never replaces a draft; if the chat can't open, the answer is copied. Copy becomes an icon (0.15 keeps its label).
- Follow-up stays quick on workspaces with hundreds of PRs or questions.
- A multi-decision card is titled with the agent's ask, not Q1.

### Repairs and PRs

- After a reload mid-send, Follow-up checks the agent's chat and sends the message again only if it never arrived.
- The top of Tasks says who the next message goes to, when it goes and why it waits, with Preview and Send now. You can keep any single task for yourself by turning its Auto-send off.
- A task that went out twice with no change on GitHub, even if the agent said it was done, asks you on its own, and everything else keeps going. This replaces the old rule that stopped a PR's messages after three tries.
- When the machine is short on memory, one line at the top of Sending says auto-sends are paused and why.
- What Follow-up sends the agent is called tasks everywhere, never repairs.
- The deploy check is now a per-repository setting on your machine, set by an agent. Settings → Following → PR workflow shows it for each repository, or Not set up.
- One click on Merge merges: no second "Merge this PR?". The button names everything it merges first ("Merge 3 PRs"), and a blocker found at click time merges nothing and says why.
- You can set a repository to No review in Settings → Shipping PRs. There, Follow-up never asks you to add reviewers or merge, and agents merge their own PRs once checks pass. Team review stays the default.
- Report a bug, an idea or feedback from Settings → General, Command-K or any error message. Your agent writes it up with versions and recent errors, removes private names, and shows you the issue before it goes to GitHub.
- When GitHub's API limit for your account runs out, pull requests keep their last known status instead of turning Unknown, and Follow-up waits for the limit to reset before asking again.
- An Add reviewers row says only what is new: "Suggested: Ravi" under its title, not the ask again. No headline repeats its label or the PR number its chip already shows.
- A merged PR reads by its title, not "#240 merged" beside its chip.
- Follow-up uses far less of your GitHub API limit: an agent finishing a turn rechecks only its own workspace's pull requests, and agents finishing together share one check.
- Follow-up's worker does less work when an agent's turn ends: it checks only that workspace, and a PR the agent just opened still shows right away.

### Providers and helper agents

- After a failed recovery, the Recovery block offers one action, Retry recovery, instead of both Run recovery and Retry recovery.

### Setup, Settings and updates

- On the phone, Follow-up now keeps your settings category and folded sections after you reopen the app.

### Performance

- Follow-up uses about half the CPU it did, reads about 50 times less from disk and opens one daemon connection at a time instead of one per workspace.
- Follow-up writes its state files only when something really changed, about 8 times less often.

### More

- An agent whose session Paseo closed (after an hour idle or a plugin reload) keeps its link as "Open chat" on task rows and cards. Only archived agents show words alone.
- No repository tracks by default from Follow-up itself anymore: with Follow every workspace off, only the projects you switch on are followed.
- Ask any agent to "report a bug about Follow-up" and it files a detailed issue only after you say yes. Screenshots are uploaded only if you agree for that report.
- Follow-up keeps one connection to Paseo instead of opening a new one for each read, and asks for usage meters only when Smart Session is installed.
- Follow-up reads each agent turn once, picking up where its last read stopped, instead of re-reading the newest part of the chat at the start of the turn, at its end and again for discovery.

### Fixes

- Fixes no longer ask you to Retry when the agent's turn ends without reporting back. Follow-up checks GitHub instead: what's cleared is done, and what's still open goes in the next message.
- Sending is lighter: each send writes only its own workspace and reuses the agent list, so a few sends no longer leave the worker ~110 MB larger, and it stays quiet afterwards (it used to keep making ~16 Paseo requests a minute).
- The line under queued fixes now says exactly why they haven't gone out, such as a PR Follow-up couldn't read or a send that was refused, and only says "sending now" when one is really going out.
- Fixes that keep changing no longer push their send back: they go out a minute after the first one was queued.
- A task whose agent Paseo no longer knows reads "Agent unavailable" instead of "In progress", and archived agents keep reading "archived" after Follow-up re-reads Paseo's list.
- A "No ask stated" card no longer sits above a Needs-you item that says what to do.
- A PR the agent merges itself no longer reads "No reviewers" in the Pull requests card or the PR sheet.
- Follow-up pauses only when you stop the main agent. A turn replaced by a new message, a compaction or a session reload no longer leaves it paused, and any pause lifts once the agent runs again.
- Follow-up reads GitHub inside its own process, so starting up or finishing a deploy no longer launches dozens of `gh` processes.
- A "Nothing needed" turn end no longer shows in Needs you or counts there when the workspace is flagged for something else, like a merged PR. The pill and rows read that reason instead.
- Follow-up uses much less memory while your agents are busy, and no longer reconnects to Paseo every few seconds.
- Needs you: a merged PR reads "Merged", not "PR closed", which now means closed without merging. A PR the agent merged itself no longer flags you; a Later "until this PR merges" still wakes.
- An agent that says nothing is needed no longer stays in Needs you with an older "No ask stated" card.
- A PR that merged long ago no longer shows up in Needs you again as "Merged" in workspaces with many PRs.
- The popup no longer repeats its ask or to-do count.
- A row never says "No ask stated" above work to do.
- Merged pull requests no longer show Unknown after GitHub was briefly unreachable or out of API budget. Every pull request keeps its last known status, and its details say when it was last checked.
- Tracking a workspace right after creating its agent no longer fails with "This workspace has no available main agent".
- Follow-up uses much less memory and CPU with many workspaces, and no longer spikes when it starts.
- Signing off, Later and Undo no longer wait for Paseo to clear the unread dot.

</details>

## 2.0.0 (2026-11-11)

Follow-up keeps track of every workspace your coding agents work in, until the work is merged and done. It shows you in one place which agents are waiting on you and why, sends failed checks and review comments back to the right agent by itself, and lets you answer an agent's question without opening its chat.

![Follow-up Home: every workspace in one list, grouped by what it needs from you, with the selected workspace's question on the right](https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/3c062c643fc60d89fe42adc1f0e2e9859b4c459a/docs/screenshots/follow-up-notes-home.png#1120x680)

### One list of what needs you

Home lists every workspace, grouped by what it needs from you. When an agent finishes, asks something, hits an error or waits for a permission, it moves to the top, under Needs you, and stays there until you mark it done or reply. You act on it right there, without switching to its chat.

### A panel on every workspace

The Follow-up tab beside a workspace's chat shows how far its PRs are, what needs you and what's left to fix, with a bar for the PR stack, what the agent is doing now and the question it's waiting on.

![The Follow-up panel on a workspace: 1 of 3 PRs merged, 3 need you, 1 to fix, a stack bar, Auto-send, and the agent's question with three lettered options, one recommended](https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/3c062c643fc60d89fe42adc1f0e2e9859b4c459a/docs/screenshots/follow-up-notes-panel.png#320x910)

### Answer questions from anywhere

When an agent needs a decision, it asks in a card with lettered options, its recommendation and room for your own answer. Answer it on Home, in the panel, in the bar above the agent's message box, or on your phone. The answer goes straight into the agent's chat.

### Fixes go back to the agent

When a PR's checks fail, it hits a merge conflict or a reviewer leaves comments, Follow-up sends them to the agent that made the PR, in one message once it's idle. You're only asked for what's yours to decide, like merging. Works with plain GitHub; Graphite is optional.

### Context at a glance

Each workspace gets a one-line description of what it's for, and a list of the Linear issues, Slack threads and docs it's about. Ask about any workspace from Home's search box, and an agent that knows all of them passes your question to the one doing the work.

### Fits your setup

- Its small background jobs, like writing those descriptions, run on any model provider Paseo has.
- Agents can do anything you can click in Follow-up, after showing you a plan.
- It updates itself when nothing is busy, and rolls back if an update fails.

---

Follow-up borrows ideas from [Progress](https://github.com/stevecastaneda/paseo-plugins/tree/main/progress) by Steve Castaneda and [Better Paseo](https://github.com/RoundRedDot/better-paseo) by RoundRedDot. Thank you to both.

<details><summary>Full changelog since 1.0.1</summary>

### Home and Needs you

- Home: every workspace in one list, grouped by what it needs from you, with a detail pane to answer, merge or sign off without leaving it.
- Needs you: an agent lands there when its turn ends, it asks something, it errors or it waits on a permission, and stays until you sign it off or write to it, from any device.
- A pill above the composer leads with the one thing that needs you in that chat, and the sidebar's Follow-up item counts the agents that need you.
- Home's search matches workspace names, branches, PR numbers and titles, and linked issue keys. Sort orders each group by priority, recency, age or name.
- Right-click a workspace on Home, or long-press it on a phone, for quick actions: Later, Sign off, answer its question, send repairs, copy the branch or PR link, and more.
- Later puts a workspace off until a time you pick, shows when it comes back, and has Undo and Bring back now. An agent's "tonight" or "tomorrow" means your timezone.
- Repairs queued for an idle agent show in Needs you with a Send button, and a workspace with everything in but no Done shows Ready to finish.
- An action card has a Done button that tells the agent you did it. Done shows as in progress while you can still undo it.
- Ctrl+Z (Cmd+Z on a Mac) undoes the last action while its Undo message shows, on any keyboard layout.
- You can select and copy text in cards, the panel, Home, sheets and messages.
- Follow-up's version shows at the top of Home and the panel. Tap it for update status and the release notes.

### Questions and answers

- When an agent needs you, a card at the end of its chat says the ask in one line, with decisions as buttons and only the context you need.
- Every question with options ends with Something else, for your own answer. Questions with several decisions let you pick every answer, then send them in one message.
- Your answer is recorded at once. The card shows Sending until the agent has it, offers Send again if it couldn't be delivered, and never sends it twice.
- Press Cmd+Enter (Ctrl+Enter) to send an answer or save a dialog, even while typing a note.
- Links in questions, cards, tasks and agent replies are clickable, including PR references like owner/repo#123.
- An answered question stays on its card, folded to what was asked and what you picked, and a card answered somewhere else or replaced by a newer one says so.
- Question and option text is shown whole; long context opens in full with Show more.

### Repairs and PRs

- Follow every workspace and Send repairs automatically are on by default, also after upgrading from 1.x. On a fresh install, auto-send waits until you finish or skip setup. Turn Follow every workspace off in Settings → Following.
- Works with plain GitHub; Graphite is optional, chosen per repository. Settings → Following → Shipping PRs sets how each repository ships PRs.
- On plain GitHub, the PR sheet follows GitHub's own review and check verdict.
- Reviewers per repository, plus a default list, for Add reviewers.
- A deploy Follow-up has seen stays counted until a rollback, and Done goes through with a note when Follow-up can't check what production serves.
- Saving a spec link, a task's schedule or a reviewer pick closes at once and confirms with a short message.
- An agent can mark a PR it merges itself, so Follow-up stops asking you to review or merge it. Work the agent is waiting on reads as Waiting, with what it waits on.
- Follow-up checks GitHub with far fewer requests and no helper processes, and checks a workspace's PRs as soon as you open it.

### Agents and the main agent

- Agents can do everything you can click in Follow-up, including its settings, setup and priorities. Changes show a plan first.
- An agent can take over as a workspace's main agent when the main one is gone or idle, or when you ask. The panel names the main agent and shows a change for a day, with Undo.
- When an agent answers or acts for you, Follow-up records that agent, not you, and the card says whose answer it was.
- Trust bypass: pick agents whose permission prompts Follow-up approves for you, with secrets masked in what it approved.
- Claude agents keep working while a long command runs, instead of ending their turn to wait. This replaces the separate Wait plugin. Jobs stop after 3 hours unless the agent asks for longer.
- On Paseo 0.16, agents leave long commands to Paseo, an agent with a command still running counts as running, and other plugins' background helpers are left alone.
- Follow-up's routine tool calls stay inside Paseo's grouped rows; only a question asked and Workspace done stand out in the chat.

### The Overseer and AI priority

- The Overseer: one agent you talk to about all your workspaces. Ask it from Home's search box or ⌘K, and it passes your ask to the agent that owns the work. What it forwards starts "From the developer via Overseer:".
- AI priority orders Home from your Linear issues, Slack DMs and mentions and GitHub review requests, with a one-line reason for each workspace. Re-rank now answers at once, and rankings stay steady when nothing changed.

### Summary and Linked items

- Summary: one short sentence under each workspace's name saying what it's for. Rewrite it from the panel.
- Linked items: the Linear issues, Slack threads, docs and artifacts each workspace is about, next to its Spec with a count for each. Open the list to see who linked each one and why, add one by pasting a link or key, or remove one with Undo.
- Agents link what they start from, and Follow-up picks links up from your messages and the agent's lookups. A Linear key counts only once Linear confirms it.

### Helper agents and providers

- Settings → Agents sets the provider, model and effort for Summaries, the Overseer, recovery and AI priority, and recommends a model from what you have, with Use recommended.
- Summaries and AI priority run on any provider Paseo has. Other providers run each job as a short hidden agent.

### Setup, Settings and updates

- Follow-up moves itself to its new plugin id, follow-up, once while nothing is busy, keeping your workspaces and settings. It needs Paseo 0.15 or later.
- Getting started: a short first-run setup that checks GitHub and the helper agents, shows what Follow-up does on its own, and sets your defaults.
- Settings has five categories: General, Following, Reviewers, Agents and Inbox & display. Tabs on desktop, a list you tap into on a phone.
- Follow-up updates itself: Install automatically, Tell me or Off, on the Stable or Beta channel. It installs only when no agent is busy and goes back to the old version if the new one fails.
- What's new pops up only after a major update, once per device.
- With reduced motion on, setup's steps show at once.
- Installed from Paseo's plugin list? Follow-up moves to its new plugin id by itself there too, keeping your workspaces and settings.
- What's new shows screenshots of what it describes.
- Release notes and What's new open wider on large screens, so their screenshots are easier to read.
- The release notes always show their scrollbar when there is more to read, and their titles name Follow-up.

### Phone and performance

- Reworked for phones: Home, the cards, the composer pill and Settings fit a phone screen, with real tap targets.
- Far less load on Paseo: one shared list of agents and workspaces instead of asking for them every few seconds, and no polling while the app is hidden.
- On Paseo 0.15 and later, agents get Follow-up's tools through Paseo itself, so no extra process starts per agent. The old per-session registration is removed, with a backup of each file it touched.
- After an update, agents in the middle of a turn keep using Follow-up's tools instead of hitting "tool not found".

### Fixes

- Home, the panel and the header agree on what Follow-up is doing, and "Follow-up is fixing" shows only while repairs are really with the agent.
- A question an agent asks again no longer shows up twice.
- A workspace whose agent is still working no longer shows in Needs you.
- A card in the chat closes only when you answer it, not on another agent's message, a Follow-up prompt or a schedule.
- A card shows a PR's checks and reviews only when it's about that PR.
- Recent steps label other agents' messages and Follow-up's own, and never report Follow-up's bookkeeping as the agent's work.
- In a workspace with several agents, each row shows only its own reason and error.
- An agent that failed a turn and kept running no longer shows Error, and Follow-up resumes on its own unless you stopped it.
- Review requests are found reliably, and an account that fails to load no longer reads as "no review requests".
- Trusted agents no longer wait on permission prompts that were already showing when Follow-up started.
- An answer card shows your whole answer and note.
- If your Claude or Codex settings file is a link, Follow-up updates the file it points to and keeps the link.
- Error messages are as short as Paseo's own, with the full reason where Open takes you.
- A workspace no longer shows Needs you for "Add reviewers" in a repository nobody is set up to review, and the flag goes away on its own once the PR merges or gets reviewers.
- A failed update no longer shows as failed once a newer version of Follow-up is running.

### More

- Tapping a screenshot in the notes shows it larger inside Paseo instead of opening a browser tab.

</details>
