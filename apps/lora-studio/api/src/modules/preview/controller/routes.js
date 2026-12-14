import {
  createPreviewSchema,
  deletePreviewRenderQuerySchema,
  listPreviewsQuerySchema,
  promptSuggestionSchema,
  rateRenderSchema,
  setListedRendersSchema,
} from "../dtos/preview.dtos.js";

/** One Fastify plugin for the preview module (stacks/vercel-csr/backend.md "Bindings"). */
export function previewRoutes({ createPreview, listPreviews, suggestPrompt, deletePreviewBatch, deletePreviewRender, setListedRenders, rateRender }) {
  return async function routes(app) {
    app.post("/workflows/:id/previews", async (request, reply) => {
      const batch = await createPreview(request.params.id, createPreviewSchema.parse(request.body));
      return reply.code(201).send(batch);
    });

    // POST, not GET: each call asks the model again and answers differently.
    app.post("/workflows/:id/prompt-suggestions", { bodyLimit: 4 * 1024 * 1024 }, async (request) =>
      suggestPrompt(request.params.id, promptSuggestionSchema.parse(request.body ?? {})),
    );

    app.get("/workflows/:id/previews", async (request) =>
      listPreviews(request.params.id, listPreviewsQuerySchema.parse(request.query)),
    );

    app.delete("/workflows/:id/previews/:batchId", async (request, reply) => {
      await deletePreviewBatch(request.params.id, request.params.batchId);
      return reply.code(204).send();
    });

    app.put("/workflows/:id/previews/:batchId/listed", async (request) =>
      setListedRenders(request.params.id, request.params.batchId, setListedRendersSchema.parse(request.body)),
    );

    app.put("/workflows/:id/previews/:batchId/ratings", async (request) =>
      rateRender(request.params.id, request.params.batchId, rateRenderSchema.parse(request.body)),
    );

    // The render is named in the query: its pathname holds slashes, and a Blob locator is a whole URL.
    app.delete("/workflows/:id/previews/:batchId/renders", async (request, reply) => {
      await deletePreviewRender(
        request.params.id,
        request.params.batchId,
        deletePreviewRenderQuerySchema.parse(request.query),
      );
      return reply.code(204).send();
    });
  };
}
