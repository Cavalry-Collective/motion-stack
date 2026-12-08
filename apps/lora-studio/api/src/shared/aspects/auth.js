import { unauthorized } from "../utils/errors.js";

// Sessions are signed, httpOnly cookies, so a scaled-to-zero function has no session
// store to rehydrate (stacks/vercel-csr/backend.md "Sessions and serverless behaviour").
// Each one carries the session epoch it was issued in; the guard compares it with the
// stored epoch, which is how a security change signs out every other session
// (specs/013-two-factor-sign-in).
export const SESSION_COOKIE = "lora_studio_session";
export const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
// The password step passed; the code or enrolment is still to come. Never a session:
// the guard below does not read it.
export const SIGN_IN_COOKIE = "lora_studio_sign_in";
// "Trust this device for 30 days": skips the code, never the password.
export const TRUSTED_DEVICE_COOKIE = "lora_studio_trusted_device";

// Every /internal/v1 route is gated except the ones named here. An explicit allowlist
// (rather than opting routes in) means a new route is protected by default.
export const UNGATED_INTERNAL_ROUTES = [
  "/internal/v1/auth/status",
  "/internal/v1/auth/setup",
  "/internal/v1/auth/login",
  // The rest of sign-in: the use case behind each checks the sign-in cookie instead.
  "/internal/v1/auth/login/code",
  "/internal/v1/auth/login/enrolment",
  "/internal/v1/auth/login/enrolment/confirm",
  // RunPod and the GPU workers have no session. Each of these carries the owning job's
  // own secret instead, checked by the use case behind it (modules/jobs/service/*) — this
  // hook only decides that a session is not what authorises them.
  "/internal/v1/webhooks/runpod",
  "/internal/v1/jobs/:id/progress",
  "/internal/v1/blob/token",
  // This backend's own mount of the Blob client-upload protocol. The bearer token it
  // minted for the job is what authorises the write (modules/storage/service/
  // receive-blob-upload.js); a session never reaches these.
  "/internal/v1/blob/",
  "/internal/v1/blob/mpu",
  // Unlike the three routes above, this one is not unconditionally open: the files route
  // itself (modules/storage/controller/routes.js) still requires a session OR a valid
  // per-pathname `sig` (shared/utils/file-sig.js) — it is only exempted from *this* hook
  // because a session-less RunPod worker or publish destination must be able to reach it
  // on the strength of the sig alone.
  "/internal/v1/files/*",
];

/**
 * Every cookie here carries its own expiry, so a replayed cookie cannot outlive its
 * window even if the browser keeps it.
 *
 * @param {import('fastify').FastifyReply} reply
 * @param {string} name
 * @param {{ env: { NODE_ENV: string }, epoch: number, ttlMs: number, now?: number }} options
 */
function setSignedCookie(reply, name, { env, epoch, ttlMs, now = Date.now() }) {
  const value = Buffer.from(JSON.stringify({ issuedAt: now, expiresAt: now + ttlMs, epoch })).toString(
    "base64url",
  );

  reply.setCookie(name, value, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: env.NODE_ENV === "production",
    signed: true,
    maxAge: Math.floor(ttlMs / 1000),
  });
}

/**
 * @param {import('fastify').FastifyReply} reply
 * @param {{ env: { NODE_ENV: string }, epoch: number, now?: number }} options
 */
export function issueSession(reply, { env, epoch, now }) {
  setSignedCookie(reply, SESSION_COOKIE, { env, epoch, now, ttlMs: SESSION_TTL_MS });
}

/** @param {import('fastify').FastifyReply} reply */
export function clearSession(reply) {
  reply.clearCookie(SESSION_COOKIE, { path: "/" });
}

/**
 * @param {import('fastify').FastifyReply} reply
 * @param {{ env: { NODE_ENV: string }, epoch: number, ttlMs: number }} options
 */
export function issueSignIn(reply, options) {
  setSignedCookie(reply, SIGN_IN_COOKIE, options);
}

/** @param {import('fastify').FastifyReply} reply */
export function clearSignIn(reply) {
  reply.clearCookie(SIGN_IN_COOKIE, { path: "/" });
}

/**
 * @param {import('fastify').FastifyReply} reply
 * @param {{ env: { NODE_ENV: string }, epoch: number, ttlMs: number }} options
 */
export function issueTrustedDevice(reply, options) {
  setSignedCookie(reply, TRUSTED_DEVICE_COOKIE, options);
}

/**
 * The payload of one of the cookies above, or null when it is absent, unsigned or
 * malformed. Whether it is still current is the caller's question.
 *
 * @param {import('fastify').FastifyRequest} request
 * @param {string} name
 * @returns {{ issuedAt?: number, expiresAt?: number, epoch?: number } | null}
 */
export function readSignedCookie(request, name) {
  const cookie = request.cookies[name];
  if (!cookie) return null;

  const unsigned = request.unsignCookie(cookie);
  if (!unsigned.valid || !unsigned.value) return null;

  try {
    return JSON.parse(Buffer.from(unsigned.value, "base64url").toString("utf8"));
  } catch {
    // A tampered or malformed payload is simply not a cookie of ours.
    return null;
  }
}

/**
 * Exported so a route that opts out of the blanket preHandler hook below (currently only
 * the files route — modules/storage/controller/routes.js) can still fall back to session
 * auth alongside its own, narrower check.
 *
 * A session from before the last sign-out-everywhere event carries an older epoch, and
 * one from before two-step sign-in carries none; neither counts.
 *
 * @param {import('fastify').FastifyRequest} request
 * @param {{ now: number, readSessionEpoch: () => Promise<number | null> }} options
 * @returns {Promise<boolean>}
 */
export async function hasValidSession(request, { now, readSessionEpoch }) {
  const session = readSignedCookie(request, SESSION_COOKIE);
  if (!session || typeof session.expiresAt !== "number" || session.expiresAt <= now) return false;
  if (typeof session.epoch !== "number") return false;
  return session.epoch === (await readSessionEpoch());
}

/**
 * Registers the gate on one route scope. Called with the /internal/v1 scope so the hook
 * covers every route registered in it (apps/lora-studio/api/CLAUDE.md "Cross-cutting concerns").
 *
 * @param {import('fastify').FastifyInstance} scope
 * @param {{ readSessionEpoch: () => Promise<number | null>, allowlist?: string[] }} options
 */
export function registerSessionGuard(scope, { readSessionEpoch, allowlist = UNGATED_INTERNAL_ROUTES }) {
  scope.addHook("preHandler", async (request) => {
    if (allowlist.includes(request.routeOptions.url)) return;

    if (!(await hasValidSession(request, { now: Date.now(), readSessionEpoch }))) {
      throw unauthorized("NOT_AUTHENTICATED", "Sign in to continue.");
    }
  });
}
