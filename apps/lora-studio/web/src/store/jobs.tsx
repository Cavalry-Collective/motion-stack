import { createContext, use, useCallback } from "react";
import type { ReactNode } from "react";

import { useResource } from "@/lib/use-resource";
import { listJobsInFlight } from "@/services/jobs";
import type { JobInFlight } from "@/services/jobs";

/**
 * Every job that is running or has failed, across every LoRA (`GET /jobs`). The header's
 * jobs light and Home's Activity column read the same list, so it is polled once here
 * rather than once per reader (specs/010-redesign research R8).
 */
export const JOBS_POLL_INTERVAL_MS = 15_000;

export type JobsInFlight = {
  status: "loading" | "error" | "ready";
  jobs: JobInFlight[];
  reload: () => void;
};

const IDLE: JobsInFlight = { status: "loading", jobs: [], reload: () => {} };

const JobsContext = createContext<JobsInFlight>(IDLE);

export function useJobsInFlight(): JobsInFlight {
  return use(JobsContext);
}

/** `enabled` is false until the session is known to be signed in, so nothing polls a 401. */
export function JobsProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  return enabled ? <PolledJobs>{children}</PolledJobs> : <JobsContext value={IDLE}>{children}</JobsContext>;
}

function PolledJobs({ children }: { children: ReactNode }) {
  const load = useCallback((signal: AbortSignal) => listJobsInFlight({ signal }), []);
  // Ambient: a failed poll keeps the last list and keeps polling through a blip.
  const { status, data, reload } = useResource(load, { pollMs: JOBS_POLL_INTERVAL_MS, pollOnError: true });
  return <JobsContext value={{ status, jobs: data ?? [], reload }}>{children}</JobsContext>;
}
