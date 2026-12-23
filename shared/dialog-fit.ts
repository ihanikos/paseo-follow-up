/**
 * How tall a desktop dialog's scrolling body may be (`a-focused-field-and-its-send-stay-in-view`, invariant 43). Paseo's
 * desktop dialog card is at most `HOST_CARD_MAX` of its overlay, which pads the window by `HOST_OVERLAY_PAD` in all
 * (its `desktopCard` style, Paseo 0.18), and clips what doesn't fit. Under its title bar (`HOST_HEADER`, with the card's
 * borders) go the body and the dialog's footer, which stays pinned under the body. So the body gets what is left, and
 * a short window (a landscape phone at 844×390 is the desktop tier, a 1280×600 laptop) scrolls the body and never clips
 * the footer's actions. Never below `DIALOG_BODY_MIN`, so the body keeps a few lines even in a very short window.
 * Measured against the renders: the card is 290 px tall at 390 and 469 px at 600.
 */
export const HOST_CARD_MAX = 0.85;
export const HOST_OVERLAY_PAD = 48;
export const HOST_HEADER = 68;
export const DIALOG_BODY_MIN = 96;

export function dialogBodyMax(windowHeight: number, footerHeight: number): number {
  const card = Math.floor(HOST_CARD_MAX * (windowHeight - HOST_OVERLAY_PAD));
  return Math.max(DIALOG_BODY_MIN, card - HOST_HEADER - Math.ceil(footerHeight));
}

/**
 * The workspace PR sheet's width on a large screen (docs/prs.md › One PR detail): Paseo's plugin dialog card stops at
 * 520 px (`desktopCard`, Paseo 0.20), so its facts never stood beside the reading, which needs a 680 px box. From
 * `SHEET_WIDE_FROM` the sheet draws its own dialog, 70 % of the window up to `SHEET_MAX`; below it (and on a landscape
 * phone, the desktop tier at 844) null: the host's dialog, with the facts above the reading.
 */
export const SHEET_WIDE_FROM = 1200;
export const SHEET_MAX = 1040;
export function prSheetWidth(windowWidth: number): number | null {
  if (windowWidth < SHEET_WIDE_FROM) return null;
  return Math.min(SHEET_MAX, Math.round(windowWidth * 0.7), windowWidth - 96);
}
/**
 * The wide sheet's facts column (px): a third of the sheet, 320 to 360, so a linked item's state ("In progress") and the
 * Auto-merge switch sit whole beside a readable title. The detail pane keeps its own 280 px column.
 */
export function prSheetFacts(sheetWidth: number): number {
  return Math.max(320, Math.min(360, Math.round(sheetWidth * 0.34)));
}
