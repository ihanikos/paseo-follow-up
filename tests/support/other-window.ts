/** Another window of the browser wrote or cleared an entry of the storage: the browser tells this one. Imported before anything of the client, which listens as it loads. */
let hear: (e: { key: string }) => void = () => undefined;
(globalThis as { addEventListener?: unknown }).addEventListener = (name: string, f: typeof hear) => { if (name === "storage") hear = f; };
export const storageChanged = (key: string) => hear({ key });
