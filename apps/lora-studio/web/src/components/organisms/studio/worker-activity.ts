/**
 * Where a GPU job is on its way to results, read from its status and the phase the worker
 * last reported (apps/lora-studio/workers/CONTRACTS.md "Progress"). A serverless job spends real time before
 * any work: waiting for RunPod to hand it a GPU, starting the worker, downloading weights,
 * loading the model. Naming each step tells the creator the job is moving.
 */
export type WorkerActivity =
  | { kind: "waiting"; waitedMs: number }
  | { kind: "starting" }
  | { kind: "downloading" }
  | { kind: "loading" }
  | { kind: "working" }
  | { kind: "saving" };

type ActivityInput = {
  status: string;
  createdAt: string;
  progress: { phase?: string | null; pct?: number | null } | null;
};

/** Null once the job has finished, in any way. */
export function workerActivity(
  job: ActivityInput,
  now: number,
): WorkerActivity | null {
  if (job.status === "queued")
    return {
      kind: "waiting",
      waitedMs: Math.max(0, now - Date.parse(job.createdAt)),
    };
  if (job.status !== "running") return null;
  const phase = job.progress?.phase ?? "";
  if ((phase === "" && !job.progress?.pct) || phase === "start") return { kind: "starting" };
  if (phase.startsWith("download")) return { kind: "downloading" };
  if (phase.startsWith("load")) return { kind: "loading" };
  if (phase.startsWith("upload")) return { kind: "saving" };
  // The trainer opens its phase at step 0 and then loads the model before its first step.
  if (phase === "train" && !job.progress?.pct) return { kind: "loading" };
  return { kind: "working" };
}
