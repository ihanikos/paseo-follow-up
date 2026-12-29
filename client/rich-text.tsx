import { Fragment, createContext, useContext, useState, type ReactNode, type Ref } from "react";
import { useOpenLink } from "./open-link";
import { Platform, StyleSheet, View, type DimensionValue, type StyleProp, type TextStyle, type ViewStyle } from "react-native";
import { Pressable, Text } from "./text";
import { TextRole, scaleSize, useTypeScale, type TextRoleName } from "./type-scale";
import { copyText, Icon } from "@getpaseo/plugin/client/ui";
import { linkify, type KnownPrs } from "../shared/links";
import { prLinkOf } from "../shared/pr-link";
import { prLinkText } from "./pr-link-seam";
import { highlightRuns, type Range } from "../shared/search";
import { quiet, withAlpha, type Colors } from "./theme";
import { notice } from "./toast-store";
import { readsAs } from "../shared/text-direction";
import { FILE_LINK, hasImage, imageAt, looksLikeMarkdown, ownImage, parseInline, parseMarkdown, tableFits, taskGlyph, type MdAlign, type MdBlock, type MdSpan } from "../shared/markdown";
import { ImageChip, InlinePicture, isBadge, PrImagesContext, prPicture, TextImage } from "./text-image";
import { hoverTitle } from "./hover-title";
import { CopyBlock, lay } from "./copy-text";
import { useText } from "./i18n";

/** A search hit's words: the hit colour, semibold, on a light warning tint (Home's rows, the sidebar filter, section search). */
export const hitStyle = (c: Colors): TextStyle => ({ color: c.foreground, fontWeight: "600", backgroundColor: withAlpha(c.statusWarning, 0.22), borderRadius: 2 });
/**
 * `text` with `ranges` (offsets into the whole string, starting at `at`) marked in the hit style: the one highlighter
 * for search hits (Home's rows through `marks`, section search through RichText's `marks`).
 */
export function marked(text: string, at: number, ranges: readonly Range[], c: Colors): ReactNode {
  const local = ranges.filter(r => r[1] > at && r[0] < at + text.length).map(r => [Math.max(0, r[0] - at), Math.min(text.length, r[1] - at)] as Range);
  if (!local.length) return text;
  return highlightRuns(text, local).map((r, i) => r.hit ? <Text key={i} style={hitStyle(c)}>{r.text}</Text> : r.text);
}

const PrLinks = createContext<KnownPrs | undefined>(undefined);
/**
 * The tracked PRs a bare "#43" stands for, for every RichText inside (shared/presentation.ts prLinksByNumber). Each
 * surface that shows one workspace wraps itself in this, so its titles, details and briefs link the PRs they name.
 */
export function PrLinksProvider({ prs, children }: { prs: KnownPrs | undefined; children: ReactNode }) {
  return <PrLinks.Provider value={prs}>{children}</PrLinks.Provider>;
}

// Web: a long URL has no spaces to wrap at, so let it break anywhere rather than push the sheet sideways.
const wrap: TextStyle = Platform.OS === "web" ? { overflowWrap: "anywhere", wordBreak: "break-word" } as unknown as TextStyle : {};

// Code keeps its order inside a Hebrew sentence, a "~/" or "--" at its start too (a-paragraph-reads-by-its-letters).
const isolated = { writingDirection: "ltr", ...(Platform.OS === "web" ? { unicodeBidi: "isolate" } : null) } as TextStyle;

/** Style keys that only style words. Everything else in a caller's style (flex, padding, margins, width...) is layout. */
const TEXT_KEYS = new Set(["color", "fontFamily", "fontSize", "fontStyle", "fontWeight", "fontVariant", "letterSpacing", "lineHeight",
  "textAlign", "textAlignVertical", "textDecorationLine", "textDecorationStyle", "textDecorationColor", "textShadowColor", "textShadowOffset",
  "textShadowRadius", "textTransform", "writingDirection", "includeFontPadding", "userSelect", "whiteSpace", "wordBreak", "overflowWrap", "fontFeatureSettings"]);
/**
 * A caller's style split into what styles the words (`text`, for every inner piece) and what lays out the whole
 * RichText (`box`, for its outer element once): `rich-text-caller-style-is-the-outer-box`. A caller's `flex: 1` on
 * every inner piece made a list's marker grow like its text, putting each item's words halfway across.
 */
export function splitStyle(style: StyleProp<TextStyle>): { text: TextStyle; box: ViewStyle } {
  const text: Record<string, unknown> = {}; const box: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(StyleSheet.flatten(style) ?? {})) (TEXT_KEYS.has(k) ? text : box)[k] = v;
  return { text: text as TextStyle, box: box as ViewStyle };
}
const textOf = (style: StyleProp<TextStyle>) => splitStyle(style).text;

/** One link (`rest`: its look in place of the text's link look, a title's quiet one): underlined, an anchor on web (Tab reaches it, Enter opens it), opened through Paseo's one link opener. */
function LinkRun({ url, label, linkColor, open, rest, children }: { url: string; rest?: TextStyle; label?: string; linkColor?: string; open: (url: string) => void; children: ReactNode }) {
  const { look: worn } = useContext(PrLinks) ?? {};
  const look = [{ textDecorationLine: "underline" as const }, linkColor ? { color: linkColor } : null, rest ?? worn];
  // A PR's link previews it on hover and opens its page (invariants 461, 462): the one PR link wrapper.
  const PrLinkText = prLinkOf(url) ? prLinkText() : null;
  if (PrLinkText) return <PrLinkText url={url} label={label} look={look} open={open}>{children}</PrLinkText>;
  return <Text accessibilityRole="link" accessibilityLabel={label ?? `Open ${typeof children === "string" ? children : url}`} accessibilityHint="Opens in your browser"
    // Web: an anchor, so Tab reaches it and Enter opens it; the click opens it through Paseo, not this page.
    {...(Platform.OS === "web" ? { href: url, hrefAttrs: { target: "_blank", rel: "noopener noreferrer" } } : {})}
    onPress={(e: { preventDefault?: () => void; stopPropagation?: () => void }) => { e?.preventDefault?.(); e?.stopPropagation?.(); open(url); }}
    style={look}>{children}</Text>;
}

/** One line of plain words (a PR's title: no Markdown is read) with what it names linked: in `rest` until the pointer or focus is on it, then as a link. */
export function LinkedText({ rest, children }: { rest: TextStyle; children: string }) {
  const open = useOpenLink();
  // Kept apart: the pointer leaving a link that has the keyboard's focus (or focus leaving one under the pointer) keeps its look.
  const [over, setOver] = useState(-1), [at, setAt] = useState(-1);
  return <>{linkify(children, useContext(PrLinks)).map((r, i) => r.url
    ? <Text key={i} {...{ onMouseEnter: () => setOver(i), onMouseLeave: () => setOver(-1), onFocus: () => setAt(i), onBlur: () => setAt(-1) } as object}><LinkRun url={r.url} open={open} rest={over === i || at === i ? undefined : rest}>{r.text}</LinkRun></Text>
    : r.text)}</>;
}

/**
 * Inline monospace chip for a local file:// link: shows short name + lines, hovers full path, clicks to copy. The one
 * file chip: RichText and agent cards (client/card-blocks.tsx) both draw it.
 */
export function FileRun({ file, what = "path", colors: c, codeSize, style, children }: { file: string; /** What it copies, for a screen reader: a PR's "branch" too. */ what?: string; colors?: Colors; codeSize: number; style?: TextStyle; children: ReactNode }) {
  const copy = (e?: { preventDefault?: () => void; stopPropagation?: () => void }) => {
    e?.preventDefault?.(); e?.stopPropagation?.();
    void copyText(file).then(() => notice(`Copied ${file}`), () => undefined);
  };
  const webProps = Platform.OS === "web"
    ? {
        title: file,
        tabIndex: 0,
        onKeyDown: (e: { key?: string; preventDefault?: () => void; stopPropagation?: () => void }) => {
          if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") copy(e);
        },
      } as object
    : {};
  return <Text accessibilityRole="button" accessibilityLabel={`Copy ${what} ${file}`}
    {...webProps}
    onPress={copy}
    style={[style, { fontFamily: monoFamily, fontSize: codeSize, backgroundColor: tintOf(c, 0.16), borderRadius: 3, ...(Platform.OS === "web" ? { paddingHorizontal: 3, cursor: "pointer" } as TextStyle : null) }]}>
    {children}
  </Text>;
}

/**
 * Text an agent or the developer wrote: a question, an option, a brief, a task's evidence, a Done summary, a batch
 * result. The one way Follow-up renders it (tests/rich-text.test.ts fails on a plain <Text> around such a field), so a
 * URL or `owner/repo#123` anywhere in it is a link: underlined, keyboard-focusable on web, opened in the browser.
 *
 * Every RichText reads the text as the Markdown agents write (shared/markdown.ts, `agent-text-renders-its-markdown`):
 * inline code, bold, italic, links, lists, code blocks, quotes and paragraphs, never HTML and never a raw mark. Short
 * text (`plain`, a search hit's `marks`, or `numberOfLines` of 3 or fewer without `markdown`) stays one <Text> that
 * clamps exactly: the inline marks styled, blocks run together on its lines. Longer text, and any text given
 * `markdown`, lays out its blocks, and `numberOfLines` then bounds the whole block, not one line of text.
 *
 * `plain` keeps the text inert, for a one-line title inside a row that is itself pressable (a link inside a row's tap
 * target is a trap); the row opens a surface that shows the same text with its links.
 *
 * `markdown` passes the theme's colours for code tints, quote and rule lines; without it they use a neutral tint that
 * reads on light and dark.
 */
export function RichText(props: RichTextProps) {
  // An agent's words follow Paseo's Content size, as Paseo's own chat does (with or without `markdown`); a plain
  // one-line title inherits the size around it, and a line Follow-up writes itself says `textRole="ui"`.
  const role = props.textRole ?? (props.plain ? null : "content");
  return role ? <TextRole role={role}><RichTextBody {...props} /></TextRole> : <RichTextBody {...props} />;
}

type RichTextProps = {
  children: string | null | undefined; style?: StyleProp<TextStyle>; linkColor?: string; numberOfLines?: number; selectable?: boolean; plain?: boolean; accessibilityRole?: "header" | "text"; tooltip?: string;
  /** A search hit's matched words (offsets into `children`), highlighted in place; links stay links. */
  marks?: { ranges: readonly Range[]; colors: Colors };
  /** Render Markdown, in these colours (code tints, quote and rule lines). */
  markdown?: Colors;
  /** `markdown` for text read in full (a pull request's words, invariant 426): sections apart, clear bullets, code without a box. With `text().reading`. */
  reading?: Colors;
  /** Drawn inline after the text, inside the same line box (a question's muted number, QuestionTitle), so a clamp cuts it first. */
  trail?: ReactNode;
  /**
   * Which of Paseo's size settings the words follow (`text-follows-paseo-sizes`, invariant 479). Unset: Content size,
   * since RichText draws what an agent or the developer wrote; a `plain` title inherits the size around it. `ui` is for a
   * line Follow-up composes itself (a status line, a timeline event, "about #12"), `code` for monospace text.
   */
  textRole?: TextRoleName;
  /**
   * The one <Text> a one-line RichText draws (`plain`, marks, a short clamp): a caller that measures its words (a chip
   * line's cut, client/line-hover.tsx) holds it directly, so the label costs no wrapper view (tests/home-cost.test.ts).
   */
  textRef?: Ref<unknown>;
};

function RichTextBody({ children, style, linkColor, numberOfLines, selectable, plain = false, accessibilityRole, tooltip, marks, reading, markdown = reading, trail, textRef }: RichTextProps) {
  const prs = useContext(PrLinks);
  const open = useOpenLink();
  // An image (`![alt](src)`) is a thumbnail where the text has room for one, else an inline chip: never its raw link.
  const thumbs = !plain && !trail && (numberOfLines === undefined || numberOfLines >= THUMB_LINES);
  if (looksLikeMarkdown(children ?? "")) {
    const p: MdProps = { style, linkColor, selectable, colors: markdown, prs, open, thumbs, plain, reading };
    if (plain || trail || marks?.ranges.length || (!markdown && numberOfLines !== undefined && numberOfLines <= INLINE_LINES)) {
      return <InlineMarkdown source={children ?? ""} numberOfLines={numberOfLines} accessibilityRole={accessibilityRole} tooltip={tooltip} marks={marks} trail={trail} textRef={textRef} {...p} />;
    }
    return <MarkdownText source={children ?? ""} numberOfLines={numberOfLines} {...p} />;
  }
  if (hasImage(children ?? "")) {
    const parts = imageParts(children ?? "");
    if (thumbs) {
      const { text: words, box } = splitStyle(style);
      return <View style={[{ gap: 6, minWidth: 0, alignSelf: "stretch" }, box]}>{parts.map((part, i) => typeof part === "string"
        ? (part.trim() ? <RichTextBody key={i} style={words} linkColor={linkColor} selectable={selectable} accessibilityRole={accessibilityRole}>{part.trim()}</RichTextBody> : null)
        : <TextImage key={i} alt={part.alt} src={part.src} colors={markdown} linkColor={linkColor} open={open} style={words} />)}</View>;
    }
    return <Text ref={textRef as never} style={[style, wrap, lay(children)]} numberOfLines={numberOfLines} selectable={selectable} accessibilityRole={accessibilityRole} {...(tooltip && Platform.OS === "web" ? { title: tooltip } as object : {})}>
      {parts.map((part, i) => typeof part === "string"
        ? (plain ? part : linkify(part, prs).map((r, j) => r.url ? <LinkRun key={`${i}.${j}`} url={r.url} label={r.label ?? `Open ${r.text}`} linkColor={linkColor} open={open}>{r.text}</LinkRun> : r.text))
        : <ImageChip key={i} alt={part.alt} src={part.src} colors={markdown} linkColor={linkColor} open={plain ? undefined : open} style={textOf(style)} />)}{trail ? trail : null}
    </Text>;
  }
  const runs = linkify(children ?? "", prs);
  // Marks need each run's offset; a linkify that rewrote the text (it never does today) leaves them out.
  const exact = runs.map(r => r.text).join("") === (children ?? "");
  const mark = marks?.ranges.length && exact ? marks : null;
  let at = 0;
  const offsets = runs.map(r => { const o = at; at += r.text.length; return o; });
  const linked = !plain && runs.some(r => r.url);
  const body = linked ? runs.map((r, i) => r.url
      ? <LinkRun key={i} url={r.url} label={r.label ?? `Open ${r.text}`} linkColor={linkColor} open={open}>{mark ? marked(r.text, offsets[i], mark.ranges, mark.colors) : r.text}</LinkRun>
      : mark ? <Text key={i}>{marked(r.text, offsets[i], mark.ranges, mark.colors)}</Text> : r.text) : mark ? marked(children ?? "", 0, mark.ranges, mark.colors) : children ?? "";
  return <Text ref={textRef as never} style={[style, linked ? wrap : null, lay(children)]} numberOfLines={numberOfLines} selectable={selectable} accessibilityRole={accessibilityRole} {...(tooltip && Platform.OS === "web" ? { title: tooltip } as object : {})}>
    {trail ? <>{body}{trail}</> : body}
  </Text>;
}

/**
 * Agent text as styled runs for a surface drawn outside React (the cut line's hover card, client/line-hover.tsx), read
 * through the one inline parser (invariant 187): code, bold, italic and struck words, never a raw backtick or asterisk.
 * Links, files and images read as their words: the card is a reading aid that takes no click.
 */
export type CardRun = { text: string; code?: true; bold?: true; italic?: true; strike?: true };
export function cardRuns(text: string): CardRun[] {
  return parseInline(text).map(s => ({ text: s.text, ...(s.code || s.file ? { code: true as const } : {}), ...(s.bold ? { bold: true as const } : {}), ...(s.italic ? { italic: true as const } : {}), ...(s.strike ? { strike: true as const } : {}) })).filter(r => r.text);
}

/** Text clamped to this many lines or fewer stays one <Text> (InlineMarkdown), so a row's title or detail line clamps exactly. */
const INLINE_LINES = 3;

/** Below this many lines (and in `plain`) an image is a chip, so a clamped line never grows a thumbnail's height. */
const THUMB_LINES = 4;

/** The text split around its images: plain strings and `{ alt, src }`, in order. */
function imageParts(text: string): (string | { alt: string; src: string })[] {
  const out: (string | { alt: string; src: string })[] = [];
  let i = 0; let from = 0;
  while ((i = text.indexOf("![", i)) >= 0) {
    const img = i > 0 && text[i - 1] === "\\" ? null : imageAt(text, i);
    if (!img) { i += 2; continue; }
    if (i > from) out.push(text.slice(from, i));
    out.push({ alt: img.alt, src: img.src });
    i = from = img.end;
  }
  if (from < text.length) out.push(text.slice(from));
  return out;
}

// ---------- Markdown ----------

/** The code font for inline code and code blocks in agent text. */
// Named Linux fonts before the generic: Chromium on Linux skips ui-monospace, SFMono-Regular and Menlo, and a machine's
// generic monospace can be a proportional CJK sans (it was on the render VM).
export const monoFamily = Platform.OS === "ios" ? "Menlo" : Platform.OS === "android" ? "monospace" : 'ui-monospace, SFMono-Regular, Menlo, Consolas, "DejaVu Sans Mono", "Liberation Mono", monospace';

// Web: a code block keeps its line breaks and indentation, and a long line wraps inside the step instead of pushing it wider.
const preWrap: TextStyle = Platform.OS === "web" ? { whiteSpace: "pre-wrap", overflowWrap: "anywhere", wordBreak: "break-word" } as unknown as TextStyle : {};
/** Roughly how many lines a paragraph takes, to spend `numberOfLines` across blocks (a guess; the last block clamps exactly). */
const CHARS_PER_LINE = 60; // shared/turn-clamp.ts overflows() counts the same, so Show more and the cut agree

type MdProps = { style?: StyleProp<TextStyle>; linkColor?: string; selectable?: boolean; colors: Colors | undefined; prs: KnownPrs | undefined; open: (url: string) => void; thumbs?: boolean; plain?: boolean; reading?: Colors };

/**
 * A heading's look (invariant 426, `headings-step-above-the-text`): semibold, and h1-h3 a small size step above the
 * text around them (+3, +2, +1 px, line height scaled with it); h4-h6 keep the text's size.
 */
export const HEADING_STEP = [3, 2, 1] as const;
/** The same in text read in full: 21, 20 and 18 px over 15. */
const READING_STEP = [6, 5, 3] as const;
/** Between the blocks of text read in full, and what a heading there has above it on top of that: 30 px over it, 12 under. */
export const READING_GAP = 12, HEADING_AIR = 18;
const gapOf = (p: MdProps) => p.reading ? READING_GAP : 6;
export function headingStyle(level: number, base: StyleProp<TextStyle>, reading?: Colors): TextStyle {
  const flat = StyleSheet.flatten(base) ?? {};
  const step = (reading ? READING_STEP : HEADING_STEP)[level - 1] ?? 0;
  const size = typeof flat.fontSize === "number" ? flat.fontSize : 14;
  const line = typeof flat.lineHeight === "number" ? flat.lineHeight : null;
  return { fontWeight: "600", ...(step ? { fontSize: size + step, ...(line ? { lineHeight: Math.round(line * (size + step) / size) } : null) } : null) };
}

/** Tints for code, quotes and rules: the theme's when the caller passed it, else a grey that reads on light and dark. */
const NEUTRAL = "#8a8a8a";
const tintOf = (c: Colors | undefined, alpha: number) => withAlpha(c?.foregroundMuted ?? NEUTRAL, alpha);
const lineOf = (c: Colors | undefined) => withAlpha(c?.border ?? NEUTRAL, c ? 0.8 : 0.45);

/** Spans inside one <Text>: styled runs, Markdown links, and bare URLs or PR refs linked by shared/links.ts (`plain`: no links, the words only). */
function Spans({ spans, colors: c, linkColor, prs, open, style, plain, mark, reading }: { spans: MdSpan[]; mark?: (text: string, i: number) => ReactNode } & MdProps) {
  // Inline code a step smaller than the words around it (a 17 px title, 13 px meta), never a fixed 12 beside them.
  const words = textOf(style);
  const around = words.fontSize;
  const codeSize = typeof around === "number" ? Math.max(11, Math.round(around * 0.9)) : 12;
  const glyph = <Icon name="Image" size={Math.max(11, (typeof words.fontSize === "number" ? words.fontSize : 13) - 1)} color={linkColor ?? c?.foreground ?? "#888888"} />;
  // In the PR pane (invariant 490) an image inside a link draws inline from what the daemon read, and one it couldn't
  // read is its alt text: never the image glyph, which reads there as a broken image.
  const paneImages = useContext(PrImagesContext);
  const line = typeof words.lineHeight === "number" ? words.lineHeight : undefined;
  const linked = (x: MdSpan, said: string): ReactNode => {
    if (!paneImages) return <>{glyph}{said ? "" : ` ${x.text}`}</>;
    const pic = prPicture(paneImages, x.image!);
    return pic ? <InlinePicture picture={pic} alt={x.text} lineHeight={pic.badge ? line : undefined} /> : said ? null : x.text;
  };
  const lookOf = (s: MdSpan): TextStyle => ({
    // A one-line row's code keeps regular weight: semibold on a tint reads as a search hit there (hitStyle).
    ...(s.bold && !(plain && s.code) ? { fontWeight: "600" } : null),
    ...(s.italic ? { fontStyle: "italic" } : null),
    ...(s.strike ? { textDecorationLine: "line-through" } : null),
    ...(s.code ? { fontFamily: monoFamily, fontSize: codeSize, ...isolated, ...(reading ? { color: quiet(reading.foregroundMuted, reading, 0.5) } : { backgroundColor: tintOf(c, 0.16), borderRadius: 3, ...(Platform.OS === "web" ? { paddingHorizontal: 3 } : null) }) } : null),
  });
  // A link holding an image (invariant 422) is one link, one anchor and one tab stop: the image's glyph and every
  // word that shares its url, each in its own look, never an anchor per span.
  const drawn: ReactNode[] = [];
  for (let i = 0; i < spans.length;) {
    const s = spans[i]!;
    let k = i; while (s.url && !plain && k < spans.length && spans[k]!.url === s.url) k++;
    const group = spans.slice(i, k);
    if (group.some(x => x.image)) {
      const said = group.filter(x => !x.image).map(x => x.text).join("").replace(/\s+/g, " ").trim();
      drawn.push(<LinkRun key={i} url={s.url!} label={`Open ${said || group.find(x => x.image)!.text}`} linkColor={linkColor} open={open}>
        {group.map((x, j) => x.image ? <Fragment key={j}>{linked(x, said)}</Fragment> : <Text key={j} style={lookOf(x)}>{x.text}</Text>)}
      </LinkRun>);
      i = k; continue;
    }
    drawn.push(one(s, i)); i++;
  }
  return <>{drawn}</>;
  function one(s: MdSpan, i: number): ReactNode {
    if (s.image && s.url) {
      // An image inside a link (a review bot's "Fix in …" button, a README badge) is part of the link's words
      // (invariant 422): a link-coloured image glyph, then the link's own words; its alt shows only when the link has
      // no other words, and names the link for a reader either way.
      // Plain (a one-line row): the link's words stand for it; its alt only when it has none.
      const said = spans.filter(x => x.url === s.url && !x.image).map(x => x.text).join("").trim();
      return <Text key={i} style={words}>{said ? "" : s.text}</Text>;
    }
    if (s.image && !plain && isBadge(paneImages, s.image)) return <InlinePicture key={i} picture={prPicture(paneImages, s.image)!} alt={s.text} lineHeight={line} />;
    if (s.image) return <ImageChip key={i} alt={s.text} src={s.image} colors={c} linkColor={linkColor} open={plain ? undefined : open} style={words} />;
    const look = lookOf(s);
    const shown = mark ? mark(s.text, i) : s.text;
    if (s.file) return plain
      ? <Text key={i} style={[look, { fontFamily: monoFamily, fontSize: codeSize }]}>{shown}</Text>
      : <FileRun key={i} file={s.file} colors={c} codeSize={codeSize} style={look}>{shown}</FileRun>;
    if (plain) return Object.keys(look).length || mark ? <Text key={i} style={look}>{shown}</Text> : s.text;
    if (s.url) { const all = spans.filter(x => x.url === s.url && !x.image).map(x => x.text).join("").trim(); return <Text key={i} style={look}><LinkRun url={s.url} label={spans.some(x => x.url === s.url && x.image) ? `Open ${all}` : undefined} linkColor={linkColor} open={open}>{s.text}</LinkRun></Text>; }
    const runs = s.code ? [{ text: s.text } as { text: string; url?: string; label?: string }] : linkify(s.text, prs);
    if (!runs.some(r => r.url)) return Object.keys(look).length || mark ? <Text key={i} style={look}>{shown}</Text> : s.text;
    return <Text key={i} style={look}>{runs.map((r, j) => r.url ? <LinkRun key={j} url={r.url} label={r.label ?? `Open ${r.text}`} linkColor={linkColor} open={open}>{r.text}</LinkRun> : r.text)}</Text>;
  }
}

/** An image drawn on a line of its own (`ownImage`), less the pane's badges, which stay among their words (invariant 490). */
function usePaneOwnImage(): (s: MdSpan) => boolean {
  const shown = useContext(PrImagesContext);
  return s => ownImage(s) && !isBadge(shown, s.image);
}

/**
 * Spans with a thumbnail among them (`thumbs`): the words before and after each image as their own <Text>, the image
 * on its own line between them. Without one, null: the caller keeps its one <Text>.
 */
function SpanBlock({ spans, textStyle, numberOfLines, ...p }: { spans: MdSpan[]; textStyle: StyleProp<TextStyle>; numberOfLines?: number } & MdProps) {
  const own = usePaneOwnImage();
  if (!p.thumbs || !spans.some(own)) return null;
  const groups: (MdSpan[] | MdSpan)[] = [];
  for (const s of spans) {
    if (own(s)) groups.push(s);
    else { const last = groups[groups.length - 1]; if (Array.isArray(last)) last.push(s); else groups.push([s]); }
  }
  return <View style={{ gap: 6, minWidth: 0, flex: 1, alignSelf: "stretch" }}>{groups.map((g, i) => Array.isArray(g)
    ? (g.some(s => s.text.trim()) ? <Text key={i} style={textStyle} numberOfLines={numberOfLines} selectable={p.selectable}><Spans spans={trimEnds(g)} {...p} /></Text> : null)
    : <TextImage key={i} alt={g.text} src={g.image!} colors={p.colors} linkColor={p.linkColor} open={p.open} style={textOf(p.style)} />)}</View>;
}
/** A run's leading and trailing spaces and line breaks dropped (they sat against an image now on its own line). */
function trimEnds(spans: MdSpan[]): MdSpan[] {
  const out = spans.map(s => ({ ...s }));
  if (out.length) out[0]!.text = out[0]!.text.replace(/^\s+/, "");
  if (out.length) out[out.length - 1]!.text = out[out.length - 1]!.text.replace(/\s+$/, "");
  return out.filter(s => s.text);
}

/**
 * Short text as one <Text>: every block's spans in order, one block per line (one line: a space between them), a list
 * item after its marker, a code block as inline code. A search hit's `marks` (offsets into the source) highlight the
 * span words they cover.
 */
function InlineMarkdown({ source, numberOfLines, accessibilityRole, tooltip, marks, trail, textRef, ...p }: { trail?: ReactNode; textRef?: Ref<unknown>; source: string; numberOfLines?: number; accessibilityRole?: "header" | "text"; tooltip?: string; marks?: { ranges: readonly Range[]; colors: Colors } } & MdProps) {
  const spans = flatSpans(parseMarkdown(source), numberOfLines === 1 || !!p.plain ? " " : "\n");
  // Each span's words sit in the source in order (escapes aside), so a span's offset is where its words next appear.
  let at = 0;
  const offsets = spans.map(s => {
    if (s.image) return -1;
    if (s.file) {
      const m = FILE_LINK.exec(source.slice(at));
      if (m) at += m.index + m[0].length;
      return -1;
    }
    const o = source.indexOf(s.text, at);
    if (o >= 0) at = o + s.text.length;
    return o;
  });
  const mark = marks?.ranges.length ? (text: string, i: number) => offsets[i]! >= 0 ? marked(text, offsets[i]!, marks.ranges, marks.colors) : text : undefined;
  return <Text ref={textRef as never} style={[p.style, wrap, lay(source)]} numberOfLines={numberOfLines} selectable={p.selectable} accessibilityRole={accessibilityRole} {...(tooltip && Platform.OS === "web" ? { title: tooltip } as object : {})}>
    {trail ? <><Spans spans={spans} mark={mark} {...p} />{trail}</> : <Spans spans={spans} mark={mark} {...p} />}
  </Text>;
}

/** Blocks to one span list for InlineMarkdown, `sep` between blocks and list items. */
function flatSpans(blocks: MdBlock[], sep: string): MdSpan[] {
  const out: MdSpan[] = [];
  const add = (spans: MdSpan[]) => { if (out.length) out.push({ text: sep }); out.push(...spans); };
  for (const b of blocks) {
    switch (b.kind) {
      case "paragraph": case "heading": add(b.spans); break;
      case "list": for (const it of b.items) add([{ text: `${it.task ? taskGlyph(it.task) : it.marker} ` }, ...it.spans]); break;
      case "code": add([{ text: sep === " " ? b.text.replace(/\s*\n\s*/g, " ") : b.text, code: true }]); break;
      case "quote": add(flatSpans(b.blocks, sep)); break;
      // A table's rows as lines (cells joined by " · "), a fold as its summary and then its words.
      case "table": for (const r of [b.head, ...b.rows]) add(r.flatMap((cell, j) => j ? [{ text: " · " }, ...cell] : cell)); break;
      case "details": add(b.summary); add(flatSpans(b.blocks, sep)); break;
      case "rule": break;
    }
  }
  return out;
}

function MarkdownText({ source, numberOfLines, ...p }: { source: string; numberOfLines?: number } & MdProps) {
  const blocks = parseMarkdown(source);
  const own = usePaneOwnImage();
  // One paragraph stays one <Text>, so it sits inline like plain RichText and clamps exactly.
  if (blocks.length === 1 && blocks[0]!.kind === "paragraph" && !(p.thumbs && blocks[0]!.spans.some(own))) {
    return <Text style={[p.style, wrap, lay(source)]} numberOfLines={numberOfLines} selectable={p.selectable}><Spans spans={blocks[0]!.spans} {...p} /></Text>;
  }
  // Several blocks: the caller's layout goes on this box once, and only its text style reaches the blocks inside.
  const { text, box } = splitStyle(p.style);
  return <View style={[{ gap: gapOf(p), minWidth: 0, alignSelf: "stretch" }, box]}>{renderBlocks(blocks, numberOfLines ?? Infinity, { ...p, style: text }).nodes}</View>;
}

const lines = (t: string) => t.split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / CHARS_PER_LINE)), 0);
/** The side a list's markers, a quote's bar and a table's first column stand on: the whole block's (a-paragraph-reads-by-its-letters). */
const side = (text: string): ViewStyle | null => { const direction = readsAs(text); return direction && { direction }; };
/** `width` of `what` on the side a block starts from. Named, never "start": on web that follows the app's language, not the block. */
const from = (text: string, what: "padding" | "border", width: number, color?: string) => { const at = readsAs(text) === "rtl" ? "Right" : "Left"; return (what === "padding" ? { [`padding${at}`]: width } : { [`border${at}Width`]: width, [`border${at}Color`]: color }) as ViewStyle; };
const spanText = (spans: MdSpan[]) => spans.map(s => s.text).join("");
/**
 * Lines a span list takes: its words. A thumbnail is drawn outside the budget, never cut, so a clamped message shows
 * its image whole and never a "…" that only stands for the image (shared/turn-clamp.ts overflows counts the same).
 */
const spanLines = (spans: MdSpan[], thumbs?: boolean) => { const words = spans.filter(s => !(thumbs && ownImage(s))); return words.some(s => s.text.trim()) || !thumbs ? lines(spanText(words)) : 0; };

/**
 * Blocks until `budget` lines are spent (estimated, CHARS_PER_LINE); a block that would pass it is cut to what's left
 * and ends in "…", so a reply cut between blocks says so. Returns the lines used, for a quote inside a quote.
 */
function renderBlocks(blocks: MdBlock[], budget: number, p: MdProps, muted = false): { nodes: ReactNode[]; used: number; cut: boolean } {
  const c = p.colors;
  // Text style only: a caller's layout (flex, padding, margins) is the outer box's, never each block's or marker's.
  const faint: TextStyle = c ? { color: p.reading ? quiet(c.foregroundMuted, c, 1) : c.foregroundMuted } : { opacity: 0.75 };
  const base: StyleProp<TextStyle> = [textOf(p.style), wrap, muted ? faint : null];
  const out: ReactNode[] = [];
  const bounded = Number.isFinite(budget);
  let left = budget;
  let cut = false;
  for (let i = 0; i < blocks.length; i++) {
    if (left <= 0) { cut = true; break; }
    const b = blocks[i]!;
    switch (b.kind) {
      case "paragraph": case "heading": {
        const n = spanLines(b.spans, p.thumbs && b.kind === "paragraph");
        const block = b.kind === "paragraph" ? SpanBlock({ spans: b.spans, textStyle: base, numberOfLines: bounded ? left : undefined, ...p }) : null;
        if (block) { out.push(<View key={i} style={{ minWidth: 0 }}>{block}</View>); if (n > left) cut = true; left -= n; break; }
        out.push(<Text key={i} accessibilityRole={b.kind === "heading" ? "header" : undefined} style={[base, lay(spanText(b.spans)), b.kind === "heading" ? [headingStyle(b.level, base, p.reading), p.reading && { color: p.reading.foreground, marginTop: i && HEADING_AIR }] : null]} numberOfLines={bounded ? left : undefined} selectable={p.selectable}><Spans spans={b.spans} {...p} /></Text>);
        if (n > left) cut = true;
        left -= n; break;
      }
      case "list": {
        const rows: ReactNode[] = [], all = b.items.map(x => spanText(x.spans)).join();
        // One number column for the whole list ("10." as wide as "9."), and a nested item's marker under its parent's
        // words: indent by the top level's marker column plus the gap.
        const numbered = (m: string) => /^\d/.test(m);
        const numW = Math.max(18, 8 * Math.max(0, ...b.items.filter(x => numbered(x.marker)).map(x => x.marker.length)) + 2);
        const dotW = p.reading ? 14 : 10;
        const step = (b.ordered ? numW : dotW) + 6;
        for (let j = 0; j < b.items.length; j++) {
          if (left <= 0) { cut = true; break; }
          const it = b.items[j]!;
          const n = spanLines(it.spans, p.thumbs);
          const block = SpanBlock({ spans: it.spans, textStyle: base, numberOfLines: bounded ? left : undefined, ...p });
          // A task item: its box in place of the bullet (a numbered one keeps its number, the box after it).
          rows.push(<View key={j} style={[{ flexDirection: "row", gap: 6, minWidth: 0 }, from(all, "padding", it.depth * step)]}>
            {it.task && !numbered(it.marker) ? null : <Text style={[base, { flexShrink: 0, minWidth: numbered(it.marker) ? numW : dotW, fontVariant: ["tabular-nums"] }, faint, p.reading && !numbered(it.marker) && { fontSize: 17 }]}>{it.marker}</Text>}
            {it.task ? <TaskBox done={it.task === "done"} colors={c} size={boxSize(p.style)} /> : null}
            {block ?? <Text style={[base, lay(spanText(it.spans)), { flex: 1, minWidth: 0 }]} numberOfLines={bounded ? left : undefined} selectable={p.selectable}><Spans spans={it.spans} {...p} /></Text>}
          </View>);
          if (n > left) cut = true;
          left -= n;
        }
        out.push(<View key={i} accessibilityRole="list" style={[{ gap: p.reading ? 8 : 2, minWidth: 0 }, side(all)]}>{rows}</View>);
        break;
      }
      case "code": {
        const all = b.text.split("\n");
        const shown = bounded ? all.slice(0, Math.max(1, left)) : all;
        // Copy takes the whole block, a clamped one too.
        out.push(<CopyBlock key={i} text={b.text} colors={c} style={{ borderRadius: 6, backgroundColor: tintOf(c, 0.1), borderWidth: 1, borderColor: lineOf(c) }}>
          <TextRole role="code"><Text selectable style={[c ? { color: c.foreground } : p.style, { fontFamily: monoFamily, fontSize: 12, lineHeight: 17 }, preWrap]}>{shown.join("\n") + (shown.length < all.length ? "\n…" : "")}</Text></TextRole>
        </CopyBlock>);
        if (shown.length < all.length) return { nodes: out, used: budget, cut: false }; // the block already says "…"
        left -= lines(b.text); break;
      }
      case "quote": {
        const inner = renderBlocks(b.blocks, left, p, true);
        const said = spanText(flatSpans(b.blocks, " "));
        out.push(<View key={i} style={[{ minWidth: 0, gap: 4 }, side(said), from(said, "border", 2, tintOf(c, 0.4)), from(said, "padding", 8)]}>{inner.nodes}</View>);
        if (inner.cut) return { nodes: out, used: budget, cut: false };
        left -= inner.used; break;
      }
      case "rule": out.push(<View key={i} style={{ height: 1, backgroundColor: lineOf(c), marginVertical: 2 }} />); left -= 1; break;
      case "table": {
        // Rows past the budget are left out, and the cut says so; the head always shows.
        const fit = bounded ? Math.max(0, Math.min(b.rows.length, left - 1)) : b.rows.length;
        out.push(<MdTable key={i} block={fit < b.rows.length ? { ...b, rows: b.rows.slice(0, fit) } : b} total={b.rows.length} {...p} />);
        if (fit < b.rows.length) cut = true;
        left -= fit + 1; break;
      }
      // A fold is its summary line until opened; what it opens to isn't bounded (the developer asked for it).
      case "details": out.push(<Fold key={i} block={b} {...p} />); left -= 1; break;
    }
  }
  // Cut between blocks (or a block cut short): one muted "…" so the reply doesn't look complete.
  if (cut && !muted) out.push(<Text key="more" accessibilityLabel="More below" style={[base, faint]}>…</Text>);
  return { nodes: out, used: budget - Math.max(0, left), cut };
}

// ---------- GitHub's extras: task boxes, tables, folds (invariant 374, `pr-bodies-read-githubs-markdown`) ----------

/** A task box sized to the words beside it: about their cap height plus a little. */
const boxSize = (style: StyleProp<TextStyle>) => { const f = textOf(style).fontSize; return typeof f === "number" ? Math.max(12, Math.round(f * 0.95)) : 14; };

/** A task list item's box, read-only: a checkbox to assistive tech (checked or not, disabled), never pressable. */
function TaskBox({ done, colors: c, size }: { done: boolean; colors: Colors | undefined; size: number }) {
  // A box beside the words, drawn as a View: it takes the role's ratio itself, as the words do (invariant 479).
  size = scaleSize(size, useTypeScale());
  const on = c?.accent ?? NEUTRAL;
  // Line-height-ish top margin so the box sits on the first line of the item's words, not above them.
  return <View accessibilityRole="checkbox" accessibilityLabel={done ? "Done" : "Not done"} accessibilityState={{ checked: done, disabled: true }} aria-checked={done} aria-disabled
    style={{ width: size, height: size, marginTop: Math.round(size * 0.22), flexShrink: 0, borderRadius: 3, borderWidth: 1.5,
      borderColor: done ? on : withAlpha(c?.foregroundMuted ?? NEUTRAL, 0.7), backgroundColor: done ? on : "transparent", alignItems: "center", justifyContent: "center" }}>
    {done ? <Icon name="Check" size={size - 4} color={c?.accentForeground ?? "#ffffff"} /> : null}
  </View>;
}

const alignOf = (a: MdAlign): TextStyle => a === "center" ? { textAlign: "center" } : a === "right" ? { textAlign: "right" } : {};
const cellText = (cell: MdSpan[]) => cell.map(s => s.text).join("");
/** Each column's share of the width: its longest cell's length up to 40, never under 10 or its head's length plus a little, so short columns stay narrow and none starves; columnWidths keeps each head's words whole. */
export const columnWeights = (head: MdSpan[][], rows: MdSpan[][][]) => head.map((h, j) => Math.max(10, cellText(h).length + 4, Math.min(40, Math.max(...[h, ...rows.map(r => r[j] ?? [])].map(x => cellText(x).length)))));

/** A bold word's width at a font size, a little wider than the glyphs drawn (wide, capital, narrow and other letters). */
export const boldWordWidth = (word: string, size: number) => Math.ceil([...word].reduce((a, ch) => a + size * (/[mwMW@%]/.test(ch) ? 0.95 : /[A-Z0-9]/.test(ch) ? 0.72 : /[ijlt.,:;'|!]/.test(ch) ? 0.32 : 0.62), 0));
const CELL_PAD = 20;
/**
 * Each column's px width in a table `inner` px wide (invariant 430): first its head's longest word, and each cell's short
 * value whole or longest word, plus its padding and border, so no head or value breaks inside a word; the rest shared
 * by columnWeights. Null when the heads' words alone don't
 * fit: the rows stack instead.
 */
export function columnWidths(inner: number, head: MdSpan[][], rows: MdSpan[][][], size: number): number[] | null {
  // A cell's least room: a short value whole ("121 ms" on one line), else its longest word.
  const least = (t: string) => t.trim().length <= 12 ? boldWordWidth(t.trim(), size) : Math.max(0, ...t.split(/\s+/).map(w => boldWordWidth(w, size)));
  const min = head.map((h, j) => Math.max(0, ...cellText(h).split(/\s+/).map(w => boldWordWidth(w, size)), ...rows.map(r => least(cellText(r[j] ?? [])))) + CELL_PAD + (j ? 1 : 0));
  if (min.reduce((a, m) => a + m, 0) > inner) return null;
  const weights = columnWeights(head, rows);
  const out: (number | null)[] = head.map(() => null);
  for (let changed = true; changed;) {
    changed = false;
    const free = out.flatMap((w, j) => w === null ? [j] : []);
    const left = inner - out.reduce<number>((a, w) => a + (w ?? 0), 0);
    const sum = free.reduce((a, j) => a + weights[j]!, 0);
    for (const j of free) if (left * weights[j]! / sum < min[j]!) { out[j] = min[j]!; changed = true; }
    if (!changed) for (const j of free) out[j] = left * weights[j]! / sum;
  }
  return out as number[];
}

/**
 * A table that wraps: as a grid when every column gets room (tableFits, and each head's longest word: columnWidths), each cell's words wrapping inside it, else
 * each row stacked as "head  cell" lines. Never wider than its box, so the page never scrolls sideways (invariant 155).
 */
function MdTable({ block: b, total, ...p }: { block: Extract<MdBlock, { kind: "table" }>; total: number } & MdProps) {
  const [width, setWidth] = useState(0);
  const c = p.colors;
  const words = textOf(p.style);
  const base: StyleProp<TextStyle> = [words, wrap];
  const muted: TextStyle = c ? { color: c.foregroundMuted } : { opacity: 0.75 };
  const line = lineOf(c);
  const cols = b.head.length;
  const label = `Table, ${cols} column${cols === 1 ? "" : "s"}, ${total} row${total === 1 ? "" : "s"}`;
  const more = total > b.rows.length ? <Text style={[base, muted]}>{`${total - b.rows.length} more row${total - b.rows.length === 1 ? "" : "s"}…`}</Text> : null;
  const onLayout = (e: { nativeEvent: { layout: { width: number } } }) => { const w = Math.round(e.nativeEvent.layout.width); if (w !== width) setWidth(w); };
  const frame: ViewStyle = { minWidth: 0, alignSelf: "stretch", borderWidth: 1, borderColor: line, borderRadius: 6, overflow: "hidden" };
  // The columns are measured at the size the words draw (the role's ratio, invariant 479), never the written size: at a
  // raised Content size a head word measured small broke inside itself (invariant 430).
  const drawnSize = scaleSize(typeof words.fontSize === "number" ? words.fontSize : 14, useTypeScale());
  const widths = width > 0 ? columnWidths(width - 2, b.head, b.rows, drawnSize) : null;
  if (!tableFits(width, cols) || (width > 0 && !widths)) {
    return <View accessibilityLabel={label} onLayout={onLayout} style={{ minWidth: 0, alignSelf: "stretch", gap: 6 }}>
      {b.rows.map((r, i) => <View key={i} accessibilityLabel={`Row ${i + 1}`} style={[frame, { paddingHorizontal: 10, paddingVertical: 6, gap: 3 }]}>
        {r.map((cell, j) => cellText(cell).trim() || cellText(b.head[j]!).trim() ? <Text key={j} style={base} selectable={p.selectable}>
          <Text style={[muted, { fontWeight: "600" }]}><Spans spans={b.head[j]!} {...p} /></Text>{"  "}<Spans spans={cell} {...p} />
        </Text> : null)}
      </View>)}
      {b.rows.length ? null : <View style={[frame, { paddingHorizontal: 10, paddingVertical: 6 }]}><Text style={[base, { fontWeight: "600" }]}>{b.head.map(cellText).join(" · ")}</Text></View>}
      {more}
    </View>;
  }
  const weights = columnWeights(b.head, b.rows), all = spanText(flatSpans([b], " "));
  const sum = weights.reduce((a, w) => a + w, 0);
  // Measured: px widths (each head keeps its longest word); before the first layout, the weights' shares.
  const widthOf = (j: number): DimensionValue => widths ? widths[j]! : `${(weights[j]! / sum) * 100}%`;
  const row = (cells: MdSpan[][], head: boolean, i: number) => <View key={i} style={[{ flexDirection: "row", minWidth: 0 },
    head ? { backgroundColor: tintOf(c, 0.08) } : null, i > 0 || !head ? { borderTopWidth: head ? 0 : 1, borderTopColor: line } : null]}>
    {cells.map((cell, j) => <View key={j} style={{ width: widthOf(j), flexShrink: 0, minWidth: 0, paddingHorizontal: 10, paddingVertical: 6, ...from(all, "border", j ? 1 : 0, line) }}>
      <Text style={[base, lay(cellText(cell)), readsAs(all) === "rtl" ? { textAlign: "right" } : null, alignOf(b.align[j] ?? null), head ? { fontWeight: "600" } : null]} selectable={p.selectable}><Spans spans={cell} {...p} /></Text>
    </View>)}
  </View>;
  return <View accessibilityLabel={label} onLayout={onLayout} style={{ minWidth: 0, alignSelf: "stretch", gap: 4 }}>
    <View style={[frame, side(all)]}>{row(b.head, true, 0)}{b.rows.map((r, i) => row(r, false, i + 1))}</View>
    {more}
  </View>;
}

/** `<details>`: its summary as a button with a chevron, closed unless the tag says open; opening shows its blocks. */
function Fold({ block: b, ...p }: { block: Extract<MdBlock, { kind: "details" }> } & MdProps) {
  const [open, setOpen] = useState(b.open);
  const c = p.colors;
  const words = textOf(p.style);
  // The chevron is an icon, not text: it takes the role's ratio itself (invariant 479).
  const size = scaleSize(typeof words.fontSize === "number" ? Math.max(12, Math.round(words.fontSize)) : 14, useTypeScale());
  const summary = b.summary.map(s => s.text).join("");
  return <View style={{ minWidth: 0, alignSelf: "stretch", gap: 6 }}>
    <Pressable accessibilityRole="button" accessibilityLabel={summary} accessibilityHint={open ? "Hides what it holds" : "Shows what it holds"} accessibilityState={{ expanded: open }}
      onPress={() => setOpen(!open)} style={{ flexDirection: "row", alignItems: "flex-start", gap: 4, alignSelf: "flex-start", maxWidth: "100%", minWidth: 0 }}>
      <View style={{ marginTop: Math.round(size * 0.2) }}><Icon name={open ? "ChevronDown" : "ChevronRight"} size={size} color={c?.foregroundMuted ?? NEUTRAL} /></View>
      <Text style={[words, wrap, { fontWeight: "600", flexShrink: 1, minWidth: 0 }]}><Spans spans={b.summary} {...p} plain /></Text>
    </Pressable>
    {open && b.blocks.length ? <View style={{ minWidth: 0, gap: gapOf(p), paddingLeft: size + 4 }}>{renderBlocks(b.blocks, Infinity, p).nodes}</View> : null}
  </View>;
}
