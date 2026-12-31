/**
 * a-kept-buffer-owns-its-memory: bytes that are kept. Node cuts every small buffer (Buffer.from, allocUnsafe, a small
 * concat) out of a shared block of up to 64 KB, and a kept one keeps its whole block: 400 kept keys of 40 bytes held
 * 25 MB (2026-12-31). These have memory of their own, exactly as long as their text. For bytes used once and
 * dropped, Buffer.from is right.
 */
export function ownBytes(...texts: string[]): Buffer {
  let size = 0; for (const t of texts) size += Buffer.byteLength(t);
  const out = Buffer.allocUnsafeSlow(size);
  let at = 0; for (const t of texts) at += out.write(t, at);
  return out;
}
/** The same for bytes that are there already: a copy that holds nothing but itself. */
export function ownCopy(bytes: Uint8Array): Buffer { const out = Buffer.allocUnsafeSlow(bytes.length); out.set(bytes); return out; }
