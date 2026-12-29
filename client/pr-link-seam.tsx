import { createContext, useContext, type ReactNode } from "react";
import type { StyleProp, TextStyle } from "react-native";
import type { Theme } from "./kit";

/**
 * The seam between low modules (kit's PrLinkButton, RichText's links, KeyboardRoom) and every PR link's preview and
 * press (invariants 461, 462, client/pr-link.tsx). The preview draws the PR detail, which itself imports kit and
 * RichText, so they reach it only through here (invariant 357): client/pr-link.tsx binds itself on import, which
 * index.client.tsx does before anything renders. Unbound, a link stays the plain browser link it was.
 */
export type PrLinkProps = {
  /** Spread on the link's own press: opens the page or the browser (`browser` is what it did before). */
  onPress: (e?: unknown) => void;
  /** Touch: the preview as a sheet. */
  onLongPress?: () => void;
  /** Draw beside the link (it portals; it takes no room): the popover or the sheet while open. */
  preview: ReactNode;
};
type UsePrLink = (url: string | null | undefined, node: { current: unknown }, browser: () => void) => PrLinkProps | null;
type LinkText = (props: { url: string; label?: string; look?: StyleProp<TextStyle>; open: (url: string) => void; children: ReactNode }) => ReactNode;

const seam: { use: UsePrLink; Text: LinkText | null } = { use: () => null, Text: null };
/** client/pr-link.tsx, once at import: bound before the first render, so a component's hooks never change between renders. */
export function bindPrLinkSeam(use: UsePrLink, Text: LinkText) { seam.use = use; seam.Text = Text; }
export const usePrLinkSeam: UsePrLink = (url, node, browser) => seam.use(url, node, browser);
export const prLinkText = () => seam.Text;

/** The surface's theme: a link inside RichText has none of its own, so each surface's root (KeyboardRoom) says it here. */
const ThemeContext = createContext<Theme | null>(null);
let lastTheme: Theme | null = null;
export function PrLinkTheme({ theme, children }: { theme: Theme | undefined; children: ReactNode }) {
  if (theme) lastTheme = theme;
  return theme ? <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider> : <>{children}</>;
}
export const usePreviewTheme = () => useContext(ThemeContext) ?? lastTheme;
