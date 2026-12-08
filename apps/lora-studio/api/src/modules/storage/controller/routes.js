import { hasValidSession } from "../../../shared/aspects/auth.js";
import { notFound, unauthorized } from "../../../shared/utils/errors.js";
import { deriveFileSigKey, pathnameSigValid } from "../../../shared/utils/file-sig.js";

/**
 * Serves whatever the local-dir storage adapter wrote (../repo/local-dir.storage.js).
 * Named in the session guard's allowlist (shared/aspects/auth.js) instead of inheriting
 * its blanket hook, because this route authenticates two different ways depending on the
 * caller: the wizard's own browser (a session, exactly as chunk B scope calls this an
 * *authenticated* route) or a session-less RunPod worker / publish destination (a `sig`
 * query param valid for the exact pathname requested — storagePort.url(locator,
 * { signed: true }), ../../../shared/utils/file-sig.js). Either is sufficient; neither
 * applies to the vercel-blob adapter's already-public CDN URLs
 * (specs/002-wrapper-api/spec.md "chunk B scope").
 */
export function filesRoutes({ storagePort, env, readSessionEpoch }) {
  const fileSigKey = deriveFileSigKey(env.SESSION_SECRET);

  return async function routes(app) {
    app.get("/files/*", async (request, reply) => {
      if (typeof storagePort.read !== "function") {
        // The vercel-blob adapter is active — nothing is ever served from here.
        throw notFound("FILE_NOT_FOUND", "That file was not found.");
      }

      const locator = request.params["*"];
      const validSig = pathnameSigValid(fileSigKey, locator, request.query?.sig);
      if (!validSig && !(await hasValidSession(request, { now: Date.now(), readSessionEpoch }))) {
        throw unauthorized("NOT_AUTHENTICATED", "Sign in to continue.");
      }

      const file = await storagePort.read(locator);
      if (!file) throw notFound("FILE_NOT_FOUND", "That file was not found.");

      reply.header("content-type", file.contentType);
      // A locator is written once and never rewritten with different bytes (every
      // caller mints a fresh pathname per version — buildPathname's timestamp, a new
      // item version row per regenerate). `private` because this still requires the
      // session/sig check above; a shared cache must not serve it across users.
      reply.header("cache-control", "private, max-age=31536000, immutable");
      return reply.send(file.buffer);
    });
  };
}
