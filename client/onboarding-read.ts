import { useJoinedRpc } from "./joined-reads";
import { useQuery } from "@tanstack/react-query";
import { onboardingRpc } from "../shared/contracts";
import { onboardingKey, useInstalledVersion } from "./install-scope";

/** The server's view of setup. Read once per installed version (no polling, invariant 198) and refreshed after each action.
 *  Its own module so setup, Home and the job rows (which read the install kind) share the one read. */
export function useOnboarding() {
  const read = useJoinedRpc(onboardingRpc, "painted");
  useInstalledVersion();
  return useQuery({ queryKey: onboardingKey, queryFn: () => read({}), staleTime: Infinity, retry: 1 });
}
