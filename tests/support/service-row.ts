import { createElement, type ComponentType } from "react";

/** A service's row as Settings → Connections draws it: under Connected once it works, under Add until then. */
export const serviceRow = <P extends { place: "connected" | "add" }>(Row: ComponentType<P>) => (p: Omit<P, "place">) => createElement("RowPlaces" as never, null,
  createElement(Row, { ...p, place: "connected" } as unknown as P), createElement(Row, { ...p, place: "add" } as unknown as P));
