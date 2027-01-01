import { createElement, type ComponentProps } from "react";
import { Modal as Host } from "@getpaseo/plugin/client/ui";

/** An Esc that is for the open PR over Paseo's top dialog, or for what is over that PR: true keeps the dialog (client/pr-panel.tsx). */
export const overDialog: { esc?: () => boolean } = {};
/**
 * Paseo's dialog, for every dialog of Follow-up's but a phone's own sheet (`AutoSheet`; `tests/pr-beside-web.test.ts` keeps each on it). The app's key handler
 * has Esc before any plugin and closes its top dialog on it, so a PR opened over the dialog is asked first.
 */
export const Modal = Object.assign(({ onOpenChange, ...rest }: ComponentProps<typeof Host>) =>
  createElement(Host, { ...rest, onOpenChange: (next: boolean) => { if (next || !overDialog.esc?.()) onOpenChange?.(next); } } as ComponentProps<typeof Host>), { Content: Host.Content });
