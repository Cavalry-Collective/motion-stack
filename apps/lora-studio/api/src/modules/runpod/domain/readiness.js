export const READINESS_PROBES = {
  qwen_edit: { input: { readiness_probe: true }, deadlineMs: 15_000 },
  lora_train: { input: { readiness_probe: true }, deadlineMs: 15_000 },
  preview: { input: { readiness_probe: true }, deadlineMs: 15_000 },
};

export function classifyReadiness({ health, status, output }) {
  if (!status) return { state: "unavailable", reason: "RunPod did not return a probe status." };
  if (status === "COMPLETED" && output?.error?.code === "invalid_input") {
    return { state: "ready", reason: "A worker picked up and rejected the harmless probe." };
  }
  if (status === "COMPLETED") {
    return {
      state: "unavailable",
      reason: "The endpoint completed an intentionally invalid probe without the expected error.",
    };
  }
  if (["FAILED", "CANCELLED", "TIMED_OUT"].includes(status)) {
    return {
      state: "unavailable",
      reason: "The readiness probe ended without the worker's expected validation response.",
    };
  }
  if (["IN_QUEUE", "IN_PROGRESS"].includes(status)) {
    const queued = Number(health?.jobs?.inQueue ?? 0);
    return { state: queued > 0 ? "waiting_for_capacity" : "recovery_needed", reason: queued > 0 ? "The endpoint is waiting for GPU capacity." : "The endpoint accepted but did not reject its harmless probe." };
  }
  return { state: "unavailable", reason: "RunPod returned an unrecognised probe status." };
}
