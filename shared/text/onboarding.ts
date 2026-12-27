/** Setup, onboarding, updates and What's new (client/onboarding.tsx, setup-*.tsx, updates.tsx, release-notes.tsx). */
import { texts } from "./define";

export default texts(() => ({
  onboarding: {
    // Works well with (shared/works-well.ts, client/works-well.tsx): setup's last step and Settings -> Connections.
    worksWell: {
      title: ["Works well with", "Heading of setup's last step and of its section in Settings → Connections: other Paseo plugins Follow-up recommends."],
      lead: ["Optional: Paseo plugins that make Follow-up nicer to use. Follow-up works the same without them.", "Line under the Works well with heading."],
      navigatorLine: ["Back and forward between Follow-up's pages, pull requests and workspaces, from arrows at the top of the sidebar, your mouse's side buttons or the keyboard.", "What the Navigator plugin adds when used with Follow-up."],
      smartSessionLine: ["Long-running main agents save their task state and compact at a safe point, so they keep their place. Its Session Guard pauses them at your plan's limit and resumes them after the reset.", "What the Smart Session plugin adds when used with Follow-up. Session Guard is a feature name in that plugin."],
      mcpProxyLine: ["One place to connect and sign in to Linear, Slack and other tools, for all your agents.", "What the MCP Proxy plugin adds when used with Follow-up."],
      by: ["by {{name}}", "After a recommended plugin's name, when someone else makes it. {{name}} is the maker's name."],
      install: ["Install", "Button on a recommended plugin's card: Paseo installs it."],
      installHint: ["Paseo installs {{name}} and starts it. No restart.", "Accessibility hint of a recommended plugin's Install button. {{name}} is the plugin's name."],
      source: ["Source", "Button that opens a recommended plugin's source on GitHub."],
      sourceLabel: ["{{name}}'s source on GitHub", "Accessibility label of the Source button. {{name}} is the plugin's name."],
      runCommand: ["Run this on the computer running Paseo:", "Shown instead of Install when this Paseo can't install plugins for Follow-up."],
      copy: ["Copy {{command}}", "Accessibility label of the button that copies the install command."],
      copied: ["Copied", "Toast after the install command was copied."],
      copyFailed: ["Couldn't copy here", "Toast when copying the command failed."],
      checking: ["Checking which plugins are installed", "Accessibility label of the loading shape while the plugin list is read."],
      installed: ["Installed", "A recommended plugin's state: it is in Paseo's plugin list."],
      installing: ["Installing…", "A recommended plugin's state while Paseo installs it."],
      unknown: ["Couldn't read Paseo's plugin list", "A recommended plugin's state when Paseo's plugin list couldn't be read."],
      failed: ["The install didn't finish: {{error}}", "A recommended plugin's state after a failed install. {{error}} is Paseo's message."],
    },
    footer: {
      whatsNewHint: ["Opens what changed in this version of Follow-up, newest first.",
        "Hover, long-press and screen-reader text on the setup dialog's What's new link."],
    },
  },
}));
