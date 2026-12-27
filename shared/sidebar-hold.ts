/**
 * Paseo's own sidebar, closed while the Pull requests page is open (the `prs_sidebar` view choice, on until it is
 * turned off; docs/prs.md#paseos-sidebar). The plugin API can't reach the sidebar, so this presses Paseo's own button (test id
 * `menu-button`), which says in `aria-expanded` whether the sidebar is open.
 *
 * The rule: Follow-up opens again only what it closed itself. Whatever the person does with the sidebar while the page is
 * open is theirs, and ends Follow-up's part for that visit. Paseo remembers a closed sidebar across restarts, so the
 * note that Follow-up closed it does too (localStorage): a reload, or a quit with the page open, never leaves it closed
 * for good. No button, no `aria-expanded` or a phone's width: nothing happens.
 */

/** What this needs from the page, so the rule is tested without a browser. */
export type SidebarPage = {
  /** Paseo's button as it is now, or null where there is none (or it doesn't say). */
  button(): { open: boolean; press(): void } | null;
  /** The layout where the sidebar stands beside the page; narrower, Paseo's sidebar is a drawer over it. */
  wide(): boolean;
  /** Calls back when the button may have changed; returns the stop. */
  watch(changed: () => void): () => void;
  /** After the next screen had its turn to draw. */
  soon(run: () => void): void;
  kept: { get(): boolean; set(on: boolean): void };
};

/**
 * Whether the page closes the sidebar: yes until the developer chose `shown`. Null while the choice isn't read yet, so
 * nothing moves before it is known; never where there is no such sidebar (`can`).
 */
export const hidesSidebar = (o: { can: boolean; known: boolean; choice: string | null }): boolean | null => !o.can ? false : o.known ? o.choice !== "shown" : null;

export class SidebarHold {
  private pages = 0;
  /** Follow-up closed the sidebar and still owes it back. `seen`: it was seen closed, so an open one is the person's doing. */
  private mine = false;
  private seen = false;
  private unwatch: (() => void) | null = null;
  constructor(private readonly page: SidebarPage) {}

  /** The page is on screen with the choice on: closes an open sidebar. Returns the leave. */
  enter(): () => void {
    if (this.pages++ === 0) { this.stop(); this.close(); }
    let left = false;
    return () => {
      if (left) return;
      left = true;
      if (--this.pages === 0) this.stop();
      // Another host's copy of the page, or the same page drawn anew, may take over in this very step.
      this.page.soon(() => this.restore());
    };
  }

  /** Opens the sidebar again if Follow-up closed it; with no button to press yet, once there is one. Also a start's first step. */
  restore(): void {
    if (this.pages > 0 || !(this.mine || this.page.kept.get())) return;
    const button = this.page.wide() ? this.page.button() : null;
    if (button) {
      this.stop(); this.own(false);
      if (!button.open) button.press();
    } else this.unwatch ??= this.page.watch(() => this.restore());
  }

  private close(): void {
    const button = this.page.wide() ? this.page.button() : null;
    if (!button) return;
    if (button.open) { this.seen = false; this.own(true); button.press(); }
    // Closed already: by Follow-up before a reload, or by the person, whose choice it stays.
    else if (this.mine || this.page.kept.get()) { this.seen = true; this.own(true); }
    else return;
    this.unwatch = this.page.watch(() => this.look());
    this.look();
  }
  /** While the page is open: the person opened the sidebar, so it is theirs from here on. */
  private look(): void {
    const button = this.page.wide() ? this.page.button() : null;
    if (!button) return;
    if (!button.open) this.seen = true;
    else if (this.seen) { this.stop(); this.own(false); }
  }
  private own(on: boolean): void { this.mine = on; this.page.kept.set(on); }
  private stop(): void { this.unwatch?.(); this.unwatch = null; }
}
