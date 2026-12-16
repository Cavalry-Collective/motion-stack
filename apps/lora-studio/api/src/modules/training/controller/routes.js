import {
  createCheckpointSchema,
  createTargetSchema,
  listRunsQuerySchema,
  retrainProposalQuerySchema,
  startTrainingSchema,
  updateCheckpointSchema,
  shipRunSchema,
  updateTargetSchema,
} from "../dtos/training.dtos.js";

/**
 * One Fastify plugin for the training module (stacks/vercel-csr/backend.md "Controller
 * ring"). A handler validates with the module's Zod DTO, invokes one use case, and maps
 * the result out.
 */
export function trainingRoutes({ manageTargets, manageCheckpoints, startTraining, retrainProposal, manageRuns }) {
  return async function routes(app) {
    // The Train stage's checkpoint picker and its per-family "Advanced" defaults come
    // from the same catalogue the train call resolves against, so the two can never drift.
    app.get("/checkpoints", async () => manageCheckpoints.trainingCatalogue());

    // Settings → Checkpoints.
    app.get("/settings/checkpoints", async () => manageCheckpoints.listCheckpoints());

    app.post("/settings/checkpoints", async (request, reply) => {
      const checkpoint = await manageCheckpoints.createCheckpoint(createCheckpointSchema.parse(request.body));
      return reply.code(201).send(checkpoint);
    });

    app.put("/settings/checkpoints/:id", async (request) =>
      manageCheckpoints.updateCheckpoint(request.params.id, updateCheckpointSchema.parse(request.body)),
    );

    app.delete("/settings/checkpoints/:id", async (request, reply) => {
      await manageCheckpoints.deleteCheckpoint(request.params.id);
      return reply.code(204).send();
    });

    app.get("/workflows/:id/targets", async (request) => manageTargets.listTargets(request.params.id));

    app.post("/workflows/:id/targets", async (request, reply) => {
      const target = await manageTargets.createTarget(
        request.params.id,
        createTargetSchema.parse(request.body),
      );
      return reply.code(201).send(target);
    });

    app.patch("/targets/:id", async (request) =>
      manageTargets.updateTarget(request.params.id, updateTargetSchema.parse(request.body)),
    );

    app.put("/targets/:id/shipped-run", async (request) =>
      manageTargets.shipRun(request.params.id, shipRunSchema.parse(request.body)),
    );

    app.delete("/targets/:id", async (request, reply) => {
      await manageTargets.deleteTarget(request.params.id);
      return reply.code(204).send();
    });

    app.post("/workflows/:id/train", async (request, reply) => {
      const result = await startTraining(request.params.id, startTrainingSchema.parse(request.body ?? {}));
      return reply.code(201).send(result);
    });

    app.get("/workflows/:id/retrain-proposal", async (request) =>
      retrainProposal(request.params.id, retrainProposalQuerySchema.parse(request.query)),
    );

    app.get("/workflows/:id/runs", async (request) =>
      manageRuns.listRuns(request.params.id, listRunsQuerySchema.parse(request.query)),
    );

    app.post("/runs/:id/terminate", async (request) => manageRuns.terminateRun(request.params.id));

    app.post("/runs/:id/requeue", async (request, reply) => {
      const run = await manageRuns.requeueRun(request.params.id);
      return reply.code(201).send(run);
    });
  };
}
