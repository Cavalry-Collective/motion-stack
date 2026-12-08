import type { MessageKey } from "@/i18n";
import type { WorkerPool, WorkerStatus } from "@/services/runpod";
import { WORKERS_MAX_LIMIT } from "@/services/runpod";
import type { EndpointName } from "@/services/settings";

/** Settings → Workers' pure rules (specs/010-redesign FR-028). */

/** One pool as the screen holds it: its workers, or why they could not be read. */
export type PoolView = { kind: EndpointName; pool: WorkerPool | null; error: unknown };

/** The maximum one step up or down, held inside what the backend accepts. */
export function steppedMax(current: number, delta: -1 | 1): number {
  return Math.min(WORKERS_MAX_LIMIT, Math.max(0, current + delta));
}

/** Red is for the primary action and links (FR-030), so a busy worker reads green. */
export const WORKER_STATUS_DOT: Record<WorkerStatus, "ok" | "warn" | "bad" | "neutral"> = {
  running: "ok",
  idle: "neutral",
  initializing: "neutral",
  throttled: "warn",
  unhealthy: "bad",
};

export const WORKER_STATUS_KEY: Record<WorkerStatus, MessageKey> = {
  running: "workers.status_running",
  idle: "workers.status_idle",
  initializing: "workers.status_initializing",
  throttled: "workers.status_throttled",
  unhealthy: "workers.status_unhealthy",
};

/** "26 min", "2 h 5 min"; under a minute reads as "<1 min". */
export function formatUptime(seconds: number | null): string | null {
  if (seconds === null) return null;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return "<1 min";
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest ? `${Math.floor(minutes / 60)} h ${rest} min` : `${Math.floor(minutes / 60)} h`;
}
