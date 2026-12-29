// A picture saved by the installed Paseo itself: the `paseo` on PATH writes the bytes where that version keeps an agent's
// pictures and names them as it does. tests/image-in-text.test.ts reads one back through follow.attachment-image, and
// the chat-images scene shows one, so neither repeats our own idea of the folder.
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/** The installed Paseo server's modules (`dist/server/server` of the `paseo` on PATH), or null without one. */
export function installedPaseoServer() {
  try {
    // Up from the CLI's real path to the first node_modules/@getpaseo/server (nested in the CLI, or hoisted beside it).
    for (let dir = dirname(realpathSync(execFileSync("sh", ["-c", "command -v paseo"], { encoding: "utf8" }).trim())); dir !== dirname(dir); dir = dirname(dir)) {
      const server = join(dir, "node_modules/@getpaseo/server/dist/server/server");
      if (existsSync(server)) return server;
    }
  } catch { /* no paseo on PATH */ }
  return null;
}

/** The Markdown Paseo puts in the agent's message for this PNG, the file saved under `home` or `temp`, as that version does. */
export function paseoPictureMarkdown(server, { home, temp, png }) {
  const writer = pathToFileURL(join(server, "agent/providers/provider-image-output.js")).href;
  const code = `const m = await import(${JSON.stringify(writer)});
    const out = await m.renderProviderImageOutputAsAssistantMarkdown({ data: ${JSON.stringify(png.toString("base64"))}, mimeType: "image/png" }, { materialize: m.materializeProviderImage });
    process.stdout.write(out.text);`;
  // A process of its own: Paseo keeps the folder it picked for as long as it runs.
  return execFileSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", timeout: 60_000, env: { ...process.env, PASEO_HOME: home, TMPDIR: temp } }).trim();
}
