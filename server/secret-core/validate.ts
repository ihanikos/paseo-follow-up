// Vendored from paseo-plugin-kit v0.5.1-beta.4.1 (secret-core/validate.ts). Do not edit; change the kit and run `paseo-kit vendor secret-core <dir>`.
// Secret core: names and values. No imports.

export type ValueKind = "text" | "pem" | "json";

export const MAX_VALUE_BYTES = 64 * 1024;
export const NAME_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;

/** Turns what someone typed ("stripe api key") into an env-style name (STRIPE_API_KEY). */
export function suggestName(typed: string): string {
  return typed
    .trim()
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^[^A-Za-z]+/, "")
    .replace(/_+$/, "")
    .toUpperCase()
    .slice(0, 64);
}

export function validateName(name: string): { name: string } | { error: string } {
  if (!name) return { error: "Give the secret a name, like STRIPE_API_KEY." };
  if (!NAME_PATTERN.test(name)) return { error: "Use capital letters, digits and underscores, starting with a letter (STRIPE_API_KEY)." };
  return { name };
}

/** The kind a value looks like, so the box can say "PEM, 27 lines". */
export function detectKind(value: string): ValueKind {
  const trimmed = value.trim();
  if (/^-----BEGIN [A-Z0-9 ]+-----/.test(trimmed)) return "pem";
  if (/^[{[]/.test(trimmed)) {
    try {
      JSON.parse(trimmed);
      return "json";
    } catch {
      // not JSON after all
    }
  }
  return "text";
}

export function validateValue(value: string, kind: ValueKind = detectKind(value)): { kind: ValueKind } | { error: string } {
  if (!value.trim()) return { error: "Paste the secret's value." };
  if (new TextEncoder().encode(value).length > MAX_VALUE_BYTES) return { error: "Secrets are limited to 64 KiB." };
  if (value.includes("\0")) return { error: "The value has a NUL byte. Paste text, not a binary file." };
  if (kind === "pem") {
    const begin = value.match(/-----BEGIN ([A-Z0-9 ]+)-----/);
    if (!begin || !value.includes(`-----END ${begin[1]}-----`)) return { error: "This key or certificate is cut off: it needs its BEGIN and END lines." };
  }
  if (kind === "json") {
    try {
      JSON.parse(value);
    } catch {
      return { error: "This isn't valid JSON." };
    }
  }
  return { kind };
}
