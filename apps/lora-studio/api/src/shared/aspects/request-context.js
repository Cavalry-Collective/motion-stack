import { randomUUID } from "node:crypto";

// The correlation id is seeded once at the edge and travels on every response, success
// or failure (apps/lora-studio/api/CLAUDE.md "Error responses"). Inner rings receive it as a
// plain value; nothing reads it from a global.

/** @param {import('fastify').FastifyInstance} app */
export function registerRequestContext(app) {
  app.decorateRequest("correlationId", null);

  app.addHook("onRequest", async (request, reply) => {
    const inbound = request.headers["x-correlation-id"];
    request.correlationId = typeof inbound === "string" && inbound ? inbound : randomUUID();
    reply.header("x-correlation-id", request.correlationId);
  });
}
