import { FEATURES, featureById, featureOfGate, featureOn, featureParts, featureStates, type FeatureId, type FeatureState } from "../shared/features.mjs";

/**
 * The worker's side of the feature registry (shared/features.mjs, invariant 242 one-switch-per-big-feature): every
 * gate on the worker asks `gate("<feature>:<what>")`, and `follow.set-feature` (Settings, the usage page, the agent
 * action `set_feature`) writes through `set`, into the field the switch always had. A store that can't be read means
 * on (invariant 7). Nothing is cached: each store already answers from memory (the host's settings, agents.json's
 * cache), so a switch flipped anywhere (Settings, set_display, another device) holds on the very next gate.
 */
export type Install = "fresh" | "existing" | null;
export type FeatureDeps = {
  display(): Promise<Record<string, unknown>>;
  agents(): Promise<Record<string, unknown>>;
  install(): Promise<Install>;
  writeDisplay(field: string, value: boolean): Promise<void>;
  writeAgents(field: string, value: boolean): Promise<void>;
};

export class FeatureSwitches {
  private readonly listeners = new Set<(id: FeatureId, on: boolean) => void>();
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private readonly d: FeatureDeps) {}

  private async values(store: "display" | "agents"): Promise<Record<string, unknown> | null> {
    try { return await (store === "agents" ? this.d.agents() : this.d.display()); } catch { return null; }
  }
  private async install(): Promise<Install> { try { return await this.d.install(); } catch { return null; } }

  async on(id: FeatureId): Promise<boolean> {
    const f = featureById(id);
    if (!f) return true;
    return featureOn(id, await this.values(f.store), f.default === "install" ? await this.install() : null);
  }

  /** A registered gate's answer: its feature's switch. An unknown gate is a programming error (the registry test lists them). */
  async gate(gate: string): Promise<boolean> {
    const f = featureOfGate(gate);
    if (!f || !f.gates.some(g => g.id === gate)) throw new Error(`Unknown feature gate ${gate}.`);
    return this.on(f.id);
  }

  /**
   * The worker's gate (index.server.ts `gate`): `gate`, and when it throws, the feature's own default, never "on". A
   * store that can't be read already answers through `on` (invariant 7); this covers a throw past it, so an
   * off-by-default feature (the Slack line, issue triage) stays off and loads nothing (invariant 1110), and an
   * unregistered gate is off, including an unknown id under a registered feature's prefix.
   */
  async gateOrDefault(gate: string): Promise<boolean> {
    const f = featureOfGate(gate);
    if (!f || !f.gates.some(g => g.id === gate)) return false;
    try { return await this.gate(gate); } catch { return featureOn(f.id, null); }
  }

  async states(): Promise<FeatureState[]> {
    const [display, agents, install] = await Promise.all([this.values("display"), this.values("agents"), this.install()]);
    return featureStates({ display, agents, install });
  }

  /** One change at a time, from its check to its listeners, so two that overlap never leave a listener on an old state. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> { const run = this.tail.then(work); this.tail = run.catch(() => undefined); return run; }

  /** Each of these features' state as it reads now, to every listener. */
  private tell(ids: readonly FeatureId[], states: FeatureState[]): void {
    for (const id of ids) { const on = states.find(s => s.id === id)!.on; for (const l of this.listeners) { try { l(id, on); } catch { /* a listener never fails the write */ } } }
  }

  /** Turns one feature on or off, in its own store; settings and records are never touched. */
  set(id: FeatureId, on: boolean): Promise<FeatureState[]> { return this.inTurn(() => this.write(id, on)); }

  /** A store's switches written past `set` (another host's settings, by sync): its features' listeners hear what is on now. */
  reread(store: "display" | "agents"): Promise<void> {
    return this.inTurn(async () => this.tell(FEATURES.filter(f => f.store === store).map(f => f.id), await this.states()));
  }

  private async write(id: FeatureId, on: boolean): Promise<FeatureState[]> {
    const f = featureById(id);
    if (!f) throw new Error(`No feature ${id}. Features: ${FEATURES.map(x => x.id).join(", ")}.`);
    // On inside a switch that is off would read as done and change nothing.
    if (on && f.part && !await this.on(f.part)) throw new Error(`${f.label} is part of ${featureById(f.part)!.label}, which is off. Turn on ${f.part} first.`);
    if (f.store === "agents") await this.d.writeAgents(f.field, on); else await this.d.writeDisplay(f.field, on);
    const states = await this.states();
    this.tell([id, ...featureParts(id).map(p => p.id)], states);
    return states;
  }

  /** Called after each switch this worker writes, or `reread` finds, with its state now (a Display write from elsewhere arrives on the Display feed). */
  onSet(listener: (id: FeatureId, on: boolean) => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
}
