import multipart from "@fastify/multipart";

import { paginationQuerySchema } from "../../../shared/utils/pagination.js";
import { MAX_UPLOAD_BYTES } from "../domain/uploads.js";
import {
  listItemsQuerySchema,
  regenerateItemSchema,
  revertItemSchema,
  runCaptionsSchema,
  updateItemSchema,
} from "../dtos/dataset.dtos.js";

/**
 * One Fastify plugin for the dataset module (stacks/vercel-csr/backend.md "Controller
 * ring"). @fastify/multipart is registered on this plugin's own scope for the bulk
 * uploads route only (apps/lora-studio/api/CLAUDE.md "Scope each aspect to the subtree that
 * needs it").
 */
export function datasetRoutes({
  listItems,
  updateItem,
  listVersions,
  revertItem,
  deleteItem,
  uploadItems,
  runCaptionsJob,
  expandWorkflow,
  regenerateItem,
}) {
  return async function routes(app) {
    await app.register(multipart, {
      attachFieldsToBody: false,
      limits: { fileSize: MAX_UPLOAD_BYTES, files: 200 },
      // Truncate at the cap instead of throwing, so an oversize file comes back as this
      // module's own UPLOAD_FILE_TOO_LARGE naming the file and the limit. The framework's
      // 413 carries neither, and its code doesn't match the error aspect's FST_ERR_CTP
      // branch, so it reached the browser as "Something went wrong. Please try again."
      throwFileSizeLimit: false,
    });

    app.get("/workflows/:id/items", async (request) =>
      listItems(request.params.id, listItemsQuerySchema.parse(request.query)),
    );

    app.patch("/items/:id", async (request) =>
      updateItem(request.params.id, updateItemSchema.parse(request.body)),
    );

    app.get("/items/:id/versions", async (request) =>
      listVersions(request.params.id, paginationQuerySchema.parse(request.query)),
    );

    app.post("/items/:id/revert", async (request) => {
      const { version_id: versionId } = revertItemSchema.parse(request.body);
      return revertItem(request.params.id, versionId);
    });

    app.delete("/items/:id", async (request, reply) => {
      await deleteItem(request.params.id);
      return reply.code(204).send();
    });

    app.post("/workflows/:id/uploads", { bodyLimit: 512 * 1024 * 1024 }, async (request, reply) => {
      const files = [];
      for await (const part of request.files()) {
        const buffer = await part.toBuffer();
        // Set once the stream has been consumed: true means the file hit the multipart
        // fileSize limit and `buffer` is only its first MAX_UPLOAD_BYTES.
        files.push({
          filename: part.filename,
          contentType: part.mimetype,
          buffer,
          truncated: part.file.truncated,
        });
      }
      const items = await uploadItems(request.params.id, files);
      return reply.code(201).send({ data: items });
    });

    app.post("/workflows/:id/captions", async (request) =>
      runCaptionsJob(request.params.id, runCaptionsSchema.parse(request.body)),
    );

    app.post("/workflows/:id/expand", async (request, reply) => {
      const items = await expandWorkflow(request.params.id);
      return reply.code(201).send({ data: items });
    });

    app.post("/items/:id/regenerate", async (request) =>
      regenerateItem(request.params.id, regenerateItemSchema.parse(request.body ?? {})),
    );
  };
}
