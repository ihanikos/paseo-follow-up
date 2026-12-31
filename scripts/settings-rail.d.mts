export interface RailRow { words: string; inset: number; end: number; under: boolean }
export interface RailCard { left: number; rows: RailRow[] }
export function rowsOnPage(): RailCard[];
export function offRail(cards: RailCard[], rail: { own: number; under: number }): (RailRow & { card: number })[];
