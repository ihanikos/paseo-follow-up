import type { PluginHostProps } from "@getpaseo/plugin/client";
import type { ViewStyle } from "react-native";
import type { PrTone } from "../shared/pr-tone";

export type Theme = PluginHostProps["theme"];
export type Colors = Theme["colors"];

/** A colour's red, green and blue (0-255); its alpha, if any, is `alphaOf`'s. */
function channels(color: string): number[] | null {
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(color.trim());
  if (hex) {
    const digits = hex[1].length <= 4 ? [...hex[1]].map(d => d + d) : hex[1].match(/../g)!;
    return digits.slice(0, 3).map(d => parseInt(d, 16));
  }
  const fn = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(color);
  return fn ? fn.slice(1, 4).map(Number) : null;
}

/**
 * A colour's own opacity (0-1): rgba()/hsla()'s fourth value or #rgba/#rrggbbaa's last digits, else 1. Paseo 0.21's
 * `border` is translucent (rgba(255, 255, 255, 0.07) on dark), so an alpha laid over it has to scale this one.
 */
export function alphaOf(color: string): number {
  const c = color.trim();
  const hex = /^#(?:[0-9a-f]{4}|[0-9a-f]{8})$/i.exec(c);
  if (hex) return parseInt(c.length === 5 ? c[4]! + c[4]! : c.slice(7, 9), 16) / 255;
  const fn = /^(?:rgb|hsl)a?\((.*)\)$/i.exec(c);
  const parts = fn ? fn[1].split(/\s*[,/]\s*|\s+/).filter(Boolean) : [];
  if (parts.length < 4) return 1;
  const a = parseFloat(parts[3]!) / (parts[3]!.endsWith("%") ? 100 : 1);
  return Number.isFinite(a) ? Math.max(0, Math.min(1, a)) : 1;
}

/** Light when the page ground is bright; unknown colours count as dark, Paseo's default. */
export function isLight(colors: Colors): boolean {
  const rgb = channels(colors.surface0);
  if (!rgb) return false;
  const [r, g, b] = rgb.map(v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4;
}

function luminance(rgb: number[]): number {
  const [r, g, b] = rgb.map(v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * A status hue lifted until it reads as text (4.5:1) on the page ground. Dark hosts' success green is a fill colour
 * (about 3:1 as 12px text); on phones the state word carries the state alone, so it has to pass. Light grounds and
 * hues that already pass come back unchanged.
 */
export function readable(color: string, colors: Colors): string {
  const rgb = channels(color); const ground = channels(colors.surface0);
  if (!rgb || !ground || isLight(colors)) return color;
  const bg = luminance(ground);
  for (let k = 1; k <= 2.5; k += 0.05) {
    const next = rgb.map(v => Math.min(255, Math.round(v * k)));
    if ((luminance(next) + 0.05) / (bg + 0.05) >= 4.5) return k === 1 ? color : `rgb(${next.join(", ")})`;
  }
  return color;
}

/**
 * A status hue as a solid fill under white text: darkened until white reads on it (4.5:1), then by `shade` (hover
 * 0.9, pressed 0.82). Dark hosts' danger red is a light text red; as a fill it is deepened, light hosts' red already passes.
 */
export function solidFor(color: string, shade = 1): string {
  const rgb = channels(color);
  if (!rgb) return color;
  let k = 1;
  while (k > 0.3 && 1.05 / (luminance(rgb.map(v => v * k)) + 0.05) < 4.5) k -= 0.02;
  return `rgb(${rgb.map(v => Math.round(v * k * shade)).join(", ")})`;
}

/** WCAG contrast of two colours (1 to 21); null when either can't be read. */
export function contrast(a: string, b: string): number | null {
  const x = channels(a), y = channels(b);
  if (!x || !y) return null;
  const [hi, lo] = [luminance(x), luminance(y)].sort((m, n) => n - m);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * The foreground with `share` of `color` in it: a quieter tone of the theme for text one reads (invariant 479). The
 * share backs off until it reads at 7:1 on the page ground; a colour it can't read leaves the foreground.
 */
export function quiet(color: string, c: Colors, share: number): string {
  const a = channels(color), b = channels(c.foreground);
  if (a && b) for (; share > 0.05; share -= 0.1) {
    const mix = `rgb(${a.map((v, i) => Math.round(v * share + b[i]! * (1 - share))).join(", ")})`;
    if ((contrast(mix, c.surface0) ?? 0) >= 7) return mix;
  }
  return c.foreground;
}

/** Text that reads on a filled color (a numbered box's badge): near-black on a light fill, white on a dark one. */
export function inkOn(color: string): string {
  const rgb = channels(color); if (!rgb) return "#1b1b1b";
  const [r, g, b] = rgb.map(v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! > 0.18 ? "#1b1b1b" : "#ffffff";
}

/**
 * `color` at `alpha` of its own opacity. A translucent colour keeps its weight: half of Paseo 0.21's dark border
 * (rgba(255, 255, 255, 0.07)) is 0.035 white, never 0.5 white (fu-prs-dark-1215: near-white row dividers).
 */
export function withAlpha(color: string, alpha: number): string {
  const rgb = channels(color);
  if (!rgb) return color;
  const a = Math.round(alphaOf(color) * alpha * 1000) / 1000;
  return `rgba(${rgb.join(", ")}, ${a})`;
}

/**
 * The selected row in Paseo's sidebar, as Paseo draws its own (surfaceSidebarSelected, which the plugin theme doesn't
 * carry). Light themes: the sidebar ground is surface2, and Paseo selects with surface4, two steps darker; the
 * foreground at 14% over the ground lands there (#f4f4f5 -> #d4d4d8 in the default theme). Dark themes: surface2, the
 * same step Paseo uses.
 */
export function sidebarSelected(colors: Colors): string {
  return isLight(colors) ? withAlpha(colors.foreground, 0.14) : colors.surface2;
}

/**
 * A disabled primary button (P2-10): the accent as a faint tint behind muted text, never the accent washed out to 45 %.
 * That read as an accent button at ~1.5:1; this keeps the label legible (over 4:1 on Paseo's light and dark themes)
 * while the button still reads as the primary it will become, not as one more secondary beside it.
 */
export function disabledPrimary(colors: Colors): { fill: string; text: string } {
  return { fill: withAlpha(colors.accent, isLight(colors) ? 0.08 : 0.16), text: colors.foregroundMuted };
}

/** A tag fill in the same hue as its text: 12% on light grounds, 16% on dark ones. */
export function tint(color: string, colors: Colors): string {
  return withAlpha(color, isLight(colors) ? 0.12 : 0.16);
}

/** Card depth: a hairline ring plus a soft lift in light themes, a single faint ring in dark ones. */
export function raised(colors: Colors): ViewStyle {
  return isLight(colors)
    ? { boxShadow: "0px 0px 0px 1px rgba(0, 0, 0, 0.07), 0px 1px 2px -1px rgba(0, 0, 0, 0.06), 0px 2px 6px 0px rgba(0, 0, 0, 0.04)" } as ViewStyle
    : { boxShadow: "0px 0px 0px 1px rgba(255, 255, 255, 0.08)" } as ViewStyle;
}

/** A floating surface: Home's raised ring (DESIGN.md) plus a lift that still reads on a near-black page. */
export function floating(c: Colors): ViewStyle {
  return { boxShadow: isLight(c)
    ? "0px 0px 0px 1px rgba(0, 0, 0, 0.08), 0px 4px 12px rgba(0, 0, 0, 0.10), 0px 12px 32px rgba(0, 0, 0, 0.10)"
    : "0px 0px 0px 1px rgba(255, 255, 255, 0.12), 0px 8px 28px rgba(0, 0, 0, 0.55)" } as ViewStyle;
}

/** Paseo's merged purple. The plugin SDK omits statusMerged, so match the host's light and dark values. */
export function mergedColor(colors: Colors): string {
  const provided = (colors as Colors & { statusMerged?: string }).statusMerged;
  return provided ?? (isLight(colors) ? "#7347af" : "#a890d5");
}

/** Paseo's running blue (its status-dot token). The plugin SDK omits it, so match the host's values. */
export function runningColor(colors: Colors): string {
  const provided = (colors as Colors & { statusDotRunning?: string }).statusDotRunning;
  return provided ?? (isLight(colors) ? "#268ae0" : "#5caaf6");
}

export function toneColor(colors: Colors, tone: PrTone): string {
  switch (tone) {
    case "merged": return mergedColor(colors);
    case "approved": return colors.statusSuccess;
    case "danger": return colors.statusDanger;
    case "warning": return colors.statusWarning;
    default: return colors.foregroundMuted;
  }
}

/**
 * Bar segments: only merged PRs are solid, so the filled length is real progress. Every other PR is
 * a neutral track carrying a short dash in its full status hue, the same colour as its rail text.
 */
export function segmentPaint(colors: Colors, tone: PrTone): { fill: string; line: string | null } {
  if (tone === "merged") return { fill: mergedColor(colors), line: null };
  // Closed is done too (closed-prs-are-settled): a filled slot like merged, in a muted ink so it never reads as merged.
  if (tone === "closed") return { fill: withAlpha(colors.foregroundMuted, isLight(colors) ? 0.5 : 0.62), line: null };
  const fill = withAlpha(colors.foregroundMuted, isLight(colors) ? 0.16 : 0.22);
  switch (tone) {
    case "approved": case "danger": case "warning": return { fill, line: toneColor(colors, tone) };
    default: return { fill, line: null };
  }
}

export const mono = { fontVariant: ["tabular-nums"] as ("tabular-nums")[] };

/** The colour of a headline's tone (pill icon, row reason, popover header). */
export function headlineColor(tone: import("../shared/headline").HeadlineTone, c: Colors): string {
  return tone === "danger" ? c.statusDanger : tone === "warning" ? c.statusWarning : tone === "merged" ? mergedColor(c) : tone === "accent" ? c.accent : c.foregroundMuted;
}
