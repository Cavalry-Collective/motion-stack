import { issueSession } from "../../../shared/aspects/auth.js";
import { changePasswordSchema, tokenNameSchema, updateSettingsSchema } from "../dtos/settings.dtos.js";

/**
 * One Fastify plugin per module, receiving the container's cradle
 * (stacks/vercel-csr/backend.md "Bindings"). A handler validates with the module's
 * Zod DTO, invokes one use case, and maps the result out.
 *
 * PATCH is the spec's chosen partial-update verb for this API
 * (specs/002-wrapper-api/spec.md "API"), which is the project-wide decision
 * apps/lora-studio/api/CLAUDE.md "Methods" requires before PATCH may be used.
 */
export function settingsRoutes({ env, getSettings, updateSettings, changePassword, testToken }) {
  return async function routes(app) {
    app.get("/settings", async () => getSettings());

    // POST rather than GET: the test reaches out to a third party, so it is an action
    // with a side effect (a request against someone's rate limit), not a retrieval.
    app.post("/settings/tokens/:name/test", async (request) =>
      testToken(tokenNameSchema.parse(request.params.name)),
    );

    app.patch("/settings", async (request) =>
      updateSettings(updateSettingsSchema.parse(request.body)),
    );

    // Every other session ends; this one is re-issued in the new epoch so it stays.
    app.post("/settings/password", async (request, reply) => {
      const { sessionEpoch } = await changePassword(changePasswordSchema.parse(request.body));
      issueSession(reply, { env, epoch: sessionEpoch });
      return reply.code(204).send();
    });
  };
}
