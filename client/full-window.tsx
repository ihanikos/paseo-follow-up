import type { ReactNode } from "react";
import { Layer } from "./layer";
import { useReducedMotion } from "./motion";

/**
 * A layer meant to cover the whole window (the image viewers, New's dialog) always draws at the top of the page, never
 * where its opener sits (a-full-window-layer-covers-the-window). On the web a React Native Modal portals its content to
 * the end of the document's body; on phones and the native app it is the platform's own modal. Drawn in place, a
 * `position: fixed` layer belongs to its opener: in the workspace view each card sits in a column slot that is its own
 * stacking context (client/float-over.ts), so the next column's cards drew over a card's viewer, and an ancestor that
 * makes a containing block (a transform, filter, contain or will-change; react-native-web's ScrollView sets
 * translateZ(0)) moves and clips it. Nested layers are Modals too: react-native-web keeps a stack, so the topmost takes
 * the focus trap and Esc, and a viewer over the notes dialog closes before the notes.
 *
 * On a phone the Modal starts at the very top of the screen, under the status bar: what a layer puts at the top starts
 * below `useTopInset()` (client/kit.tsx, invariant 1405).
 *
 * The layer's root fills the Modal with FILL (`position: absolute`, all four insets 0), never `position: fixed`;
 * tests/full-window.test.ts fails on a fixed full-window layer anywhere in the client.
 */
export function FullWindow({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const reduced = useReducedMotion();
  return <Layer animationType={reduced ? "none" : "fade"} statusBarTranslucent onRequestClose={onClose}>{children}</Layer>;
}

/** A full-window layer's root inside FullWindow: the whole Modal, so the whole window. */
export const FILL = { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } as const;
