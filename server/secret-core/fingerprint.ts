// Vendored from paseo-plugin-kit v0.5.1-beta.4.1 (secret-core/fingerprint.ts). Do not edit; change the kit and run `paseo-kit vendor secret-core <dir>`.
// Secret core: keyed fingerprints for the leak scan. A plain hash of a short secret can be brute
// forced from the index; an HMAC under the store's own random key (0600, beside the index) can't
// without that key. Imports only `node:crypto`.
import { createHmac } from "node:crypto";

/** Values shorter than this are too likely to show up by chance ("true", "admin"). */
export const MIN_LEAK_LENGTH = 8;

export interface Fingerprint {
  /** Length in UTF-16 units of the piece that was fingerprinted. */
  length: number;
  mac: string;
  /** A keyed rolling hash (26 bits) that lets the scan skip almost every window before it pays for an HMAC. */
  roll: number;
}

/** A prime under 2^26, so `hash * base` stays exact in a double. */
const MOD = 67_108_859;
const baseFrom = (key: Buffer) => (key.readUInt32BE(0) % (MOD - 3)) + 2;

function rollOf(text: string, base: number): number {
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (hash * base + text.charCodeAt(i)) % MOD;
  return hash;
}

/** The pieces of a value worth looking for: the whole trimmed value, each long line of a multi-line one, and their JSON-escaped forms. */
export function leakNeedles(value: string): string[] {
  const whole = value.trim();
  const lines = whole.includes("\n")
    ? whole
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length >= 16 && !/^-----(BEGIN|END) /.test(line))
    : [];
  const pieces = [whole, ...lines].filter((piece) => piece.length >= MIN_LEAK_LENGTH);
  const escaped = pieces.map((piece) => JSON.stringify(piece).slice(1, -1)).filter((piece) => !pieces.includes(piece));
  return [...pieces, ...escaped];
}

export const mac = (text: string, key: Buffer): string => createHmac("sha256", key).update(text, "utf8").digest("base64url");

export function fingerprints(value: string, key: Buffer): Fingerprint[] {
  const base = baseFrom(key);
  return leakNeedles(value).map((needle) => ({ length: needle.length, mac: mac(needle, key), roll: rollOf(needle, base) }));
}

/**
 * Whether any fingerprint matches a piece of `text`, without the value: a rolling hash finds the
 * candidate windows of each fingerprinted length in one pass, and only those pay for an HMAC.
 */
export function matchesAny(text: string, marks: Fingerprint[], key: Buffer): boolean {
  if (!marks.length || !text) return false;
  const base = baseFrom(key);
  const byLength = new Map<number, Fingerprint[]>();
  for (const mark of marks) byLength.set(mark.length, [...(byLength.get(mark.length) ?? []), mark]);
  for (const [length, group] of byLength) {
    if (length > text.length || length < 1) continue;
    const rolls = new Set(group.map((mark) => mark.roll));
    const macs = new Set(group.map((mark) => mark.mac));
    let top = 1; // base^(length-1)
    for (let i = 1; i < length; i++) top = (top * base) % MOD;
    let hash = rollOf(text.slice(0, length), base);
    for (let i = 0; ; i++) {
      if (rolls.has(hash) && macs.has(mac(text.slice(i, i + length), key))) return true;
      if (i + length >= text.length) break;
      hash = (hash - ((text.charCodeAt(i) * top) % MOD) + MOD) % MOD;
      hash = (hash * base + text.charCodeAt(i + length)) % MOD;
    }
  }
  return false;
}
