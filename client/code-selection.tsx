import type { Theme } from "./kit";
import { atOf, type LineWriting } from "./line-press";
import { CommentHere, useSelected, type Dom, type DomRange } from "./pr-review";
import { selectedLines } from "../shared/line-notes";
import type { PatchLine } from "../shared/pr-inbox";

type El = Dom & { lastElementChild: Dom };

/**
 * Code selected with the mouse in a file's diff offers a comment on its lines (invariant 1465.6): a small button at the end of the
 * selection, and C. Nothing opens by itself, and copying stays as it is. It keeps its own state, so selecting never draws the files again.
 */
export function CodeSelection({ root, on, lines, theme, clear }: { root: { current: unknown }; on: LineWriting; /** A file's patch as drawn. */ lines: (path: string) => readonly PatchLine[] | undefined; theme: Theme; /** Lets go of lines chosen with the arrows. */ clear: () => void }) {
  const [at] = useSelected(root, true, (r: DomRange, el) => {
    const over = Array.from(el.querySelectorAll!("[data-ln]") as ArrayLike<El>).filter(x => r.intersectsNode(x)), { endContainer: node, endOffset } = r, end = over.find(x => x.contains(node));
    /** What is selected of a line's code, to where the selection ends. */
    const part = (x: El) => { const p = r.cloneRange(); p.selectNodeContents(x.lastElementChild); if (x === end) p.setEnd(node, endOffset); return p; };
    // Selected to the very start of a line: that one isn't meant.
    const none = !!end && !`${part(end)}`; if (none) over.pop();
    const got = selectedLines(over.map(x => atOf(x as never)!), !!end && !none, lines);
    return got && { p: got.lines, end: Array.from(part(over[got.last]!).getClientRects()).pop()! };
  });
  return at && <CommentHere theme={theme} x={at.x} y={at.y} onPress={() => { clear(); if (at.p) on.open(at.p, "new"); else on.far(); }} />;
}
