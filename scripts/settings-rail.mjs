/**
 * one-rail-for-every-row: where each row of a drawn settings page begins and ends, read from the page itself (run in the
 * browser through page.evaluate, so it stands alone). A row is what draws a line on top across its card; the card's first
 * row draws none in Paseo's own cards, so those are read as rows by their place. What a row holds itself counts, not what
 * a row inside it holds. `inset`: from its card's edge to its first text, picture or control; `end`: from its last one to
 * the card's other edge. `under`: it is another row's option, by the mark the row itself carries (client/settings-rows.tsx).
 */
export function rowsOnPage() {
  const seen = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const line = el => { const s = getComputedStyle(el); return parseFloat(s.borderTopWidth) >= 1 && parseFloat(s.borderLeftWidth) === 0; };
  // A list in a box of its own under a row (repositories to pick from) lines up inside that box.
  const boxed = (el, card) => { for (let up = el.parentElement; up && up !== card; up = up.parentElement) if (parseFloat(getComputedStyle(up).borderLeftWidth) >= 1) return true; return false; };
  const tile = el => { const s = getComputedStyle(el), w = el.getBoundingClientRect().width; return w < innerWidth * 0.45 && (parseFloat(s.borderLeftWidth) >= 1 || !/^(transparent|rgba\(.*, 0\))$/.test(s.backgroundColor)); };
  const cards = [...document.querySelectorAll('[data-testid="follow-up-rows"]')].filter(seen);
  return cards.map(card => {
    const box = card.getBoundingClientRect(), rows = [...card.querySelectorAll("*")].filter(el => seen(el) && line(el) && !boxed(el, card) && el.getBoundingClientRect().width > box.width * 0.7);
    return { left: Math.round(box.left), rows: rows.map(row => {
      let left = Infinity, right = -Infinity, words = "";
      const take = r => { if (r.width > 0 && r.height > 0) { left = Math.min(left, r.left); right = Math.max(right, r.right); } };
      const walk = node => {
        for (const child of node.childNodes) {
          if (child.nodeType === 3) { if (!child.textContent.trim()) continue; const range = document.createRange(); range.selectNodeContents(child); const edge = node.getBoundingClientRect().right; for (const r of range.getClientRects()) take({ left: r.left, right: Math.min(r.right, Math.max(edge, r.left)), width: r.width, height: r.height }); /* a wrapped line's last space hangs past its box */ words ||= child.textContent.trim(); continue; }
          if (child.nodeType !== 1 || rows.includes(child)) continue;
          // A wrapper without a box of its own (display: contents, around Paseo's labels) still holds what is seen.
          if (getComputedStyle(child).display === "contents") { walk(child); continue; }
          if (!seen(child)) continue;
          // A mark's tile, a chip, a button: its edge is what the eye lines up, not the drawing or the words in it.
          if (tile(child)) take(child.getBoundingClientRect());
          if (/^(svg|img|input|textarea)$/i.test(child.tagName) || /^(switch|button|checkbox)$/.test(child.getAttribute("role") ?? "") && child.getBoundingClientRect().width < box.width * 0.6) { take(child.getBoundingClientRect()); if (!/^(button)$/.test(child.getAttribute("role") ?? "")) continue; }
          walk(child);
        }
      };
      walk(row);
      return left === Infinity ? null : { words: words.slice(0, 60), inset: Math.round(left - box.left), end: Math.round(box.right - right), under: !!row.closest("[data-under]") };
    }).filter(Boolean) };
  });
}

/** The rows that don't stand on the page's rails: a row's content begins `own` from the card's edge, another row's option `under`, and ends at least `own` before the other edge. */
export const offRail = (cards, { own, under }) => cards.flatMap(c => c.rows.map(r => ({ ...r, card: c.left }))).filter(r => Math.abs(r.inset - (r.under ? under : own)) > 1 || r.end < own - 1);
