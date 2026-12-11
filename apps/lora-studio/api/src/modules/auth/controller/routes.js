import {
  SESSION_COOKIE,
  SIGN_IN_COOKIE,
  TRUSTED_DEVICE_COOKIE,
  clearSession,
  clearSignIn,
  issueSession,
  issueSignIn,
  issueTrustedDevice,
  readSignedCookie,
} from "../../../shared/aspects/auth.js";
import { SIGN_IN_TTL_MS, TRUSTED_DEVICE_TTL_MS } from "../domain/two-factor.js";
import {
  enrolmentConfirmSchema,
  loginSchema,
  reauthenticationSchema,
  setupSchema,
  signInCodeSchema,
} from "../dtos/auth.dtos.js";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Read from the Host header itself, not `request.hostname`: with TRUST_PROXY on, that
 * follows X-Forwarded-Host, which a visitor through a tunnel can set to "localhost".
 */
function isLocalVisit(request) {
  const host = String(request.headers.host ?? "").toLowerCase();
  return LOCAL_HOSTS.has(host.replace(/:\d+$/, ""));
}

/**
 * Sign-in is two steps. The password step sets a
 * short-lived sign-in cookie; the code or enrolment step trades it for the session.
 * `/auth/login/*` and `/auth/setup` are outside the session guard, and each use case
 * checks the sign-in cookie itself. `/auth/two-factor/*` is Settings, behind the guard.
 */
export function authRoutes({
  env,
  readSessionEpoch,
  getSignInStatus,
  setUpPassword,
  authenticate,
  verifySignInCode,
  startSignInEnrolment,
  confirmSignInEnrolment,
  getTwoFactorStatus,
  startReEnrolment,
  confirmReEnrolment,
  regenerateRecoveryCodes,
}) {
  const beginSignIn = (reply, epoch) => issueSignIn(reply, { env, epoch, ttlMs: SIGN_IN_TTL_MS });
  const completeSignIn = (reply, epoch) => {
    clearSignIn(reply);
    issueSession(reply, { env, epoch });
  };

  return async function routes(app) {
    // Some answers carry an authenticator key or recovery codes; none may be cached.
    app.addHook("onRequest", async (_request, reply) => {
      reply.header("cache-control", "no-store");
    });

    app.get("/auth/status", async (request, reply) => {
      const status = await getSignInStatus({
        session: readSignedCookie(request, SESSION_COOKIE),
        signIn: readSignedCookie(request, SIGN_IN_COOKIE),
      });
      // DEV_AUTO_SIGN_IN (local machines only, enforced in loadEnv): a studio that has a
      // password signs a visit to localhost straight in. A local backend may sit behind a
      // public tunnel so RunPod can call it back, and a visit through that must still sign in.
      if (
        env.DEV_AUTO_SIGN_IN &&
        isLocalVisit(request) &&
        status !== "signed-in" &&
        status !== "setup-required"
      ) {
        issueSession(reply, { env, epoch: await readSessionEpoch() });
        return { status: "signed-in" };
      }
      return { status };
    });

    app.post("/auth/setup", async (request, reply) => {
      const { sessionEpoch } = await setUpPassword(setupSchema.parse(request.body));
      beginSignIn(reply, sessionEpoch);
      return { status: "enrolment-required" };
    });

    app.post("/auth/login", async (request, reply) => {
      const { status, sessionEpoch } = await authenticate({
        ...loginSchema.parse(request.body),
        trustedDevice: readSignedCookie(request, TRUSTED_DEVICE_COOKIE),
      });
      if (status === "signed-in") completeSignIn(reply, sessionEpoch);
      else beginSignIn(reply, sessionEpoch);
      return { status };
    });

    app.post("/auth/login/code", async (request, reply) => {
      const { code, trustDevice } = signInCodeSchema.parse(request.body);
      const { sessionEpoch, ...outcome } = await verifySignInCode({ code, signIn: readSignedCookie(request, SIGN_IN_COOKIE) });
      completeSignIn(reply, sessionEpoch);
      if (trustDevice) issueTrustedDevice(reply, { env, epoch: sessionEpoch, ttlMs: TRUSTED_DEVICE_TTL_MS });
      return { status: "signed-in", ...outcome };
    });

    app.post("/auth/login/enrolment", async (request) =>
      startSignInEnrolment({ signIn: readSignedCookie(request, SIGN_IN_COOKIE) }),
    );

    app.post("/auth/login/enrolment/confirm", async (request, reply) => {
      const { recoveryCodes, sessionEpoch } = await confirmSignInEnrolment({
        ...enrolmentConfirmSchema.parse(request.body),
        signIn: readSignedCookie(request, SIGN_IN_COOKIE),
      });
      completeSignIn(reply, sessionEpoch);
      return { status: "signed-in", recoveryCodes };
    });

    // Gated like every other route: clearing a session you don't hold is not a thing
    // the API needs to support. A trusted device stays trusted after signing out.
    app.post("/auth/logout", async (_request, reply) => {
      clearSession(reply);
      clearSignIn(reply);
      return { status: "signed-out" };
    });

    app.get("/auth/two-factor", async () => getTwoFactorStatus());

    app.post("/auth/two-factor/enrolment", async (request) =>
      startReEnrolment(reauthenticationSchema.parse(request.body)),
    );

    // Both of these sign out every other session; the one that asked is re-issued in
    // the new epoch so it stays signed in.
    app.post("/auth/two-factor/enrolment/confirm", async (request, reply) => {
      const { recoveryCodes, sessionEpoch } = await confirmReEnrolment(enrolmentConfirmSchema.parse(request.body));
      issueSession(reply, { env, epoch: sessionEpoch });
      return { recoveryCodes };
    });

    app.post("/auth/two-factor/recovery-codes", async (request, reply) => {
      const { recoveryCodes, sessionEpoch } = await regenerateRecoveryCodes(
        reauthenticationSchema.parse(request.body),
      );
      issueSession(reply, { env, epoch: sessionEpoch });
      return reply.code(201).send({ recoveryCodes });
    });
  };
}
