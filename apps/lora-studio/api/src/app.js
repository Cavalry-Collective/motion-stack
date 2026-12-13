import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import Fastify from "fastify";

import { buildContainer } from "./container.js";
import { authRoutes } from "./modules/auth/controller/routes.js";
import { datasetRoutes } from "./modules/dataset/controller/routes.js";
import { jobsRoutes } from "./modules/jobs/controller/routes.js";
import { previewRoutes } from "./modules/preview/controller/routes.js";
import { publishingRoutes } from "./modules/publishing/controller/routes.js";
import { runpodAdminRoutes } from "./modules/runpod/controller/admin-routes.js";
import { runpodTestRoutes } from "./modules/runpod/controller/routes.js";
import { settingsRoutes } from "./modules/settings/controller/routes.js";
import { blobRoutes } from "./modules/storage/controller/blob-routes.js";
import { filesRoutes } from "./modules/storage/controller/routes.js";
import { trainingRoutes } from "./modules/training/controller/routes.js";
import { workflowsRoutes } from "./modules/workflows/controller/routes.js";
import { registerSessionGuard } from "./shared/aspects/auth.js";
import { initErrorMonitoring } from "./shared/aspects/error-monitoring.js";
import { registerErrorHandler } from "./shared/aspects/errors.js";
import { registerRequestContext } from "./shared/aspects/request-context.js";

/**
 * Every module registers one Fastify plugin inside a single /internal/v1 prefix scope,
 * next to the unauthenticated, unversioned /health route (stacks/vercel-csr/backend.md
 * "Controller ring"). Only the error handler, request context, cookie plugin and
 * security headers are app-wide.
 */
export async function buildApp({ env, overrides } = {}) {
  const container = buildContainer({ env, overrides });
  const config = container.resolve("env");
  // Before Fastify is built, so the boot itself can be reported (server.js).
  initErrorMonitoring(config);

  const app = Fastify({
    // The query string is dropped from request logs: RunPod callbacks carry their job's
    // secret there, and signed file links carry their signature.
    logger: config.NODE_ENV !== "test" && {
      serializers: {
        req: (request) => ({ method: request.method, url: request.url.split("?")[0], host: request.host }),
      },
      redact: ["req.headers.authorization", "req.headers.cookie", 'req.headers["x-job-secret"]'],
    },
    trustProxy: config.TRUST_PROXY,
  });

  app.decorate("container", container);

  registerRequestContext(app);
  registerErrorHandler(app);

  // HSTS (and the CSP upgrade directive) only make sense behind real HTTPS.
  // Sending them on plain-HTTP localhost pins the host to https in Safari, which
  // honours HSTS for localhost — breaking every /api fetch in local dev.
  const servesHttps = (config.APP_BASE_URL ?? "").startsWith("https://") && config.NODE_ENV === "production";
  await app.register(helmet, {
    hsts: servesHttps,
    contentSecurityPolicy: servesHttps ? undefined : {
      directives: { upgradeInsecureRequests: null },
      useDefaults: true,
    },
  });
  await app.register(cookie, { secret: config.SESSION_SECRET });

  app.get("/health", async () => ({ status: "ok" }));

  await app.register(
    async (internal) => {
      // Registered on the scope itself, so it covers every module plugin below it.
      registerSessionGuard(internal, { readSessionEpoch: container.cradle.readSessionEpoch });
      await internal.register(authRoutes(container.cradle));
      await internal.register(settingsRoutes(container.cradle));
      await internal.register(workflowsRoutes(container.cradle));
      await internal.register(datasetRoutes(container.cradle));
      await internal.register(trainingRoutes(container.cradle));
      await internal.register(previewRoutes(container.cradle));
      await internal.register(publishingRoutes(container.cradle));
      await internal.register(jobsRoutes(container.cradle));
      await internal.register(runpodAdminRoutes(container.cradle));
      await internal.register(filesRoutes(container.cradle));
      // Answers only where files are stored locally (modules/storage/controller/blob-routes.js).
      await internal.register(blobRoutes(container.cradle));
      // Registers nothing outside test mode (modules/runpod/controller/routes.js).
      await internal.register(runpodTestRoutes(container.cradle));
    },
    { prefix: "/internal/v1" },
  );

  // First boot writes the settings singleton; every boot after reads it and stops. A
  // failure here fails the boot deliberately — without the settings row nothing can
  // sign in or set up.
  app.addHook("onReady", async () => {
    await container.cradle.ensureSettingsSeeded();
  });

  app.addHook("onClose", async () => {
    await container.cradle.pool.end();
  });

  return app;
}
