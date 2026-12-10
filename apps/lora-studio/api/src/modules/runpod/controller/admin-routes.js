import { z } from "zod";

import { WORKERS_MAX_LIMIT } from "../domain/runpod-admin-port.js";
import { ENDPOINT_KINDS } from "../domain/runpod-port.js";

// The three job kinds an endpoint can actually be — an unknown kind is a 400 at the
// edge (apps/lora-studio/api/CLAUDE.md "Status codes") rather than a 502 from
// endpoint-ids.js's "unknown kind" guard.
const kindSchema = z.enum(Object.keys(ENDPOINT_KINDS));

const poolSchema = z.object({ workers_max: z.number().int().min(0).max(WORKERS_MAX_LIMIT) }).strict();

/**
 * The operator-triggered escape hatch for a wedged RunPod endpoint (Advanced
 * configuration's "Reset workers" — ../service/cycle-endpoint-workers.js). Not
 * test-mode gated, unlike ./routes.js — this runs against the real endpoint (or the
 * test-mode stub admin port) whenever it is called.
 */
export function runpodAdminRoutes({
  cycleEndpointWorkers,
  checkReadiness,
  listEndpointHealth,
  listWorkers,
  managePool,
  runpodAdminPort,
}) {
  return async function routes(app) {
    // Read-only and unparameterised, so it answers for every endpoint at once — the
    // question it serves ("is anything picking jobs up?") is never about one kind.
    app.get("/runpod/endpoints/health", async () => ({ data: await listEndpointHealth() }));

    // A plain read with no rule to apply, so it goes straight to the port.
    app.get("/runpod/balance", async () => ({ data: await runpodAdminPort.getBalance() }));

    app.post("/runpod/:kind/reset-workers", async (request) =>
      cycleEndpointWorkers(kindSchema.parse(request.params.kind)),
    );
    app.post("/runpod/:kind/readiness", async (request) =>
      checkReadiness(kindSchema.parse(request.params.kind)),
    );

    // Settings → Workers. Terminate all is reset-workers above.
    app.get("/runpod/:kind/workers", async (request) => ({
      data: await listWorkers(kindSchema.parse(request.params.kind)),
    }));
    app.post("/runpod/:kind/purge-queue", async (request) => ({
      data: await managePool.purgeQueue(kindSchema.parse(request.params.kind)),
    }));
    app.patch("/runpod/:kind", async (request) => {
      const kind = kindSchema.parse(request.params.kind);
      const { workers_max: workersMax } = poolSchema.parse(request.body ?? {});
      return { data: await managePool.setWorkersMax(kind, workersMax) };
    });
    app.post("/runpod/:kind/workers/:workerId/terminate", async (request, reply) => {
      await managePool.terminateWorker(kindSchema.parse(request.params.kind), request.params.workerId);
      return reply.code(204).send();
    });
  };
}
