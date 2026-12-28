// Vendored from paseo-plugin-kit v0.5.1-beta.4.1 (secret-core/leaks.ts). Do not edit; change the kit and run `paseo-kit vendor secret-core <dir>`.
// Secret core: the backstop. Finds a secret's value in text an agent produced (a transcript turn)
// by its keyed fingerprints, without reading any value file, so it works after the file is gone.
import { matchesAny } from "./fingerprint.ts";
import type { SecretRef, SecretStore } from "./store.ts";

/** The secrets whose value appears in `text`. `refs` narrows the check; the default is every secret in the store. */
export async function findLeaks(text: string, store: SecretStore, refs?: SecretRef[]): Promise<SecretRef[]> {
  if (!text) return [];
  const candidates = (refs ?? (await store.list())).filter((ref) => ref.fingerprints?.length);
  if (!candidates.length) return [];
  const key = await store.leakKey();
  return candidates.filter((ref) => matchesAny(text, ref.fingerprints ?? [], key));
}
