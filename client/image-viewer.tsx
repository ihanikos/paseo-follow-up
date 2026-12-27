import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Image, Platform, View, useWindowDimensions, type GestureResponderEvent } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text } from "./text";
import { useKeyboard } from "./keyboard";
import { useTopInset } from "./kit";
import { inkOn, withAlpha } from "./theme";
import { FILL, FullWindow } from "./full-window";
import { KEY_BOX, VIEWER_ROOM, boxAt, boxFromDrag, composerSpot, fitImage, nudgeBox, type FracBox, type ViewedImage } from "../shared/image-fit";
import { boxKey } from "../shared/prs-keys";
import { boxWhere } from "../shared/pr-review";
import { Zoomable, zoomsHere } from "./zoomable";
import { hoverTitle } from "./hover-title";
import { useText } from "./i18n";
export type { ViewedImage };

/**
 * Seeing a release-notes screenshot larger, inside Paseo: never a browser tab. Paseo's SDK (0.15, 0.16) has no image
 * viewer for plugins, so this one follows the app's own chat lightbox (attachment-lightbox.tsx): a 90% black
 * backdrop, the image fitted to the window, an X in the corner, and a click, Esc or the X closes it.
 */


/**
 * Who shows the viewer. A notes dialog provides it so one viewer sits inside the dialog's own focus scope, and its
 * close (Esc, the backdrop) shuts the viewer first; anywhere else NoteImage shows its own.
 */
export const ImageViewerContext = createContext<((image: ViewedImage, from: unknown) => void) | null>(null);
export const useImageViewer = () => useContext(ImageViewerContext);

/**
 * The viewer, always at the top of the page in a Modal of its own (FullWindow, a-full-window-layer-covers-the-window):
 * over the notes dialog it is the topmost Modal, so Esc and the dim close it before the notes.
 */
export function ImageViewer({ image, onClose, draw }: { image: ViewedImage; onClose: () => void; draw?: DrawMode }) {
  const tr = useText();
  const win = useWindowDimensions();
  const inset = useTopInset();
  const fit = fitImage(image, { width: win.width, height: win.height - inset });
  const { phone } = fit;
  // Drawing on a phone leaves room for the hint above and the bar or the docked composer below.
  const { width, height } = draw && phone ? fitImage(image, { width: win.width, height: win.height - inset - 150 }) : fit;
  const close = useRef<View>(null);
  // Focus lands on the X, so Tab, Enter and screen readers start in the viewer.
  useEffect(() => { (close.current as unknown as { focus?: () => void } | null)?.focus?.(); }, []);
  // A phone opens to look (zoom and pan, as before); its Comment turns drawing on and pauses the zoom.
  const [drawing, setDrawing] = useState(!!draw && !phone);
  const zooms = zoomsHere(); const room = VIEWER_ROOM[phone ? "phone" : "desktop"];
  if (draw && drawing) return <FullWindow onClose={onClose}><DrawLayer image={image} draw={draw} size={{ width, height }} phone={phone} inset={inset} onClose={onClose} onStop={phone ? () => setDrawing(false) : null} closeRef={close} /></FullWindow>;
  const picture = <Image source={{ uri: image.url }} accessibilityLabel={image.label} accessibilityIgnoresInvertColors resizeMode="contain" style={{ width, height, borderRadius: phone ? 0 : 6 }} />;
  return <FullWindow onClose={onClose}><View role="dialog" aria-modal aria-label={image.label} accessibilityViewIsModal style={{ ...FILL, paddingTop: inset, alignItems: "center", justifyContent: "center" }}>
    {/* The backdrop closes on a click anywhere, the image included; it is not a second button for screen readers. */}
    <Pressable accessible={false} focusable={false} importantForAccessibility="no" onPress={onClose} style={{ ...FILL, backgroundColor: "rgba(0,0,0,0.9)" }} />
    {zooms
      ? <Zoomable top={inset + room.top} bottom={room.bottom} onTap={onClose}>{picture}</Zoomable>
      : <View pointerEvents="none" style={{ marginTop: phone ? 36 : 0 }}>{picture}</View>}
    {/* A zoomed image runs under the status bar and the X: both stay readable on a bright one. */}
    {zooms && inset > 0 && <View pointerEvents="none" style={{ position: "absolute", top: 0, left: 0, right: 0, height: inset, backgroundColor: "rgba(0,0,0,0.65)" }} />}
    <Pressable {...hoverTitle(tr("cards.iconLabel.closeImage"), close)} accessibilityRole="button" accessibilityLabel={tr("cards.iconLabel.closeImage")} onPress={onClose} hitSlop={8}
      style={state => ({ position: "absolute", top: inset + (phone ? 8 : 12), right: phone ? 8 : 12, width: phone ? 44 : 36, height: phone ? 44 : 36, borderRadius: 8, alignItems: "center", justifyContent: "center",
        backgroundColor: state.pressed ? "rgba(255,255,255,0.18)" : (state as { hovered?: boolean }).hovered ? "rgba(255,255,255,0.1)" : zooms ? "rgba(0,0,0,0.65)" : "transparent" })}>
      <Icon name="X" size={phone ? 22 : 18} color="#ffffff" />
    </Pressable>
    {draw && <View style={{ position: "absolute", left: 0, right: 0, bottom: 24, alignItems: "center" }}>
      <DarkButton icon="MessageSquarePlus" label="Comment" onPress={() => setDrawing(true)} big />
    </View>}
  </View></FullWindow>;
}

// ---------- drawing a box (the PR pane's description images, docs/prs.md#reviews-on-the-description) ----------

/** A comment's box already on this image, numbered as its Pending card. */
export type DrawnBox = { id: string; n: number; box: FracBox };
/** What the composer is for: a new box (null: the whole image), or the comment `id` being edited. */
export type DrawTarget = { box: FracBox | null; id: string | null };
/**
 * The viewer's drawing mode: the boxes already drawn, and the composer the caller draws for a target (`docked` on a
 * phone, at the bottom; beside the box on desktop). `done` closes the composer.
 */
export type DrawMode = { boxes: readonly DrawnBox[]; composer: (t: DrawTarget & { docked: boolean; done: () => void }) => ReactNode; color: string };

/** Who opens a description image in drawing mode: the PR pane gives each source its boxes and its opener. */
export const ImageCommentsContext = createContext<((src: string) => { boxes: readonly DrawnBox[]; color: string; open: (image: ViewedImage, from: unknown) => void;
  /** The comment the developer landed on is on this image: a ring in `color` (its area is among `boxes`). */ focus?: { color: string } | null } | null) | null>(null);

const COMPOSER = { width: 340, height: 220 };
type KeyEv = { key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean; preventDefault(): void; stopImmediatePropagation(): void };
type Doc = { addEventListener(t: string, f: (e: KeyEv) => void, c?: boolean): void; removeEventListener(t: string, f: (e: KeyEv) => void, c?: boolean): void; activeElement: { tagName?: string; isContentEditable?: boolean } | null };
const win = () => Platform.OS === "web" ? (globalThis as { window?: Doc; document?: Doc }) : null;

function DarkButton({ icon, label, onPress, big = false }: { icon?: string; label: string; onPress: () => void; big?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
    style={state => ({ flexDirection: "row", alignItems: "center", gap: 8, minHeight: big ? 44 : 36, paddingHorizontal: 14, borderRadius: 8, borderWidth: 1, borderColor: "rgba(255,255,255,0.35)",
      backgroundColor: state.pressed ? "rgba(255,255,255,0.22)" : (state as { hovered?: boolean }).hovered ? "rgba(255,255,255,0.16)" : "rgba(20,20,20,0.85)" })}>
    {icon ? <Icon name={icon} size={16} color="#ffffff" /> : null}
    <Text style={{ color: "#ffffff", fontSize: big ? 15 : 14, fontWeight: "600" }}>{label}</Text>
  </Pressable>;
}

function Frame({ box, n, size, color, dashed = false }: { box: FracBox; n?: number; size: { width: number; height: number }; color: string; dashed?: boolean }) {
  return <View pointerEvents="none" style={{ position: "absolute", left: box.x * size.width, top: box.y * size.height, width: box.w * size.width, height: box.h * size.height,
    borderWidth: 3, borderColor: color, borderStyle: dashed ? "dashed" : "solid", borderRadius: 3, backgroundColor: withAlpha(color, 0.1) }}>
    {n !== undefined && <View style={{ position: "absolute", left: -11, top: -11, minWidth: 22, height: 22, borderRadius: 11, backgroundColor: color, alignItems: "center", justifyContent: "center", paddingHorizontal: 5 }}>
      <Text style={{ color: inkOn(color), fontSize: 12, fontWeight: "700" }}>{String(n)}</Text>
    </View>}
  </View>;
}

/**
 * The picture with a crosshair: drag draws a box, and letting go opens the composer beside it; a click on a numbered
 * box opens its comment. B drops a box in the middle, arrows move it, ⇧ arrows resize it, Enter comments on it. Esc
 * closes the composer, then the viewer. Clicking the picture never closes the viewer here (outside it, X and Esc do).
 */
function DrawLayer({ image, draw, size, phone, inset, onClose, onStop, closeRef }: { image: ViewedImage; draw: DrawMode; size: { width: number; height: number }; phone: boolean; /** What the status bar covers at the top. */ inset: number; onClose: () => void; onStop: (() => void) | null; closeRef: React.RefObject<View | null> }) {
  const tr = useText();
  const win2 = useWindowDimensions();
  // The docked composer sits above a phone's keyboard (the viewer is its own Modal, outside every KeyboardRoom).
  const kb = useKeyboard(phone);
  const [draft, setDraft] = useState<FracBox | null>(null);
  const [target, setTarget] = useState<DrawTarget | null>(null);
  const grant = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const last = useRef<{ x: number; y: number } | null>(null);
  const eatUp = useRef(false);
  const live = useRef({ draft, target }); live.current = { draft, target };
  const done = () => { setTarget(null); setDraft(null); };
  const open = (t: DrawTarget) => { setTarget(t); setDraft(t.id ? null : t.box); };
  useEffect(() => {
    const w = win(); const target0 = w?.window; if (!target0) return;
    const key = (e: KeyEv) => {
      const a = w!.document?.activeElement; const typing = !!a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || !!a.isContentEditable);
      const { draft: d, target: t } = live.current;
      // The Modal closes on Escape's keyup, so the keyup of an Esc that closed the composer is eaten too.
      if (e.key === "Escape" && (t || d)) { e.preventDefault(); e.stopImmediatePropagation(); eatUp.current = true; done(); return; }
      if (typing || t) return;
      if (boxKey(e, false)) { e.preventDefault(); setDraft(KEY_BOX); return; }
      if (d && (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowRight") && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); setDraft(nudgeBox(d, e.key, e.shiftKey)); return; }
      if (d && e.key === "Enter" && !e.metaKey && !e.ctrlKey) { e.preventDefault(); e.stopImmediatePropagation(); setTarget({ box: d, id: null }); }
    };
    const up = (e: KeyEv) => { if (e.key === "Escape" && eatUp.current) { eatUp.current = false; e.preventDefault(); e.stopImmediatePropagation(); } };
    target0.addEventListener("keydown", key, true); target0.addEventListener("keyup", up, true);
    return () => { target0.removeEventListener("keydown", key, true); target0.removeEventListener("keyup", up, true); };
  }, []);
  const at = (e: GestureResponderEvent) => {
    const g = grant.current!; return { x: g.x + (e.nativeEvent.pageX - g.px), y: g.y + (e.nativeEvent.pageY - g.py) };
  };
  const letGo = (p: { x: number; y: number } | null) => {
    const g = grant.current; grant.current = null; last.current = null; if (!g) return;
    if (!p) { setDraft(null); return; }
    if (Math.abs(p.x - g.x) < 6 && Math.abs(p.y - g.y) < 6) {
      // A click: on a numbered box it opens that comment; elsewhere it clears a box not yet commented.
      const hit = boxAt(draw.boxes.map(b => b.box), { x: p.x / size.width, y: p.y / size.height });
      if (hit >= 0) open({ box: draw.boxes[hit]!.box, id: draw.boxes[hit]!.id }); else setDraft(null);
      return;
    }
    const b = boxFromDrag(g, p, size);
    if (b.w > 0.01 && b.h > 0.01) open({ box: b, id: null }); else setDraft(null);
  };
  const picture = { left: (win2.width - size.width) / 2, top: inset + (phone ? 64 : (win2.height - inset - size.height) / 2), ...size };
  const spot = target?.box && !phone ? composerSpot(target.box, picture, win2, COMPOSER) : null;
  const editing = target?.id ? draw.boxes.find(b => b.id === target.id) : undefined;
  const composer = target && draw.composer({ ...target, docked: phone, done });
  const hint = phone ? ["Drag to draw a box", "Cancel to zoom"] : ["Drag to draw a box", "B draws one with the keyboard · Esc closes"];
  return <View role="dialog" aria-modal aria-label={`${image.label}: draw a box to comment`} accessibilityViewIsModal style={{ ...FILL }}>
    <Pressable accessible={false} focusable={false} importantForAccessibility="no" onPress={onClose} style={{ ...FILL, backgroundColor: "rgba(0,0,0,0.9)" }} />
    <View pointerEvents="none" style={{ position: "absolute", top: inset + (phone ? 22 : 16), left: 56, right: 56, alignItems: "center" }}>
      <Text style={{ color: "#ffffff", fontSize: phone ? 15 : 14, textAlign: "center" }}><Text style={{ color: "#ffffff", fontWeight: "700" }}>{hint[0]}</Text>{` · ${hint[1]}`}</Text>
    </View>
    <View style={{ position: "absolute", left: picture.left, top: picture.top, width: size.width, height: size.height }}>
      <Image source={{ uri: image.url }} accessibilityLabel={image.label} accessibilityIgnoresInvertColors resizeMode="contain" style={{ width: size.width, height: size.height, borderRadius: phone ? 0 : 6 }} />
      <View accessibilityLabel="Draw a box on the image" {...({ style: { ...FILL, cursor: "crosshair", userSelect: "none" } } as object)}
        onStartShouldSetResponder={() => !live.current.target} onMoveShouldSetResponder={() => !live.current.target}
        onResponderGrant={e => { grant.current = { x: e.nativeEvent.locationX, y: e.nativeEvent.locationY, px: e.nativeEvent.pageX, py: e.nativeEvent.pageY }; setDraft(null); }}
        onResponderMove={e => { if (grant.current) { last.current = at(e); setDraft(boxFromDrag(grant.current, last.current, size)); } }}
        onResponderRelease={e => letGo(at(e))}
        // react-native-web ends a responder on a selection change; a drag that was cut short still opens its box.
        onResponderTerminate={() => letGo(last.current)}
        onResponderTerminationRequest={() => false}>
        {draw.boxes.map(b => <Frame key={b.id} box={b.box} n={b.n} size={size} color={draw.color} dashed={!!editing && editing.id !== b.id} />)}
        {draft && <Frame box={draft} size={size} color={draw.color} />}
      </View>
    </View>
    <Text accessibilityLiveRegion="polite" {...({ "aria-live": "polite" } as object)} style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", opacity: 0 }}>{draft && !target ? `Box at ${boxWhere(draft)}` : ""}</Text>
    {!target && <View style={{ position: "absolute", left: 0, right: 0, bottom: phone ? 24 : 32, flexDirection: "row", justifyContent: "center", gap: 10 }}>
      {draft && !phone ? <DarkButton icon="MessageSquare" label="Comment on this box" onPress={() => setTarget({ box: draft, id: null })} /> : null}
      <DarkButton icon="MessageSquare" label={phone ? "Whole image" : "Comment on the whole image"} onPress={() => open({ box: null, id: null })} big={phone} />
      {onStop ? <DarkButton label="Cancel" onPress={() => { done(); onStop(); }} big /> : null}
    </View>}
    {composer && (phone
      ? <View style={{ position: "absolute", left: 0, right: 0, bottom: kb.up && kb.top !== null ? Math.max(0, win2.height - kb.top) : 0 }}>{composer}</View>
      : <View style={spot ? { position: "absolute", left: spot.left, top: spot.top, width: COMPOSER.width } : { position: "absolute", left: 0, right: 0, bottom: 32, alignItems: "center" }}>
        <View style={{ width: COMPOSER.width }}>{composer}</View>
      </View>)}
    <Pressable {...hoverTitle(tr("cards.iconLabel.closeImage"), closeRef)} accessibilityRole="button" accessibilityLabel={tr("cards.iconLabel.closeImage")} onPress={onClose} hitSlop={8}
      style={state => ({ position: "absolute", top: inset + (phone ? 8 : 12), right: phone ? 8 : 12, width: phone ? 44 : 36, height: phone ? 44 : 36, borderRadius: 8, alignItems: "center", justifyContent: "center",
        backgroundColor: state.pressed ? "rgba(255,255,255,0.18)" : (state as { hovered?: boolean }).hovered ? "rgba(255,255,255,0.1)" : "transparent" })}>
      <Icon name="X" size={phone ? 22 : 18} color="#ffffff" />
    </Pressable>
  </View>;
}

/** Keeps the opener so focus goes back to the screenshot the viewer was opened from. */
export function refocus(from: unknown) {
  (from as { focus?: () => void } | null)?.focus?.();
}
