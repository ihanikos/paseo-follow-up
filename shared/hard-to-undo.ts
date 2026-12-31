/**
 * What a command may do that is hard to undo (`run-on-the-card`): the card says it and Run is a red outline. It knows
 * the common ones, not all, so it only ever adds a warning: no line is never "safe". Keys of `needsYou.command.risk`.
 */
export type Risk = "files" | "git" | "data" | "remote" | "admin";
const RULES: readonly [Risk, RegExp][] = [
  ["files", /\brm\s+(?:-\S+\s+)*-(?:-recursive|-force|\w*[rRf])|\bfind\b.*\s-delete\b|\bshred\b|\btruncate\s+-|\bmkfs|\bdd\b.*\bof=|\brsync\b.*--delete|\bgit\s+clean\s+-\w*f/],
  ["git", /\bgit\s+push\b.*(?:\s-f\b|--force|--delete|--mirror|\s\+\S)|\bgit\s+(?:reset\s+--hard|filter-(?:repo|branch)|branch\s+-D|stash\s+(?:drop|clear)|checkout\s+--\s)|\bgh\s+repo\s+delete\b/],
  ["data", /\b(?:drop|truncate)\s+(?:table|database|schema)\b|\bdelete\s+from\b|\bdropdb\b|\bflush(?:all|db)\b|\bdb:(?:drop|reset)\b|\bmigrate[: ](?:reset|fresh)\b/i],
  ["remote", /\b(?:terraform|tofu|pulumi|cdk)\b.*\b(?:destroy|apply|up)\b|\b(?:kubectl|helm|gcloud|aws|az|gsutil|docker|flyctl|heroku)\b.*\b(?:delete|destroy|remove|rm|rb|terminate\S*|uninstall|prune|apps:destroy)\b|\bnpm\s+(?:unpublish|publish)\b/],
  ["admin", /(?:^|[;&|]\s*)(?:sudo|doas)\b/],
];
export function risksOf(command: string): Risk[] { return RULES.filter(([, r]) => r.test(command)).map(([k]) => k); }
