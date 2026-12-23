export interface Scene { file: string; names: string[]; review: boolean; traits: string[] | Record<string, string[]>; states?(): unknown[]; env?(at: { bin: string }): Promise<Record<string, string>>; init(kit: Record<string, unknown>): void; run(ctx: Record<string, unknown>): Promise<unknown> }
export const DIR: string;
export function loadScenes(dir?: string): Promise<Scene[]>;
export function traitsFor(scene: Scene, name: string): string[];
export const NARROWS_SEED: string[];
export const RIDES_ON_SEED: string[];
export function seedConflict(only: string[], traitsOf: (name: string) => string[]): string | null;
