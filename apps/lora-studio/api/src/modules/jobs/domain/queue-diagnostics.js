const WINDOW_MS = 10 * 60_000;

/** Persist only provider state/health counts and time; never request bodies or secrets. */
export function appendQueueDiagnostic(payload, observation) {
  const diagnostics = [...(payload?.diagnostics ?? []), observation].slice(-6);
  return { ...(payload ?? {}), diagnostics };
}

export function queueEvidence({ status, createdAt, diagnostics = [], now = Date.now() }) {
  const ageMs = ["queued", "running"].includes(status) ? Math.max(0, now - new Date(createdAt).getTime()) : null;
  const recent = diagnostics.filter((entry) => now - new Date(entry.observedAt).getTime() <= WINDOW_MS);
  const nonDispatch = recent.filter((entry) => entry.runpodState === "IN_QUEUE" && entry.liveWorkers === 0).length;
  return {
    ageMs,
    state: status === "queued" && nonDispatch >= 3 && (ageMs ?? 0) >= WINDOW_MS
      ? "recovery_needed"
      : status === "queued" && (ageMs ?? 0) >= 5 * 60_000
        ? "delayed"
        : status,
    observations: recent.length,
  };
}
