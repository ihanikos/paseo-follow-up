917. **Works well with is optional and never nags** (`works-well-with-is-optional`). Setup's last step (`WorksWellList`,
   `client/works-well.tsx`) and Settings → Connections (`WorksWellRows`) show the Paseo plugins Follow-up recommends,
   Navigator, Smart Session and MCP Proxy (`WORKS_WELL`, `shared/works-well.ts`): one card per plugin that isn't installed, saying
   what it adds with Follow-up, a state line only when there is news (installing, installed, failed; an unreadable
   plugin list is `unknown`, never absent), and Install. Install is Paseo's own plugin install of the plugin's npm
   package, or of its reviewed copy in Paseo's plugin list (`installPluginSource`, the path Send to Paseo uses), or, only where this Paseo can't, the
   `paseo plugin install <source>` command, and runs only on the developer's click or
   their Approve of an agent's `install_recommended` (invariant 310). In setup a plugin already installed when the list opens
   never shows, and the step is there only while one isn't installed (`setupSteps`); in Settings its row says Installed. Follow-up works fully without them: the step is skippable, its intro says so once, and nothing about them is in Needs
   you, Home or a notice. The list is read only while on screen. 2026-12-16, the developer: "I recommend using follow
   up with Navigator because it helps navigate between the pages, pull requests ... maybe a setup page for that". 2026-12-23: "also make mcp proxy in the 'works best with' list". MCP Proxy is someone else's
   plugin: its card says by whom, the Approve row says it comes from Paseo's plugin list, and a Paseo older than it needs
   (`minPaseo`) isn't offered it. A card that fails on click is worse than no card: it is offered only once the version
   Paseo's list pins declares the build step its packages need (`ListedPlugin`, `server/listed-plugin.ts`); not known is
   not offered, and it appears by itself once the listing moves on.
   Guarded by `tests/works-well.test.ts` and `scripts/screenshots.mjs --only works-well`.
