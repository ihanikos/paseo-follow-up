import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Modal as RNModal, Platform, View } from "react-native";
import { Modal } from "@getpaseo/plugin/client/ui";
import { LabelHost } from "./label-tip";

/**
 * Every Follow-up layer that sits on top of the page (our dialogs, the setup popup, What's new, the image and notes
 * viewers, floating menus) is this one component (`our-layers-never-fight-the-host`, invariant 431). On the web a React
 * Native Modal portals to the end of the body and is the only way to draw above a card's stacking context
 * (client/full-window.tsx), but react-native-web also gives it a focus trap: whenever focus lands outside the topmost
 * Modal it pulls focus straight back in. Paseo's own overlays (the plugin approval sheet, the command center, host
 * dialogs and menus) keep focus inside themselves too, a microtask after each move. Two traps that each pull focus back
 * never settle: 0.21.1 desktop spun its renderer at full CPU the moment a host overlay and the setup popup were both up.
 *
 * So a Follow-up layer never takes focus back from something outside it: while one is open, a focus move to an element
 * outside every Follow-up layer stops at the window (`yieldsFocus`), before react-native-web's document listener sees
 * it. Tab still wraps inside our layer (the trap's own brackets are inside it), and nested Follow-up layers still stack.
 * The host keeps whatever it takes, but for a pull request open over its dialog (`hold`, client/pr-panel.tsx). Opening is the other half: a popup that opens by itself waits while a host overlay
 * is up (`useHostOverlayClear`).
 */
export function Layer({ visible = true, animationType = "fade", onRequestClose, statusBarTranslucent, children }: {
  visible?: boolean; animationType?: "none" | "fade" | "slide"; onRequestClose?: () => void; statusBarTranslucent?: boolean; children: ReactNode;
}) {
  const mark = useRef<View>(null);
  useEffect(() => {
    if (!visible || Platform.OS !== "web") return;
    const node = mark.current as unknown as LayerNode | null;
    return node && typeof node.contains === "function" ? holdLayer(node) : undefined;
  }, [visible]);
  return <RNModal transparent visible={visible} animationType={animationType} statusBarTranslucent={statusBarTranslucent} onRequestClose={onRequestClose}>
    <View ref={mark} {...LAYER_PROPS} style={{ flex: 1 }}>{children}<LabelHost /></View>
  </RNModal>;
}

/** Marks a Follow-up surface drawn in the host's own Modal (a phone sheet), so it never counts as a host overlay. */
export const LAYER_MARK = { followUpLayer: "1" } as const;
/** The mark as View props (React Native's types lack react-native-web's `dataSet`). */
export const LAYER_PROPS = { dataSet: LAYER_MARK } as object;
const LAYER_SELECTOR = "[data-follow-up-layer]";

/** The DOM a layer needs: an element with a parent chain (the web's HTMLElement). */
export type LayerNode = { nodeType?: number; nodeName?: string; parentNode: LayerNode | null; contains(other: unknown): boolean; getAttribute?(name: string): string | null };
type FocusWindow = { addEventListener(type: string, f: (e: FocusLike) => void, capture: boolean): void; removeEventListener(type: string, f: (e: FocusLike) => void, capture: boolean): void };
export type FocusLike = { target: unknown; stopImmediatePropagation(): void };

const held = new Set<LayerNode>();
let installedOn: FocusWindow | null = null;

/** The node a portal hangs on the body: the outermost ancestor below the document's body (all of the Modal). */
export function layerRoot(node: LayerNode): LayerNode {
  let top = node;
  while (top.parentNode && top.parentNode.parentNode && top.parentNode.nodeName !== "BODY") top = top.parentNode;
  return top;
}

/** Whether a Follow-up layer whose trap is live should let this focus move go: its target is an element outside every one. */
export function yieldsFocus(target: unknown, layers: Iterable<LayerNode>): boolean {
  if (!target || typeof target !== "object" || (target as { nodeType?: number }).nodeType !== 1) return false;
  let any = false;
  for (const node of layers) {
    any = true;
    if (layerRoot(node).contains(target)) return false;
  }
  return any;
}

function onFocus(e: FocusLike) {
  if (yieldsFocus(e.target, held)) e.stopImmediatePropagation();
}

/** Registers an open layer (its mark node); the window listener lives only while one is open. Returns the release. */
export function holdLayer(node: LayerNode, win: FocusWindow | undefined = (globalThis as { window?: FocusWindow }).window) {
  if (!win) return () => undefined;
  held.add(node);
  if (!installedOn) { installedOn = win; win.addEventListener("focus", onFocus, true); }
  return () => {
    held.delete(node);
    if (held.size === 0 && installedOn) { installedOn.removeEventListener("focus", onFocus, true); installedOn = null; }
  };
}

type OverlayDoc = { querySelectorAll(selector: string): ArrayLike<{ contains(other: unknown): boolean; closest?(s: string): unknown; querySelector?(s: string): unknown; getClientRects?(): { length: number } }> };

/**
 * Whether a host overlay is showing: a visible modal element (`aria-modal`, the approval sheet, a host dialog, the
 * command center) that isn't a Follow-up layer and holds none. Our own popups don't count, so the setup popup and the
 * notes it opens never wait on each other. On a phone Paseo draws the approval sheet as a bottom sheet that nothing marks
 * `aria-modal`, so the sheet's own test id, the one name it has in both layouts, counts too.
 */
export const HOST_OVERLAY_SELECTOR = '[aria-modal="true"], [data-testid="plugin-execution-approval"]';
export function hostOverlayUp(doc: OverlayDoc | undefined = (globalThis as { document?: OverlayDoc }).document): boolean {
  if (!doc) return false;
  const modals = doc.querySelectorAll(HOST_OVERLAY_SELECTOR);
  for (let i = 0; i < modals.length; i++) {
    const el = modals[i];
    if (el.closest?.(LAYER_SELECTOR) || el.querySelector?.(LAYER_SELECTOR)) continue;
    if (el.getClientRects && el.getClientRects().length === 0) continue;
    return true;
  }
  return false;
}

/** How often a waiting popup looks again: only while it wants to show, so an idle app reads nothing. */
export const OVERLAY_POLL_MS = 400;

/**
 * For a popup that opens by itself (setup, What's new): true once no host overlay is up, re-read while it wants to show,
 * so it waits behind Paseo's plugin approval sheet and steps aside while a host overlay opens over it.
 */
export function useHostOverlayClear(want: boolean, read: () => boolean = hostOverlayUp): boolean {
  const web = Platform.OS === "web";
  const [up, setUp] = useState(() => want && web && read());
  useEffect(() => {
    if (!want || !web) { setUp(false); return; }
    const look = () => setUp(read());
    look();
    const timer = setInterval(look, OVERLAY_POLL_MS);
    return () => clearInterval(timer);
  }, [want, web, read]);
  return !up;
}

/** How long a surface whose sheet the host refused leaves the popup to the others before it tries again. */
export const REFUSED_RETRY_MS = 2000;

/**
 * a-close-is-a-press: a phone sheet that opens by itself (setup, What's new). On the web Paseo draws no sheet from a
 * panel that is off screen (a closed phone sidebar stays mounted as one) and answers `open` with a close at once. That
 * is the host's refusal, not the developer's: a close counts only while the sheet is open and after it was drawn. A
 * refusal goes to `onRefused`, so another surface can draw it.
 */
export function AutoSheet({ title, open, onClose, onRefused, onDrawn, children }: { title: string; open: boolean; onClose: () => void; onRefused?: () => void; onDrawn?: () => void; children?: ReactNode }) {
  const drawn = useRef(false);
  useEffect(() => { if (!open) drawn.current = false; }, [open]);
  return <Modal title={title} open={open} onOpenChange={next => {
    if (next || !open) return;
    if (drawn.current) onClose(); else onRefused?.();
  }}>
    <Modal.Content scrollable={false} contentContainerStyle={{ padding: 0, gap: 0 }} style={{ flex: 1 }}>
      <Drawn mark={drawn} onDrawn={onDrawn} />
      <View {...LAYER_PROPS} />
      {children}
    </Modal.Content>
  </Modal>;
}
function Drawn({ mark, onDrawn }: { mark: { current: boolean }; onDrawn?: () => void }) {
  useEffect(() => { mark.current = true; }, [mark]);
  // Before the paint, so the empty sheet of a SheetProbe is never seen.
  useLayoutEffect(() => { onDrawn?.(); }, []);
  return null;
}

/** A retry's sheet: empty, so asking the host again reads nothing. Drawn, the gate mounts the real one in its place. */
export function SheetProbe({ open, onRefused, onDrawn }: { open: boolean; onRefused: () => void; onDrawn: () => void }) {
  return <AutoSheet title="" open={open} onClose={onDrawn} onRefused={onRefused} onDrawn={onDrawn} />;
}

/**
 * For the gate around an AutoSheet. While `refused`, this surface leaves the popup to the others; then it asks the host
 * again with a SheetProbe (`probing`), and goes back to the real sheet once that was drawn.
 */
export function useRefused(release: () => void): { refused: boolean; probing: boolean; onRefused: () => void; onDrawn: () => void } {
  const [state, setState] = useState<"no" | "refused" | "probing">("no");
  useEffect(() => {
    if (state !== "refused") return;
    const timer = setTimeout(() => setState("probing"), REFUSED_RETRY_MS);
    return () => clearTimeout(timer);
  }, [state]);
  return { refused: state === "refused", probing: state === "probing", onRefused: () => { setState("refused"); release(); }, onDrawn: () => setState("no") };
}
