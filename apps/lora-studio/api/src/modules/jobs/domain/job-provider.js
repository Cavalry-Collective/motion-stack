/**
 * Who is running a job — what the topbar's menu puts on each row.
 *
 * Derived rather than stored: the GPU types only ever go to RunPod, a publish job names
 * its destination in its own payload, and the two model-backed types follow whichever
 * provider Advanced configuration currently points at. That last one is read now, not at
 * submit time, so a caption job that outlived a provider switch is labelled with the
 * provider its remaining work will use.
 */
const RUNPOD_JOB_TYPES = ["dataset_item", "dataset_batch", "train", "preview", "reference_edit"];
const MODEL_JOB_TYPES = ["caption", "plan"];

/**
 * @param {{ type: string, payload?: { destination?: string } | null }} job
 * @param {{ plannerProvider: string }} context
 * @returns {string | null} null when nothing can be said — the row then shows no pill.
 */
export function providerForJob(job, { plannerProvider }) {
  if (RUNPOD_JOB_TYPES.includes(job.type)) return "runpod";
  if (MODEL_JOB_TYPES.includes(job.type)) return plannerProvider;
  if (job.type === "publish") return job.payload?.destination ?? null;
  return null;
}
