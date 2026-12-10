import { getSettings } from "@/services/settings";
import type { PlannerProvider } from "@/services/settings";

import { useResource } from "./use-resource";

export type Connections = { runpod: boolean; planner: boolean; plannerProvider: PlannerProvider };

/** The service a disabled action is waiting on, named as Settings → Connections names it. */
export type ConnectionService = "runpod" | PlannerProvider;

// Nothing is held back while settings load or fail to load: the backend refuses a job
// with no key anyway, and a blip in reading settings must not lock the studio.
const ASSUMED_READY: Connections = { runpod: true, planner: true, plannerProvider: "grok" };

// One loader for every caller: useResource reloads whenever its loader changes.
const loadSettings = () => getSettings();

/** Whether RunPod and the planner have keys, read from the shared settings cache. */
export function useConnections(): Connections {
  const { data } = useResource(loadSettings);
  return data?.connections ?? ASSUMED_READY;
}

/** The services that are not set up, RunPod first. */
export function missingServices(connections: Connections): ConnectionService[] {
  return [
    ...(connections.runpod ? [] : ["runpod" as const]),
    ...(connections.planner ? [] : [connections.plannerProvider]),
  ];
}
