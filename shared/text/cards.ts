/** Cards and chat rows: card blocks, the card viewer, questions, created agent and workspace cards (client/card-*.tsx, questions.tsx, chat.tsx, created.tsx, timeline-card.tsx). */
import { texts } from "./define";

export default texts(() => ({
  cards: {
    secret: {
      // Every note is about a card's secret block: a password or key the agent made for the developer. {{name}} is its name (STAGING_DB_PASSWORD).
      hidden: ["hidden", "Under the name of a secret (a password or key the agent made) while its value is hidden."],
      expired: ["Expired", "Under the name once its file was deleted; nothing can be shown or copied."],
      reveal: ["Show {{name}}", "Accessible name of the eye button."],
      hide: ["Hide {{name}}", "Accessible name of the eye button while the value shows."],
      copy: ["Copy", "Button that copies the value without showing it."],
      copyLabel: ["Copy {{name}}", "Accessible name of Copy."],
      copied: ["Copied", "Replaces Copy's word for 1.5 s after copying; keep it as short."],
      showTip: ["Show value", "Hover tip of the eye button."],
      hideTip: ["Hide value", "Hover tip of the eye button while the value shows."],
      copyTip: ["Copy value", "Hover tip of the Copy button."],
      reading: ["Reading {{name}}", "Spoken name of the spinner while the value is read."],
      failed: ["Couldn't read {{name}}: {{why}}", "{{why}} is the reason."],
      expiredHint: ["Its file was deleted. Ask the agent for a new one if you still need it.", "Under an Expired secret."],
    },
    prs: {
      openAll: ["Open all in Pull requests",
        "A card of pull requests in an agent's chat (an Assistant answer): the link that opens the Pull requests page."],
      count: ["{{count}} pull requests",
        "A card of pull requests in an agent's chat: the line under the card's title. {{count}} is how many PRs it lists (2 or more)."],
      countOne: ["1 pull request",
        "A card of pull requests in an agent's chat: the line under the card's title when it lists one PR."],
      reading: ["Reading the pull requests",
        "A card of pull requests in an agent's chat: the spoken name of the small spinner beside the count until the Pull requests page's first read arrives."],
      requesting: ["Requesting…",
        "A card of pull requests in an agent's chat: a row's button while its Add reviewers request is on its way."],
      openOne: ["Open {{ref}} {{title}} in Pull requests, {{word}}",
        "A card of pull requests in an agent's chat: the accessible name of a row's title, which opens that one PR on the Pull requests page. {{ref}} is its number (#2241), {{title}} its title, {{word}} what the row says about it now (Merged, Asked Ana, Ben)."],
      changed: [", changed since shown",
        "A card of pull requests in an agent's chat: added to a row's accessible name when the PR changed since the agent showed the card (the row's thin edge says the same)."],
      undo: ["Undo",
        "A card of pull requests in an agent's chat: the toast's button that takes back the reviewers just requested."],
    },
    link: {
      removed: ["The card this pointed at was removed.",
        "Under a question (or a Needs you line) that pointed at a card an agent showed: said instead of the card's row when the agent has since removed that card."],
      open: ["open",
        "Under a question that points at a card an agent showed: the small word at the right of the card's row when pressing it opens the card here."],
      below: ["below",
        "Under a question that points at a card an agent showed: the small word at the right of the card's row when the card is further down the same view."],
      opensIt: ["opens it",
        "Screen-reader end of a card row's name (\"Both layouts, 1 image, opens it\") when pressing it opens the card."],
    },
    code: {
      copy: ["Copy", "Button on a code block an agent put on a card, and under other monospace text. Copies all of it."],
      copied: ["Copied", "Any copy button for a moment after it copied; keep it short."],
      failed: ["Couldn't copy", "Toast when the clipboard refused."],
      copyPath: ["Copy path {{path}}", "Accessible name of a code block's file path, which copies the path and not the code. {{path}}: src/menu.ts:10-12."],
      pathCopied: ["Path copied", "Toast after copying a code block's file path."],
    },
    iconLabel: {
      closeImage: ["Close image",
        "Hover, long-press and screen-reader name of the X on the full-window image viewer."],
      copyCode: ["Copy code",
        "Hover, long-press and screen-reader name of the copy icon on a code block."],
    },
  },
}));
