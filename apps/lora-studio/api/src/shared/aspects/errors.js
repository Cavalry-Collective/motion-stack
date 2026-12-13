import { ZodError } from "zod";

import { AppError } from "../utils/errors.js";
import { reportServerFailure } from "./error-monitoring.js";

// The single site that maps a failure onto a transport response
// (apps/lora-studio/api/CLAUDE.md "Errors"). Inner rings never shape an HTTP response, and a
// failure is logged once — here.

const envelope = (code, message, correlationId, details) => ({
  error: { code, message, correlationId, ...(details ? { details } : {}) },
});

/** @param {import('fastify').FastifyInstance} app */
export function registerErrorHandler(app) {
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ZodError) {
      const details = error.issues.map((issue) => ({
        field: issue.path.join("."),
        message: issue.message,
      }));
      request.log.warn({ err: error, details }, "request failed validation");
      return reply
        .code(400)
        .send(
          envelope("VALIDATION_FAILED", "The request was not valid.", request.correlationId, details),
        );
    }

    if (error instanceof AppError) {
      request.log.warn({ code: error.code }, error.message);
      if (error.details?.retryAfterSeconds) reply.header("Retry-After", String(error.details.retryAfterSeconds));
      return reply
        .code(error.statusCode)
        .send(envelope(error.code, error.message, request.correlationId, error.details));
    }

    // Fastify's own framework errors (a malformed Content-Type on a route that never
    // reads a body, a body that claims to be JSON but parses to nothing) — distinct
    // from an application failure, so they get their own honest code instead of
    // falling through to a bare 500 "Something went wrong" that hides a client-side
    // request problem behind a server-error label.
    if (typeof error.code === "string" && error.code.startsWith("FST_ERR_CTP")) {
      request.log.warn({ code: error.code }, "malformed request body/content-type");
      return reply
        .code(400)
        .send(
          envelope(
            "MALFORMED_REQUEST",
            "That request could not be read. Try again.",
            request.correlationId,
          ),
        );
    }

    const statusCode = error.statusCode && error.statusCode < 500 ? error.statusCode : 500;
    request.log.error({ err: error }, "unhandled request failure");
    if (statusCode >= 500) {
      reportServerFailure(error, {
        correlationId: request.correlationId,
        method: request.method,
        route: request.routeOptions?.url,
      });
    }
    return reply
      .code(statusCode)
      .send(
        envelope(
          "INTERNAL_ERROR",
          "Something went wrong. Please try again.",
          request.correlationId,
        ),
      );
  });

  app.setNotFoundHandler((request, reply) =>
    reply
      .code(404)
      .send(
        envelope("ROUTE_NOT_FOUND", "That endpoint does not exist.", request.correlationId),
      ),
  );
}
