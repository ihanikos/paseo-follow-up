/**
 * ask-to-run-shows-the-command (invariant 1001): Open in terminal needs to know the host, which only Follow-up's own
 * screens named. A page opened straight on a chat (a reload, a link) had none, so the card's button was missing until
 * a Follow-up screen had been open. The chat card and the composer's item name it too.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { act, colors, create, createElement } from "./support/render";

const { notedHost } = await import("../client/last-known");
const { contributeBrief } = await import("../client/brief");
const { visibleAgents } = await import("../client/visible-agents");
type Component = (props: never) => null;
const draw = async (Component: Component, props: object) => { let r!: { unmount(): void }; await act(async () => { r = create(createElement(Component as never, props as never)); }); await act(async () => r.unmount()); };

test("a chat opened on its own names the host: from the composer's item, and from the ask's card", async () => {
  let Item!: Component, Card!: Component;
  visibleAgents({ addComposerPillItem: (i: { Component: Component }) => { Item = i.Component; return () => {}; } } as never, "Follow-up");
  contributeBrief({ addTimelineRenderer: (r: { Component: Component }) => { Card = r.Component; return () => {}; } } as never, {} as never);
  assert.equal(notedHost(), null, "nothing of Follow-up's has been on screen");
  await draw(Item, { agentId: "a1", workspaceId: "w1", host: { id: "srv_harbor", label: "Harbor" } });
  assert.equal(notedHost(), "srv_harbor");
  // Inside the Chat section the card draws nothing, and still names it.
  const { InChatSection } = await import("../client/host-chat");
  await draw((() => createElement(InChatSection.Provider, { value: true }, createElement(Card as never, { item: {}, theme: { colors }, layout: { compact: false }, host: { id: "srv_kiln", label: "Kiln" } } as never))) as never, {});
  assert.equal(notedHost(), "srv_kiln");
  // An older Paseo hands no host: what is known stays.
  await draw(Item, { agentId: "a1", workspaceId: "w1" });
  assert.equal(notedHost(), "srv_kiln");
});
