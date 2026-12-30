// How tall a rendered row is, worked out from its styles: the test renderer lays nothing out. Boxes stack or sit side by
// side, words wrap at an average letter's width, and `numberOfLines` cuts them. Close enough to tell one row from five
// (tests/needs-you-rows-stay-small.test.ts), never a pixel check.
type Json = { type: string; props: Record<string, any>; children: (Json | string)[] | null } | string | null;
const flat = (s: any): Record<string, any> => typeof s === "function" ? flat(s({})) : Array.isArray(s) ? Object.assign({}, ...s.map(flat)) : s && typeof s === "object" ? s : {};
const words = (n: Json): string => typeof n === "string" ? n : (n?.children ?? []).map(words).join("");
const num = (v: unknown, of: number) => typeof v === "number" ? v : typeof v === "string" && v.endsWith("%") ? of * parseFloat(v) * 0.01 : undefined;
const side = (s: Record<string, any>, kind: "padding" | "margin", a: string, axis: string) => Number(s[`${kind}${a}`] ?? s[`${kind}${axis}`] ?? s[kind] ?? 0) + (kind === "padding" ? Number(s[`border${a}Width`] ?? s.borderWidth ?? 0) : 0);
const wide = (s: Record<string, any>, kind: "padding" | "margin") => side(s, kind, "Left", "Horizontal") + side(s, kind, "Right", "Horizontal");
const tall = (s: Record<string, any>, kind: "padding" | "margin") => side(s, kind, "Top", "Vertical") + side(s, kind, "Bottom", "Vertical");
const kids = (n: Exclude<Json, string | null>) => (n.children ?? []).filter((k): k is Exclude<Json, string | null> => !!k && typeof k !== "string" && flat(k.props.style).position !== "absolute");
const isText = (n: Exclude<Json, string | null>) => n.type === "Text" || n.type === "AnimatedText";
const letter = (s: Record<string, any>) => (s.fontSize ?? 14) * 0.52;

/** The width it takes when nothing holds it. */
function natural(n: Exclude<Json, string | null>): number {
  const s = flat(n.props.style);
  if (typeof s.width === "number") return s.width + wide(s, "margin");
  if (isText(n)) return Math.max(s.minWidth ?? 0, words(n).length * letter(s) + wide(s, "padding")) + wide(s, "margin");
  if (typeof n.props.size === "number" && !n.children) return n.props.size;
  const each = kids(n).map(natural), row = s.flexDirection === "row";
  return Math.max(Number(num(s.minWidth, 0) ?? 0), (row ? each.reduce((a, b) => a + b, 0) + Math.max(0, each.length - 1) * (s.columnGap ?? s.gap ?? 0) : Math.max(0, ...each)) + wide(s, "padding")) + wide(s, "margin");
}
/** Its height in a box `width` wide. */
export function rowHeight(n: Json | Json[], width: number): number {
  if (Array.isArray(n)) return n.reduce<number>((a, k) => a + rowHeight(k, width), 0);
  if (!n || typeof n === "string") return 0;
  const s = flat(n.props.style);
  if (s.position === "absolute" || s.display === "none") return 0;
  const inner = width - wide(s, "padding") - wide(s, "margin"), out = tall(s, "padding") + tall(s, "margin");
  if (typeof s.height === "number") return s.height + tall(s, "margin");
  if (isText(n)) {
    const line = s.lineHeight ?? (s.fontSize ?? 14) * 1.3;
    return Math.min(n.props.numberOfLines || Infinity, Math.max(1, Math.ceil(words(n).length * letter(s) / Math.max(1, inner)))) * line + out;
  }
  if (typeof n.props.size === "number" && !n.children) return n.props.size;
  const all = kids(n), row = s.flexDirection === "row";
  let height = 0;
  if (!row) { const each = all.map(k => rowHeight(k, inner)).filter(h => h > 0); height = each.reduce((a, b) => a + b, 0) + Math.max(0, each.length - 1) * (s.rowGap ?? s.gap ?? 0); }
  else {
    const gap = s.columnGap ?? s.gap ?? 0, grows = (k: Exclude<Json, string | null>) => { const x = flat(k.props.style); return x.flex > 0 || x.flexGrow > 0; };
    const size = (k: Exclude<Json, string | null>) => { const x = flat(k.props.style); return Math.min(natural(k), num(x.maxWidth, inner) ?? Infinity); };
    // Lines, as flexWrap makes them.
    const lines: (typeof all)[] = [[]]; let used = 0;
    for (const k of all) {
      const w = grows(k) ? Number(num(flat(k.props.style).minWidth, inner) ?? 0) : size(k);
      if (s.flexWrap === "wrap" && lines.at(-1)!.length && used + gap + w > inner) { lines.push([]); used = 0; }
      lines.at(-1)!.push(k); used += w + gap;
    }
    height = lines.map(l => {
      const fixed = l.filter(k => !grows(k)).reduce((a, k) => a + size(k), 0) + Math.max(0, l.length - 1) * gap, share = Math.max(1, (inner - fixed) / Math.max(1, l.filter(grows).length));
      return Math.max(0, ...l.map(k => rowHeight(k, grows(k) ? share : Math.min(size(k), inner))));
    }).reduce((a, b) => a + b, 0) + Math.max(0, lines.length - 1) * (s.rowGap ?? s.gap ?? 0);
  }
  return Math.max(height + tall(s, "padding"), Number(s.minHeight ?? 0)) + tall(s, "margin");
}
