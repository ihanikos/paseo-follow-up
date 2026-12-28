import * as plugin from "@getpaseo/plugin";
import * as sdk from "@getpaseo/plugin/client";

/**
 * A device settings document (`scope: "device"`, Paseo 0.16): it stays on this device and outlives the app. Paseo's
 * phone app has no page storage, so there it is the only place a plugin can keep something. Only a mounted surface can
 * read and save one. On 0.15 `defineSettings` throws for it, or isn't there.
 */
export type DeviceDocument<V> = { status: string; values?: V; revision?: string; save?(values: V, revision: string): Promise<boolean>; reload?(): Promise<void> };
type Define = (definition: { id: string; scope: "device"; version: number; schema: unknown }) => unknown;

/** Its definition, or null where the host keeps no such documents. */
export function defineDocument(id: string, schema: unknown, define: unknown = (plugin as { defineSettings?: unknown }).defineSettings): unknown | null {
  if (typeof define !== "function") return null;
  try { return (define as Define)({ id, scope: "device", version: 1, schema }); } catch { return null; }
}
const useSettings = (sdk as { useSettings?: (definition: unknown) => unknown }).useSettings;
/** Whether this app keeps the document. The hook is there then. */
export const keepsDocument = (definition: unknown) => !!definition && typeof useSettings === "function";
export const useDocument = <V>(definition: unknown) => useSettings!(definition) as DeviceDocument<V>;
