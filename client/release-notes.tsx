import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { openLinkQuietly } from "./open-link";
import { PagedRows, usePagedList } from "./paged-list";
import { Image, Platform, View, useWindowDimensions, type ScrollView as NativeScrollView, type StyleProp, type ViewStyle } from "react-native";
import { Pressable, Text } from "./text";
import { AutoSheet, Layer, SheetProbe, useHostOverlayClear, useRefused } from "./layer";
import { useRoutedRpc as useRpc } from "./fleet";
import { useJoinedRpc } from "./joined-reads";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { releaseNotesRpc, whatsNewSeenRpc } from "../shared/contracts";
import { PLUGIN_NAME, fullCount, inlineRuns, offersFullList, seeAllLabel, notesFeed, plainInline, richRuns, versionReleaseUrl, whatsNew, type FeedNote, type InlineRun, type NoteBlock, type ReleaseNote } from "../shared/changelog";
import { claimNotes, holdsNotes, notesPageVersion, persistent, raiseSeen, releaseNotes, seenOnDevice, subscribeNotes } from "./notes-seen";
import { useViewVersion } from "./view-store";
import { Button, errorText, text, useTopInset, type Theme } from "./kit";
import { useOnboarding } from "./onboarding";
import { notesStartKey, releaseNotesKey, updatesKey, useInstalledVersion } from "./install-scope";
import { SkeletonText, skeletonColor, useReducedMotion } from "./motion";
import { NOTES_SCROLL_ATTR, notesScrollbarCss } from "../shared/notes-scrollbar";
import { ImageViewer, ImageViewerContext, refocus, useImageViewer, type ViewedImage } from "./image-viewer";
import { STABLE_GUTTER } from "./scroll-gutter";
import { hoverTitle } from "./hover-title";
import { useText } from "./i18n";
import { dateText } from "../shared/kept-intl";

/**
 * Release notes on the client: What's new, one scroll of every stable version's notes, shown after an update and from
 * Home's version line and Settings. The notes come from the installed package's CHANGELOG.md through
 * `follow.release-notes`, read once per installed version (invariant 198, `client/install-scope.ts`).
 */

export { releaseNotesKey, updatesKey };
/** Every note in full, read when notes open. */
export function useReleaseNotes(enabled = true) {
  const read = useRpc(releaseNotesRpc);
  useInstalledVersion();
  return useQuery({ queryKey: releaseNotesKey, queryFn: () => read({}), staleTime: Infinity, retry: 1, enabled });
}
/**
 * What start needs: this host's version record and which versions have notes, not their words (they only grow: 261 KB
 * for 24 versions, 2026-12-24). An older worker answers with the words too.
 */
export function useNotesStart() {
  const read = useJoinedRpc(releaseNotesRpc, "painted");
  useInstalledVersion();
  const start = useQuery({ queryKey: notesStartKey, queryFn: () => read({ start: true }), staleTime: Infinity, retry: 1 });
  const whole = useReleaseNotes(false);
  return start.data ?? whole.data;
}

/** A version's date in full, as Paseo's notes write it: "November 26, 2026". */
const fmtDate = (iso: string | null) => iso ? dateText(new Date(`${iso}T12:00:00`), undefined, { day: "numeric", month: "long", year: "numeric" }) : null;


/** The release pages and every link in the notes open through here: Follow-up's one link opener. */
const openReleases = (url: string) => openLinkQuietly(url);

/**
 * A line's text with its bold runs semibold (the weight headings use) and its links live: underlined, read as links,
 * opened in the browser on a tap (invariant 120: a link the notes are written with is a link on screen). The plain text
 * when nothing is bold or linked.
 */
const inline = (line: string, runs: InlineRun[] | undefined, theme: Theme, openUrl: (url: string) => void): ReactNode =>
  runs ? runs.map((r, i) => r.url
    ? <Text key={i} accessibilityRole="link" accessibilityHint="Opens in your browser" onPress={() => openUrl(r.url!)}
      style={{ color: theme.colors.foreground, textDecorationLine: "underline", ...(r.bold ? { fontWeight: "600" } : {}) }}>{r.text}</Text>
    : r.bold ? <Text key={i} style={{ fontWeight: "600" }}>{r.text}</Text> : r.text) : line;

/** One bullet: a small dot and its text. */
function Bullet({ text: line, runs, theme, compact, openUrl }: { text: string; runs?: InlineRun[]; theme: Theme; compact: boolean; openUrl: (url: string) => void }) {
  const c = theme.colors; const t = text(c, compact);
  return <View style={{ flexDirection: "row", gap: 8 }}>
    <View style={{ width: 4, height: 4, borderRadius: 2, marginTop: compact ? 8 : 7, backgroundColor: c.foregroundMuted }} />
    <Text style={[t.body, { flex: 1 }]}>{inline(line, runs, theme, openUrl)}</Text>
  </View>;
}

/**
 * A screenshot in the notes: at most its CSS width (never larger than the UI it shows) and at most the column, left
 * aligned like the text, at its own shape (reserved before it loads, so nothing below it jumps), in a hairline frame
 * with the host's radius. It loads by URL; if it can't (offline, blocked), it is left out entirely, with
 * no empty frame. It is a button (react-native-web maps no role from "imagebutton"). A tap shows it larger in Follow-up's image viewer, over the notes; it never opens a browser tab.
 */
function NoteImage({ block, theme, compact }: { block: Extract<NoteBlock, { kind: "image" }>; theme: Theme; compact: boolean }) {
  const c = theme.colors;
  const [failed, setFailed] = useState(false);
  const [aspect, setAspect] = useState(block.aspect ?? 16 / 10);
  const viewer = useImageViewer();
  const self = useRef<View>(null);
  // Outside a notes dialog (Settings' inline notes) the image shows its own viewer.
  const [own, setOwn] = useState(false);
  if (failed) return null;
  const image: ViewedImage = { url: block.url, label: block.text, width: block.width, aspect };
  return <>
  <Pressable ref={self} role="button" accessibilityLabel={block.text} accessibilityHint="Shows the image larger"
    onPress={() => { if (viewer) viewer(image, self.current); else setOwn(true); }}
    style={state => ({ alignSelf: "stretch", maxWidth: block.width ?? undefined, marginVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: (state as { hovered?: boolean }).hovered ? c.foregroundMuted : c.border, overflow: "hidden", backgroundColor: c.surface1, opacity: state.pressed ? 0.85 : 1, cursor: "zoom-in" } as object)}>
    <Image source={{ uri: block.url }} accessibilityIgnoresInvertColors resizeMode="cover" style={{ width: "100%", aspectRatio: aspect }}
      onError={() => setFailed(true)}
      onLoad={e => { const src = (e.nativeEvent as { source?: { width?: number; height?: number } } | undefined)?.source; if (!block.aspect && src?.width && src?.height) setAspect(src.width / src.height); }} />
  </Pressable>
  {own && <ImageViewer image={image} onClose={() => { setOwn(false); refocus(self.current); }} />}
  </>;
}

/**
 * A version's full list, in place under its curated notes: folded, one quiet "See all N changes" row; opened, the
 * changes by area, a page at a time, with Show less (the same paging every long list uses, client/paged-list.tsx).
 * N is the list counted (`fullCount`), the number the CHANGELOG's "All N changes since X" says. 2026-12-14, the
 * developer: the curated notes "don't make it clear just how much we did this release", and "maybe add a toggle to
 * open the full ones straight in the UI popup?"
 */
function FullList({ note, theme, compact, openUrl }: { note: ReleaseNote; theme: Theme; compact: boolean; openUrl: (url: string) => void }) {
  const c = theme.colors; const t = text(c, compact);
  const [open, setOpen] = useState(false);
  const entries = offersFullList(note) ? note.full ?? [] : [];
  const page = usePagedList({ items: entries, open, onToggle: () => setOpen(v => !v), preview: 0, theme, compact, noun: "changes", showAll: seeAllLabel(fullCount(note)) });
  if (!entries.length) return null;
  const from = page.info?.from ?? 0;
  return <View style={{ gap: 8, marginTop: 4 }}>
    {page.shown.map((e, i) => {
      // An area's name opens its first change on the page, so a page that starts mid-area still says where it is.
      const head = i === 0 || entries[from + i - 1]?.area !== e.area;
      const runs = inlineRuns(e.text);
      return <View key={from + i} style={{ gap: 8 }}>
        {head && <Text accessibilityRole="header" style={[t.label, { marginTop: i ? 12 : 4 }]}>{e.area}</Text>}
        <Bullet text={plainInline(e.text)} runs={richRuns(runs) ? runs : undefined} theme={theme} compact={compact} openUrl={openUrl} />
      </View>;
    })}
    {page.footer}
  </View>;
}

/**
 * One version's notes. Shared by What's new and Settings' update card, each with "See all N changes" under them
 * when the version has a full list (`FullList`). A curated section (an intro, headings,
 * paragraphs and images, like 2.0.0) reads in full as written, its intro as the first paragraph; whatever follows a
 * `---` rule (the credits) reads as a quiet footnote. Every bullet shows: only a caller that previews a version
 * (Settings' "What's in X", `max`) folds a long list behind "Show all N".
 */
export function VersionNotes({ note, theme, compact = false, max = Infinity, openUrl = openReleases }: { note: ReleaseNote; theme: Theme; compact?: boolean; max?: number; openUrl?: (url: string) => void }) {
  const c = theme.colors; const t = text(c, compact);
  const [all, setAll] = useState(false);
  // A preview (`max`) folds behind "Show all N", which opens pages, never every bullet (client/paged-list.tsx).
  const page = usePagedList({ items: note.items, open: all, onToggle: () => setAll(v => !v), preview: max, theme, compact, noun: "changes" });
  if (note.blocks?.length) {
    const quietFrom = note.blocks.findIndex(b => b.kind === "rule");
    // Headings sit a step above body text and closer to the paragraph they open than to the one before.
    return <View style={{ gap: 8 }}>
      {note.blocks.map((b, i) => {
        const quiet = quietFrom >= 0 && i > quietFrom;
        if (b.kind === "image") return <NoteImage key={i} block={b} theme={theme} compact={compact} />;
        if (b.kind === "rule") return <View key={i} style={{ height: 1, backgroundColor: c.border, marginTop: 16, marginBottom: 4 }} />;
        // Section headings: body size, semibold (the label role), so in the feed the version number stays the strongest
        // line and a curated section's headings read as its parts, never as versions of their own.
        if (b.kind === "heading") return <Text key={i} accessibilityRole="header" style={[quiet ? [t.meta, { fontWeight: "600" }] : [t.label, { marginTop: i ? 12 : 0 }]]}>{b.text}</Text>;
        if (b.kind === "text") return <Text key={i} style={[quiet ? t.meta : t.body]}>{inline(b.text, b.runs, theme, openUrl)}</Text>;
        return <Bullet key={i} text={b.text} runs={b.runs} theme={theme} compact={compact} openUrl={openUrl} />;
      })}
      <FullList note={note} theme={theme} compact={compact} openUrl={openUrl} />
    </View>;
  }
  return <View style={{ gap: 8 }}>
    {page.shown.map((item, i) => { const runs = inlineRuns(item); return <Bullet key={i} text={plainInline(item)} runs={richRuns(runs) ? runs : undefined} theme={theme} compact={compact} openUrl={openUrl} />; })}
    {page.footer}
    <FullList note={note} theme={theme} compact={compact} openUrl={openUrl} />
  </View>;
}

/**
 * A version's header row, as Paseo's own What's new draws it: the number on the left, an Installed pill on the one
 * this host runs, the date on the right, and a rule under it. A heading for screen readers ("2.4.1, installed,
 * November 25, 2026"), so they can jump version to version.
 */
function VersionHeader({ note, theme, compact }: { note: FeedNote; theme: Theme; compact: boolean }) {
  const c = theme.colors; const t = text(c, compact);
  const date = fmtDate(note.date);
  return <View accessibilityRole="header" accessibilityLabel={[note.version, note.installed ? "installed" : null, date].filter(Boolean).join(", ")}
    style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingBottom: compact ? 10 : 12, borderBottomWidth: 1, borderBottomColor: c.border }}>
    <Text style={{ color: c.foreground, fontSize: compact ? 19 : 18, lineHeight: compact ? 25 : 24, fontWeight: "500", fontVariant: ["tabular-nums"] }}>{note.version}</Text>
    {note.installed && <View style={{ paddingHorizontal: 8, paddingVertical: 1, borderRadius: 999, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface2 }}>
      <Text style={[t.meta, { color: c.foregroundMuted }]}>Installed</Text>
    </View>}
    <View style={{ flex: 1 }} />
    {date && <Text numberOfLines={1} style={[t.meta, { flexShrink: 1 }]}>{date}</Text>}
  </View>;
}

/** The words of every version's last line, the link to its GitHub release page. */
export const FULL_CHANGELOG = "Full changelog";
/**
 * A version's last line: its full changelog on its GitHub release page (`versionReleaseUrl`), added for every version
 * by the code, never written into CHANGELOG.md by hand (invariant 313, `every-version-links-its-full-changelog`).
 * A quiet link in the notes' meta style with the open-in-browser glyph, so it reads as a way out, not as a change.
 */
function FullChangelogLink({ note, url, theme, compact, openUrl }: { note: FeedNote; url: string; theme: Theme; compact: boolean; openUrl: (url: string) => void }) {
  const c = theme.colors; const t = text(c, compact);
  return <Pressable accessibilityRole="link" accessibilityLabel={`${note.tag} full changelog on GitHub`} accessibilityHint="Opens in your browser"
    hitSlop={compact ? 10 : 4} onPress={() => openUrl(url)} style={{ alignSelf: "flex-start", marginTop: 2 }}>
    {state => <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <Text style={[t.meta, { color: state.pressed || (state as { hovered?: boolean }).hovered ? c.foreground : c.foregroundMuted, textDecorationLine: "underline" }]}>{FULL_CHANGELOG}</Text>
      <Icon name="ExternalLink" size={12} color={c.foregroundMuted} />
    </View>}
  </Pressable>;
}

/** A version can carry tens of blocks and screenshots: a page of the feed holds a few versions. */
export const VERSIONS_PER_PAGE = 5;
/**
 * Every version, newest first: each one's header, its notes and the link to its full changelog, nothing folded,
 * `VERSIONS_PER_PAGE` versions a page.
 */
export function NotesFeed({ feed, theme, compact, releases = null, openUrl = openReleases }: { feed: readonly FeedNote[]; theme: Theme; compact: boolean; releases?: string | null; openUrl?: (url: string) => void }) {
  return <View style={{ gap: compact ? 32 : 36 }}>
    <PagedRows items={feed} size={VERSIONS_PER_PAGE} theme={theme} compact={compact} noun="versions" row={n => { const url = versionReleaseUrl(releases, n.tag); return <View key={n.version} style={{ gap: compact ? 14 : 16 }}>
      <VersionHeader note={n} theme={theme} compact={compact} />
      <VersionNotes note={n} theme={theme} compact={compact} openUrl={openUrl} />
      {url && <FullChangelogLink note={n} url={url} theme={theme} compact={compact} openUrl={openUrl} />}
    </View>; }} />
  </View>;
}

/**
 * The notes' scroll body: its scrollbar stays visible whenever the notes overflow. Web: the scoped style above, put
 * in the page once and kept to the current theme. Android: persistentScrollbar. iOS: native.
 */
function NotesScroll({ theme, style, contentContainerStyle, children }: { theme: Theme; style: StyleProp<ViewStyle>; contentContainerStyle: StyleProp<ViewStyle>; children: ReactNode }) {
  const ref = useRef<NativeScrollView>(null);
  const css = notesScrollbarCss(theme.colors);
  useEffect(() => {
    type El = { id: string; textContent: string | null; isConnected: boolean; setAttribute(k: string, v: string): void };
    const doc = (globalThis as { document?: { getElementById(id: string): El | null; createElement(tag: string): El; head: { appendChild(el: El): void } } }).document;
    if (Platform.OS !== "web" || !doc) return;
    const node = ((ref.current as unknown as { getScrollableNode?: () => unknown } | null)?.getScrollableNode?.() ?? ref.current) as { setAttribute?: (k: string, v: string) => void } | null;
    node?.setAttribute?.(NOTES_SCROLL_ATTR, "");
    const id = "follow-up-notes-scrollbar";
    const tag = doc.getElementById(id) ?? Object.assign(doc.createElement("style"), { id });
    if (tag.textContent !== css) tag.textContent = css;
    if (!tag.isConnected) doc.head.appendChild(tag);
  }, [css]);
  return <ScrollView ref={ref} style={[STABLE_GUTTER, style]} contentContainerStyle={contentContainerStyle} showsVerticalScrollIndicator persistentScrollbar>{children}</ScrollView>;
}

/**
 * What's new and the release notes are one view, so one title, naming the plugin from its manifest (the view's
 * `name`): "What's new in Follow-up". Exported for the tests.
 */
export const notesTitle = (name: string) => `What's new in ${name}`;

/** The host sheet's own inset on the phone, so our body lines up with its title. */
const SHEET_INSET = 24;
/**
 * Desktop draws the notes in a dialog of our own, so its header can carry the open-in-browser icon beside the X (the
 * host's Modal has a title and nothing else). The dialog is as wide as the reading column plus its inset, and nothing
 * inside caps itself: text, version rules, dates, screenshots, the credits' rule and the header's icons all share one
 * right edge (2026-11-26: an 840px dialog capped only its text at 600px, leaving a dead band right of every line, the
 * rules and icons past it). 2026-11-30, the developer: "widen the release notes popup a bit, so these get in nice":
 * 2.6.0's screenshots read small in a 600px column, so it is 720 (about 100 characters a line at the notes' size),
 * never past the window less 48. A screenshot shows larger in the image viewer.
 */
const NOTES_COLUMN = 720; const DIALOG_INSET = 24;
/** The most of the window the desktop dialog takes. */
const NOTES_MAX_HEIGHT = 0.85;

/**
 * The desktop dialog, drawn like the host's (same dim, card and X) with Paseo's What's new header: a gift, the title,
 * the release pages and Close. `onDismiss` is the notes' own close: Esc, the dim and the X all go through it.
 */
function NotesDialog({ title, open, onDismiss, theme, width, releases, openUrl, children, overlay }: { title: string; open: boolean; onDismiss: () => void; theme: Theme; width: number; releases: string | null; openUrl: (url: string) => void; children: ReactNode; overlay?: ReactNode }) {
  const tr = useText();
  const c = theme.colors;
  const reduced = useReducedMotion();
  const inset = useTopInset();
  const close = useRef<View>(null);
  useEffect(() => { if (open) (close.current as unknown as { focus?: () => void } | null)?.focus?.(); }, [open]);
  const headerButton = (state: { hovered?: boolean }) => ({ padding: 8, borderRadius: 8, backgroundColor: state.hovered ? c.surface1 : "transparent" });
  return <Layer visible={open} animationType={reduced ? "none" : "fade"} onRequestClose={onDismiss}>
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, paddingTop: 24 + inset, backgroundColor: "rgba(0,0,0,0.55)" }}>
      <Pressable accessible={false} focusable={false} importantForAccessibility="no" onPress={onDismiss} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
      <View role="dialog" aria-modal aria-label={title} style={{ width, maxHeight: `${NOTES_MAX_HEIGHT * 100}%`, flexShrink: 1, minHeight: 0, overflow: "hidden", backgroundColor: c.surface0, borderRadius: 12, borderWidth: 1, borderColor: c.surface2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: DIALOG_INSET, paddingRight: DIALOG_INSET - 8, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: c.surface2 }}>
          <Icon name="Gift" size={16} color={c.foregroundMuted} />
          <Text role="heading" numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 14, fontWeight: "500" }}>{title}</Text>
          {releases && <Pressable {...hoverTitle(tr("app.iconLabel.notesOnGitHub"))} accessibilityRole="link" accessibilityLabel={tr("app.iconLabel.notesOnGitHub")} accessibilityHint="Every version's full changelog, in your browser" onPress={() => openUrl(releases)} style={state => headerButton(state as { hovered?: boolean })}>
            {state => <Icon name="ExternalLink" size={16} color={state.pressed ? c.foreground : c.foregroundMuted} />}
          </Pressable>}
          <Pressable {...hoverTitle(tr("common.close"), close)} accessibilityRole="button" accessibilityLabel={tr("common.close")} onPress={onDismiss} style={state => headerButton(state as { hovered?: boolean })}>
            {state => <Icon name="X" size={16} color={state.pressed ? c.foreground : c.foregroundMuted} />}
          </Pressable>
        </View>
        <NotesScroll theme={theme} style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={{ paddingHorizontal: DIALOG_INSET, paddingTop: 24, paddingBottom: 32 }}>{children}</NotesScroll>
      </View>
      {overlay}
    </View>
  </Layer>;
}

/**
 * "What's new in X": every stable version's notes in one scroll, newest first, like Paseo's own (invariant 120,
 * `notes-read-like-one-feed`). It always opens at the top, the newest version; older ones are a scroll away, never a
 * fold or a second view. Desktop: our dialog, with the release pages (each version's full changelog) behind the
 * header's open-in-browser icon. Phone: the host's sheet with our scroll body and a pinned footer, so Close and the
 * release pages stay in thumb reach however long the notes are. A tapped screenshot opens the image viewer over the
 * notes; Esc or a click closes the viewer first, then the notes.
 */
export function WhatsNewSheet({ open, name, feed, waiting, releases, theme, compact, onClose, onRefused, openUrl = openReleases }: { /** Drawn in place of the notes while they are read. */ waiting?: ReactNode; open: boolean; name: string; feed: readonly FeedNote[]; releases: string | null; theme: Theme; compact: boolean; onClose: () => void; onRefused?: () => void; openUrl?: (url: string) => void }) {
  const tr = useText();
  const c = theme.colors;
  const [viewing, setViewing] = useState<{ image: ViewedImage; from: unknown } | null>(null);
  const win = useWindowDimensions();
  if (!feed.length && !waiting) return null;
  const closeViewer = () => { const from = viewing?.from; setViewing(null); refocus(from); };
  const dismiss = () => { if (viewing) closeViewer(); else onClose(); };
  const viewer = viewing && <ImageViewer image={viewing.image} onClose={closeViewer} />;
  const body = <ImageViewerContext.Provider value={(image, from) => setViewing({ image, from })}>
    {feed.length ? <NotesFeed feed={feed} theme={theme} compact={compact} releases={releases} openUrl={openUrl} /> : waiting}
  </ImageViewerContext.Provider>;
  const title = notesTitle(name);
  // The viewer is a Modal of its own over the notes (FullWindow), so Esc and the dim close it first.
  if (!compact) return <NotesDialog title={title} open={open} onDismiss={dismiss} theme={theme} releases={releases} openUrl={openUrl}
    width={Math.min(NOTES_COLUMN + 2 * DIALOG_INSET, win.width - 48)} overlay={viewer}>{body}</NotesDialog>;
  return <AutoSheet title={title} open={open} onClose={dismiss} onRefused={onRefused}>
    <NotesScroll theme={theme} style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: SHEET_INSET, paddingTop: 16, paddingBottom: 24 }}>{body}</NotesScroll>
    <View style={{ borderTopWidth: 1, borderTopColor: c.border, flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: c.surface1, paddingHorizontal: SHEET_INSET - 8, paddingTop: 8, paddingBottom: 12 }}>
      {releases && <Button title="On GitHub" icon="ExternalLink" kind="ghost" theme={theme} compact accessibilityLabel={tr("app.iconLabel.notesOnGitHub")} accessibilityHint="Every version's full changelog, in your browser" onPress={() => openUrl(releases)} />}
      <Button title="Close" kind="secondary" theme={theme} compact grow onPress={onClose} />
    </View>
    {viewer}
  </AutoSheet>;
}

/**
 * Notes for versions out but not installed, and the version on offer (its tag names an rc's release page), from the
 * updater's view when it has been read (never fetched for this).
 */
function usePendingNotes(): { pending: readonly ReleaseNote[]; offered: string | null } {
  const view = useQueryClient().getQueryData<{ pendingNotes?: ReleaseNote[]; phase?: { version?: string } }>(updatesKey);
  const pending = view?.pendingNotes ?? [];
  return { pending, offered: pending.length && typeof view?.phase?.version === "string" ? view.phase.version : null };
}

/**
 * Shows "What's new" once per device per version, on whichever Follow-up surface mounts first (Home, the workspace
 * panel or the sidebar item), after an update with notes (shared/changelog.ts `whatsNew`). Never on a first install,
 * after a beta, with Settings → General's switch off, or while setup is showing or still loading. Closed notes stay
 * closed on this device, whichever host shows next (closed-notes-stay-closed, client/notes-seen.ts).
 */
export function WhatsNewGate({ theme, compact }: { surface: string; theme: Theme; compact: boolean }) {
  const view = useNotesStart();
  // Pending counts as showing, so What's new never flashes up before the setup flow takes the screen.
  const ob = useOnboarding();
  const onboarding = ob.isPending || !!ob.data?.show;
  const pageVersion = useSyncExternalStore(subscribeNotes, notesPageVersion, notesPageVersion);
  const me = useRef({}).current;
  const seen = useRpc(whatsNewSeenRpc); const cache = useQueryClient();
  const { pending, offered } = usePendingNotes();
  const viewVersion = useViewVersion();
  const decision = useMemo(() => {
    const deviceSeen = view ? seenOnDevice(view) : undefined;
    return view && deviceSeen !== undefined ? whatsNew({ installed: view.version, deviceSeen, previous: view.previous, onboarding, enabled: view.enable_whats_new, notes: view.notes }) : null;
  }, [view, onboarding, viewVersion, pageVersion]);
  // A surface whose sheet the host refused (a closed phone sidebar) leaves the notes to one on screen (invariant a-close-is-a-press).
  const { refused, probing, onRefused, onDrawn } = useRefused(() => releaseNotes(me));
  useEffect(() => {
    if (!decision || !view) return;
    if (!decision.show) { releaseNotes(me); if (decision.record && persistent()) raiseSeen(decision.record); return; }
    if (!refused) claimNotes(me);
  }, [decision, view, me, pageVersion, refused]);
  useEffect(() => () => releaseNotes(me), [me]);
  // Closed marks this version seen, so after a live update the new version's notes open again (invariant 198).
  const wants = !!view && !!decision?.show && holdsNotes(me);
  // Never over a host overlay (the plugin approval sheet, a host dialog): wait, and step aside while one opens (invariant 431).
  const clear = useHostOverlayClear(wants);
  // The words are read once this sheet is the one to open; notes of the version before an update don't count.
  const read = useReleaseNotes(wants).data;
  const words = read?.version === view?.version ? read : undefined;
  if (!view || !wants) return null;
  if (probing) return <SheetProbe open={clear} onRefused={onRefused} onDrawn={onDrawn} />;
  if (!words) return null;
  const close = () => {
    raiseSeen(view.version);
    void seen({ version: view.version }).then(v => { cache.setQueryData(releaseNotesKey, v); cache.setQueryData(notesStartKey, v); }, () => undefined);
  };
  return <WhatsNewSheet open={clear} name={view.name} feed={notesFeed(words.notes, words.version, pending, offered)} releases={words.releases} theme={theme} compact={compact} onClose={close} onRefused={onRefused} />;
}

/** What's new opened by hand (Home's version line, Settings → General): the same scroll, opened at the newest version. */
export function ReleaseNotesSheet({ theme, compact, onClose }: { theme: Theme; compact: boolean; onClose: () => void }) {
  const tr = useText();
  const start = useNotesStart();
  const { data: words, error } = useReleaseNotes();
  const view = words ?? start ?? { name: PLUGIN_NAME, releases: null };
  const { pending, offered } = usePendingNotes();
  const win = useWindowDimensions();
  // It opens on the press; the words arrive a moment later the first time. The placeholder fills the tallest the sheet
  // gets, as the notes do, so nothing moves when they replace it.
  const waiting = words ? undefined : error
    ? <Text accessibilityRole="alert" style={[text(theme.colors, compact).body, { color: theme.colors.statusDanger }]}>{tr("app.releaseNotes.readFailed", { error: errorText(error) })}</Text>
    : <SkeletonText lines={Math.ceil(win.height * NOTES_MAX_HEIGHT / 24)} lineHeight={24} color={skeletonColor(theme.colors)} label={tr("app.releaseNotes.reading")} />;
  return <WhatsNewSheet open name={view.name} feed={words ? notesFeed(words.notes, words.version, pending, offered) : []} waiting={waiting} releases={view.releases} theme={theme} compact={compact} onClose={onClose} />;
}
