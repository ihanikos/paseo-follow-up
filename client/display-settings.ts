import { useEffect } from "react";
import { useSettings } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { displayPreferences } from "../shared/display";

/**
 * Display for a page of its switches. A save Paseo refused is said in a toast: the page is several screens long on a
 * phone, so a line at its top is out of sight of the switch that went back. Paseo clears `saveError` when a save starts,
 * so the same reason twice is said twice.
 */
export function useDisplaySettings() {
  const settings = useSettings(displayPreferences); const toast = useToast();
  const failed = settings.saveError;
  useEffect(() => { if (failed) toast.error(failed); }, [failed]);
  return settings;
}
