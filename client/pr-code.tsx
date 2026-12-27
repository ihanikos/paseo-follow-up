import { createElement, type ReactNode } from "react";
import { Platform } from "react-native";
import { Text } from "./text";
import type { Theme } from "./kit";
import type { Colors } from "./theme";
import { hangingIndent, type PrFile } from "../shared/pr-inbox";

// What the pane's file views share (client/pr-detail.tsx's List and Tree, client/pr-files-all.tsx's All): a file's change
// in icon, colour and counts, and a line of code with the worker's colours.

export type DetailCtx = { theme: Theme; compact: boolean; now: number; openLink: (url: string) => void };
export const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";

export const CHANGE_ICON: Record<PrFile["change"], string> = { added: "FilePlus", removed: "FileMinus", modified: "FileDiff", renamed: "FileDiff", copied: "FileDiff", changed: "FileDiff" };
export const changeTone = (f: PrFile, c: Colors) => f.change === "added" ? c.statusSuccess : f.change === "removed" ? c.statusDanger : c.foregroundMuted;

/**
 * A file's +N in green and −N in red; a zero side is left out. A file with no line changes (a pure rename, an image or
 * other binary) says its change instead ("renamed", "added"), so no row is silent about what happened to it.
 */
export function ChangeCounts({ c, f }: { c: Theme["colors"]; f: PrFile }) {
  const { additions, deletions } = f;
  if (additions === 0 && deletions === 0) return <Text style={{ fontSize: 12, color: c.foregroundMuted }}>{f.change}</Text>;
  return <Text style={{ fontSize: 12, fontVariant: ["tabular-nums"] }}>
    {additions > 0 && <Text style={{ color: c.statusSuccess }}>{`+${additions}`}</Text>}{additions > 0 && deletions > 0 ? " " : ""}{deletions > 0 && <Text style={{ color: c.statusDanger }}>{`−${deletions}`}</Text>}
  </Text>;
}

/**
 * Syntax colours by run kind (shared/highlight.ts), GitHub's for light and dark grounds: each reads at 4.5:1 on the
 * page ground and on an added or removed line's tint. Punctuation and plain text keep the foreground.
 */
export const SYNTAX = {
  light: { k: "#cf222e", s: "#0a3069", c: "#6e7781", n: "#0550ae", t: "#953800", f: "#8250df", a: "#0550ae", m: "#116329" },
  dark: { k: "#ff7b72", s: "#a5d6ff", c: "#8b949e", n: "#79c0ff", t: "#ffa657", f: "#d2a8ff", a: "#79c0ff", m: "#7ee787" },
} as const;
export type Paint = (from: number, to: number) => ReactNode;
const CODE_FONT = { fontFamily: MONO, fontSize: 12, lineHeight: 18 };

/**
 * A line's painter: its text from `from` to `to` as runs of colour (the worker's `marks`), each changed range
 * (`changed`) on a stronger tint. Without either it is the plain text.
 */
export function linePainter(text: string, marks: string | undefined, changed: string | undefined, palette: Record<string, string>, strong: string | null): Paint | undefined {
  if (!marks && !changed) return undefined;
  const runs: { end: number; color?: string }[] = [];
  let at = 0;
  const re = /([a-z_])(\d+)/g;
  for (let m = re.exec(marks ?? ""); m; m = re.exec(marks ?? "")) {
    const len = Number(m[2]); if (!(len > 0)) continue;
    at += len; runs.push({ end: Math.min(at, text.length), color: palette[m[1]!] });
  }
  if (at < text.length) runs.push({ end: text.length });
  const ranges = strong ? (changed ?? "").split(" ").filter(Boolean).map(x => x.split(",").map(Number) as [number, number]).filter(([a, l]) => l > 0 && a >= 0) : [];
  return (from, to) => {
    const cuts = new Set<number>([from, to]);
    for (const r of runs) if (r.end > from && r.end < to) cuts.add(r.end);
    for (const [a, l] of ranges) { if (a > from && a < to) cuts.add(a); if (a + l > from && a + l < to) cuts.add(a + l); }
    const points = [...cuts].sort((x, y) => x - y);
    const out: ReactNode[] = [];
    for (let i = 0; i + 1 < points.length; i++) {
      const p = points[i]!, q = points[i + 1]!;
      const run = runs.find(r => r.end > p);
      const hot = ranges.some(([a, l]) => p >= a && p < a + l);
      const ink = { ...(run?.color ? { color: run.color } : {}), ...(hot && strong ? { backgroundColor: strong, borderRadius: 2 } : {}) }, words = text.slice(p, q);
      // On the web a plain span takes the line's size and costs far less; the client's Text sets the app's defaults on every node, so there each carries the code's own font.
      out.push(!run?.color && !hot ? words : Platform.OS === "web" ? createElement("span", { key: p, style: { fontFamily: MONO, ...ink } }, words) : <Text key={p} style={{ ...CODE_FONT, ...ink }}>{words}</Text>);
    }
    return out;
  };
}

/**
 * One diff line's code. On the web a wrapped continuation hangs under the line's own indent (`hangingIndent`): the
 * line is one selectable text whose start is padded by the indent's columns, and its real leading whitespace is an
 * inline box as wide as those columns pulled back over the padding, so a copy gives the patch line, tabs and spaces
 * as written. A phone app's text can't size an inline box, so there the line wraps from the code's edge. `paint`
 * colours a range of the line (syntax and changed words); without it the text is plain.
 */
export function CodeText({ text, code, cap, color, paint }: { text: string; code: boolean; cap: number; color: string; paint?: Paint }) {
  const style = { fontFamily: MONO, fontSize: 12, lineHeight: 18, color, ...(Platform.OS === "web" ? { tabSize: 4 } as object : {}) };
  const box = { flex: 1, minWidth: 0, paddingRight: 8 };
  const hang = code && Platform.OS === "web" ? hangingIndent(text, 4, cap) : { columns: 0, rest: text };
  if (hang.columns === 0) return <Text selectable style={[style, box]}>{text ? paint ? paint(0, text.length) : text : " "}</Text>;
  const w = `${hang.columns}ch`;
  const lead = text.slice(0, text.length - hang.rest.length);
  return <Text selectable style={[style, box, { paddingLeft: w } as object]}>
    <Text style={{ display: "inline-block", verticalAlign: "top", width: w, marginLeft: `-${w}`, overflow: "hidden", whiteSpace: "pre", tabSize: 4 } as object}>{lead}</Text>
    {paint ? paint(lead.length, text.length) : hang.rest}
  </Text>;
}
