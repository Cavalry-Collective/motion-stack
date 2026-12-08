import { buildApp } from "./app.js";
import { reportServerFailure } from "./shared/aspects/error-monitoring.js";

// One file is both entrypoints (stacks/vercel-csr/backend.md "Entrypoint").
// No top-level await: the module must evaluate to a plain handler so the Vercel path
// below stays a synchronous default export.
let appPromise;

function getApp() {
  appPromise ??= buildApp();
  return appPromise;
}

// Vercel path: lazily build the app once, then dispatch through Fastify's own router.
// Never call listen() here — the platform owns the HTTP server.
export default async function handler(req, res) {
  const app = await getApp();
  try {
    await app.ready();
  } catch (error) {
    // A failed boot hook fails every request on this instance until it is replaced,
    // and no route handler runs to report it (root CLAUDE.md Learnings, 2026-12-04).
    reportServerFailure(error, { correlationId: null, method: req.method, route: "boot" });
    throw error;
  }
  app.server.emit("request", req, res);
}

// Local path: only outside Vercel does this process own a real listener, so the base
// "exercise the actual endpoint over HTTP" verification gate works unchanged.
if (!process.env.VERCEL) {
  const port = Number(process.env.PORT ?? 4000);

  (async () => {
    const app = await getApp();
    await app.listen({ port, host: "0.0.0.0" });
    app.log.info(`backend listening on :${port}`);
  })().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
