// Invariants 461 (`a-pr-link-previews-its-pr`) and 462 (`a-pr-link-opens-its-page`): what a PR link names and where a
// press on it goes. Invented repositories and numbers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fallbackShown, FALLBACK_MS, keyCopyLinks, linkParams, linkPressGoes, prLinkOf, previewBox, previewPlace, previewTouches, PREVIEW_W } from "../shared/pr-link";
import { prSites } from "../shared/forge";

test("a link names a PR on GitHub, Graphite and GitLab, and nothing else", () => {
  assert.deepEqual(prLinkOf("https://github.com/acme/garden/pull/418"), { key: "acme/garden#418", repo: "acme/garden", number: 418, url: "https://github.com/acme/garden/pull/418" });
  assert.equal(prLinkOf("https://app.graphite.com/github/pr/acme/garden/418")?.key, "acme/garden#418");
  assert.equal(prLinkOf("https://github.com/acme/garden/issues/418"), null);
  assert.equal(prLinkOf("https://example.com/pull/1"), null);
  assert.equal(prLinkOf(null), null);
});

test("a plain press opens the page while the feature is on; modifiers, the middle button and off open the browser", () => {
  assert.equal(linkPressGoes({ button: 0 }, true), "page");
  assert.equal(linkPressGoes(null, true), "page", "a phone's tap");
  for (const p of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { button: 1 }]) assert.equal(linkPressGoes(p, true), "browser");
  assert.equal(linkPressGoes({ button: 0 }, false), "browser");
});

test("the fallback shows after the wait or at once on a failed read, never once loaded", () => {
  assert.equal(fallbackShown({ loaded: false, failed: false, waited: FALLBACK_MS - 1 }), false);
  assert.equal(fallbackShown({ loaded: false, failed: false, waited: FALLBACK_MS }), true);
  assert.equal(fallbackShown({ loaded: false, failed: true, waited: 0 }), true);
  assert.equal(fallbackShown({ loaded: true, failed: true, waited: 99_999 }), false);
});

test("a PR known only by its link opens on its forge: a Graphite link doesn't make its repository a Graphite one", () => {
  const own = "https://github.com/acme/garden/pull/4", linked = prLinkOf("https://app.graphite.com/github/pr/acme/garden/4")!;
  assert.deepEqual(keyCopyLinks(linked.key), { url: own, github: null });
  assert.deepEqual(Object.keys(linkParams(linked, 7)), ["item", "from", "n"]);
  assert.deepEqual(prSites({ ...linked, url: own }), [{ site: "GitHub", url: own }]);
  assert.deepEqual(prSites({ ...linked, url: own, graphite: true }).map(s => s.site), ["Graphite", "GitHub"], "its read says so");
  assert.equal(prSites({ repo: "gitlab.example.com/tools/app", number: 4, url: "https://gitlab.example.com/tools/app/-/merge_requests/4", graphite: true })[0]!.site, "GitLab");
});

test("the preview opens against the link: under it, left edges aligned, no gap to cross (2026-12-17)", () => {
  const view = { width: 1440, height: 900 };
  // A chip in a chat card at 1440: right under it, its left edge on the link's, even with room beside the card.
  const chip = { left: 400, top: 300, bottom: 318, right: 470 };
  const p = previewPlace(chip, view);
  assert.equal(p.above, false); assert.equal(p.top, 318, "touching the link's bottom"); assert.equal(p.left, 400); assert.equal(p.width, PREVIEW_W);
  assert.equal(p.maxHeight, 900 - 318 - 8, "capped to the room below");
  // Near the window's right edge: moved left to stay inside, still under the link.
  const edge = previewPlace({ left: 1300, top: 100, bottom: 118, right: 1380 }, view);
  assert.equal(edge.left, 1440 - PREVIEW_W - 8); assert.equal(edge.top, 118);
  // Near the bottom edge: above it, its bottom on the link's top.
  const flip = previewPlace({ left: 300, top: 820, bottom: 838, right: 360 }, view);
  assert.equal(flip.above, true); assert.equal(flip.bottom, 900 - 820); assert.equal(flip.left, 300); assert.equal(flip.maxHeight, 640, "capped to its tallest");
  // A phone-sized window: the full width less its margins (the phone draws its sheet anyway).
  const phone = previewPlace({ left: 10, top: 400, bottom: 418, right: 60 }, { width: 390, height: 844 });
  assert.equal(phone.width, 374); assert.equal(phone.left, 8);
});

test("invariant: the preview's box touches or overlaps its link's box, inside the window, at every size", () => {
  for (const [w, h] of [[390, 844], [1280, 800], [1440, 900], [1920, 1080], [2560, 1440]]) for (const x of [0, 8, 300, w / 2, w - 120, w - 30]) for (const y of [8, 120, h / 2, h - 200, h - 30]) for (const lw of [24, 80, 300]) {
    const link = { left: x, top: y, bottom: y + 18, right: Math.min(w, x + lw) };
    const view = { width: w, height: h };
    const p = previewPlace(link, view);
    const box = previewBox(p, view);
    assert.ok(previewTouches(link, box), `${w}x${h} link at ${x},${y}: ${JSON.stringify(box)}`);
    assert.ok(box.left >= 8 - 0.01 && box.right <= w - 8 + 0.01 && box.top >= 0 && box.bottom <= h, `inside the window at ${w}x${h}`);
  }
  // A link in the window's last pixels (inside the 8 px margin): the margin gives way, the preview still touches it and
  // stays inside the window. Right edge, then left edge.
  const edgeView = { width: PREVIEW_W * 2, height: PREVIEW_W };
  for (const link of [{ left: edgeView.width - 4, right: edgeView.width, top: 300, bottom: 318 }, { left: 0, right: 4, top: 300, bottom: 318 }]) {
    const view = edgeView;
    const box = previewBox(previewPlace(link, view), view);
    assert.ok(previewTouches(link, box), `edge link at ${link.left}: ${JSON.stringify(box)}`);
    assert.ok(box.left >= 0 && box.right <= view.width, `inside the window: ${JSON.stringify(box)}`);
  }
  // The rule itself: within 3 px counts, a gap wider than that does not.
  const link = { left: 100, top: 100, right: 160, bottom: 118 };
  assert.equal(previewTouches(link, { left: 100, top: 121, right: 740, bottom: 500 }), true);
  assert.equal(previewTouches(link, { left: 100, top: 124, right: 740, bottom: 500 }), false, "the old 6 px gap");
  assert.equal(previewTouches(link, { left: 766, top: 100, right: 1406, bottom: 500 }), false, "beside the column");
});
