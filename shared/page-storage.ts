/** The page's own storage. None on the phone app, and none where the browser shuts it off (even looking at it can throw there). */
const named = (name: "localStorage" | "sessionStorage") => (): Storage | null => { try { return (globalThis as { localStorage?: Storage; sessionStorage?: Storage })[name] ?? null; } catch { return null; } };
export const pageStorage = named("localStorage");
/** Kept only while the tab is open. */
export const tabStorage = named("sessionStorage");
/** Whether what is written there is there again when the app is opened again. */
export const hasPageStorage = () => typeof pageStorage()?.getItem === "function";
