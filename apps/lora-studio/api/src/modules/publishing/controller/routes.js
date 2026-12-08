import { destinationParamSchema, publishSchema, recordPublishSchema } from "../dtos/publishing.dtos.js";

/**
 * One Fastify plugin for the publishing module — the Deliver step's three endpoints
 * (stacks/vercel-csr/backend.md "Bindings").
 */
export function publishingRoutes({ listDeliverables, draftListing, publishWorkflow, recordPublish, clearPublish }) {
  return async function routes(app) {
    app.get("/workflows/:id/deliverables", async (request) => listDeliverables(request.params.id));

    // POST rather than GET: drafting spends a Gemini call and returns a different answer
    // each time, so it is not a plain retrieval (apps/lora-studio/api/CLAUDE.md "Methods").
    app.post("/workflows/:id/listing", async (request) => draftListing(request.params.id));

    // PUT: recording the same link twice leaves the same state (apps/lora-studio/api/CLAUDE.md
    // "Methods"); the row per destination is the resource.
    app.put("/workflows/:id/publishes/:destination", async (request) =>
      recordPublish(
        request.params.id,
        destinationParamSchema.parse(request.params.destination),
        recordPublishSchema.parse(request.body),
      ),
    );

    app.delete("/workflows/:id/publishes/:destination", async (request) =>
      clearPublish(request.params.id, destinationParamSchema.parse(request.params.destination)),
    );

    app.post("/workflows/:id/publish", async (request, reply) => {
      const result = await publishWorkflow(request.params.id, publishSchema.parse(request.body));
      return reply.code(201).send(result);
    });
  };
}
