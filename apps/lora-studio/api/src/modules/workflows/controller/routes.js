import multipart from "@fastify/multipart";

import { badRequest } from "../../../shared/utils/errors.js";
import {
  createWorkflowSchema,
  generateTriggerWordSchema,
  listWorkflowsQuerySchema,
  planSettingsPatchSchema,
  planSlotPatchSchema,
  planWriteSchema,
  refineReferenceSchema,
  updateWorkflowSchema,
} from "../dtos/workflow.dtos.js";

/**
 * One Fastify plugin for the whole workflows module (stacks/vercel-csr/backend.md
 * "Controller ring"). @fastify/multipart is registered on this plugin's own
 * encapsulated scope — only the references upload route needs it
 * (apps/lora-studio/api/CLAUDE.md "Scope each aspect to the subtree that needs it").
 */
export function workflowsRoutes({
  createWorkflow,
  listWorkflows,
  getWorkflow,
  updateWorkflow,
  deleteWorkflow,
  duplicateWorkflow,
  terminateJobs,
  addReference,
  removeReference,
  refineReference,
  generatePlan,
  updatePlanSettings,
  updatePlanSlot,
  removePlanSlot,
  regeneratePlanSlot,
  generateTriggerWord,
}) {
  return async function routes(app) {
    await app.register(multipart, {
      attachFieldsToBody: false,
      limits: { fileSize: 20 * 1024 * 1024, files: 4 },
    });

    // Start form: invent a trigger token before a workflow row exists.
    app.post("/trigger-words/generate", async (request) =>
      generateTriggerWord(generateTriggerWordSchema.parse(request.body)),
    );

    app.get("/workflows", async (request) => listWorkflows(listWorkflowsQuerySchema.parse(request.query)));

    app.post("/workflows", async (request, reply) => {
      const workflow = await createWorkflow(createWorkflowSchema.parse(request.body));
      return reply.code(201).send(workflow);
    });

    app.get("/workflows/:id", async (request) => getWorkflow(request.params.id));

    app.patch("/workflows/:id", async (request) =>
      updateWorkflow(request.params.id, updateWorkflowSchema.parse(request.body)),
    );

    app.delete("/workflows/:id", async (request, reply) => {
      await deleteWorkflow(request.params.id);
      return reply.code(204).send();
    });

    app.post("/workflows/:id/duplicate", async (request, reply) => {
      const copy = await duplicateWorkflow(request.params.id);
      return reply.code(201).send(copy);
    });

    app.post("/workflows/:id/terminate-jobs", async (request) => ({
      terminated: await terminateJobs(request.params.id),
    }));

    app.post("/workflows/:id/references", { bodyLimit: 512 * 1024 * 1024 }, async (request, reply) => {
      const file = await request.file();
      if (!file) throw badRequest("REFERENCE_FILE_REQUIRED", "Attach one image file.");

      const buffer = await file.toBuffer();
      const label = file.fields?.label?.value ?? null;

      const reference = await addReference(request.params.id, {
        buffer,
        filename: file.filename,
        contentType: file.mimetype,
        label,
      });
      return reply.code(201).send(reference);
    });

    app.delete("/references/:id", async (request, reply) => {
      await removeReference(request.params.id);
      return reply.code(204).send();
    });

    app.post("/references/:id/refine", async (request) => {
      // The row carries the callback secrets and the signed source URL. The screen only
      // needs the ledger fields it already polls (jobs/service/list-jobs.js toJobView).
      const job = await refineReference(request.params.id, refineReferenceSchema.parse(request.body ?? {}));
      return {
        id: job.id,
        type: job.type,
        workflowId: job.workflowId,
        subjectId: job.subjectId,
        runpodRequestId: job.runpodRequestId,
        status: job.status,
        progress: job.progress,
        result: job.result,
        error: job.error,
        createdAt: job.createdAt,
        updatedAt: job.updatedAt,
      };
    });

    app.post("/workflows/:id/plan", async (request) =>
      generatePlan(request.params.id, planWriteSchema.parse(request.body ?? {})),
    );

    app.patch("/workflows/:id/plan", async (request) =>
      updatePlanSettings(request.params.id, planSettingsPatchSchema.parse(request.body)),
    );

    app.patch("/workflows/:id/plan/slots/:slotId", async (request) =>
      updatePlanSlot(
        request.params.id,
        request.params.slotId,
        planSlotPatchSchema.parse(request.body),
      ),
    );

    // Answers with the plan rather than 204: the slots renumber, and the screen draws
    // from the response (remove-plan-slot.js).
    app.delete("/workflows/:id/plan/slots/:slotId", async (request) =>
      removePlanSlot(request.params.id, request.params.slotId),
    );

    // POST, not PATCH: this asks the planner to write the slot, it does not carry one.
    app.post("/workflows/:id/plan/slots/:slotId/regenerate", async (request) =>
      regeneratePlanSlot(request.params.id, request.params.slotId),
    );
  };
}
