import type { z } from "zod";

import { ApiError, NETWORK_ERROR_CODE, REQUEST_TIMEOUT_CODE, apiErrorFromResponse } from "./api-error";
import { redirectToLogin } from "./session-expiry";

/**
 * The browser's one fetch wrapper. It only ever calls the frontend origin's
 * `/api/...`, which the dev server (vite.config.ts) and the static host (vercel.json)
 * both rewrite to the backend's `/internal/v1/...`, so the session cookie stays
 * first-party and CORS never enters the picture. A `fetch` anywhere outside services/
 * is the greppable smell.
 */

const API_PREFIX = "/api";

/** The session guard's code for "your cookie is missing or expired". */
const NOT_AUTHENTICATED = "NOT_AUTHENTICATED";

/**
 * How long a read may take before the screen stops waiting. Without a deadline a
 * request the server never answers leaves its skeleton or busy label up forever
 * with nothing to press. Reads are safe to give up on and ask again, so every GET
 * gets one by default.
 */
export const READ_TIMEOUT_MS = 10_000;

/** The deadline for a write that is safe to repeat (a PATCH or PUT of the same value). */
export const WRITE_TIMEOUT_MS = 20_000;

/** Uploads carry megabytes, so they get longer than a JSON write. */
export const UPLOAD_TIMEOUT_MS = 60_000;

/**
 * Writes get no default deadline: giving up on a POST does not stop the server
 * finishing it, so a blanket timeout would invite a second press that trains or
 * submits twice. A service function opts in with `timeoutMs` where retrying is
 * harmless or the backend's own limit is known to be shorter.
 */
type RequestOptions<TSchema extends z.ZodTypeAny> = {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  /** Parses the success body, so a contract break surfaces as a typed error. */
  schema?: TSchema;
  signal?: AbortSignal;
  /** Overrides the deadline: a number of milliseconds, or `null` for none. */
  timeoutMs?: number | null;
};

export async function apiRequest<TSchema extends z.ZodTypeAny>(
  path: string,
  options: RequestOptions<TSchema> & { schema: TSchema },
): Promise<z.infer<TSchema>>;
export async function apiRequest(
  path: string,
  options?: RequestOptions<z.ZodTypeAny>,
): Promise<void>;
export async function apiRequest<TSchema extends z.ZodTypeAny>(
  path: string,
  { method = "GET", body, schema, signal, timeoutMs }: RequestOptions<TSchema> = {},
): Promise<unknown> {
  return send(
    path,
    {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    {
      signal,
      timeoutMs: timeoutMs === undefined ? (method === "GET" ? READ_TIMEOUT_MS : null) : timeoutMs,
    },
    async (response) => (schema ? schema.parse(await response.json()) : undefined),
  );
}

/**
 * The multipart sibling of `apiRequest` — the one other shape a request body takes
 * (a reference-image upload). Same origin, same session, same error mapping; the
 * browser sets the multipart boundary itself, so the caller never touches headers.
 */
export async function apiUpload<TSchema extends z.ZodTypeAny>(
  path: string,
  {
    formData,
    schema,
    signal,
    timeoutMs = null,
  }: { formData: FormData; schema: TSchema; signal?: AbortSignal; timeoutMs?: number | null },
): Promise<z.infer<TSchema>> {
  return send(
    path,
    { method: "POST", body: formData },
    { signal, timeoutMs },
    async (response) => schema.parse(await response.json()) as z.infer<TSchema>,
  );
}

async function send<T>(
  path: string,
  init: RequestInit,
  { signal, timeoutMs }: { signal?: AbortSignal; timeoutMs: number | null },
  read: (response: Response) => Promise<T>,
): Promise<T> {
  const deadline = startDeadline(signal, timeoutMs);
  try {
    let response: Response;
    try {
      response = await fetch(`${API_PREFIX}${path}`, {
        ...init,
        signal: deadline.signal,
        credentials: "same-origin",
      });
    } catch (cause) {
      if (deadline.expired()) throw timeoutError();
      if (signal?.aborted) throw cause;
      throw networkError();
    }

    // The deadline covers the body too: a server can send headers and then stall.
    try {
      if (!response.ok) {
        const error = await apiErrorFromResponse(response);
        if (error.status === 401 && error.code === NOT_AUTHENTICATED) redirectToLogin();
        throw error;
      }
      return await read(response);
    } catch (cause) {
      if (deadline.expired()) throw timeoutError();
      throw cause;
    }
  } finally {
    deadline.clear();
  }
}

/**
 * The caller's signal and the deadline as one signal. Built on a plain timer rather
 * than `AbortSignal.timeout`, whose clock test fake timers cannot advance.
 */
function startDeadline(callerSignal: AbortSignal | undefined, timeoutMs: number | null) {
  if (timeoutMs === null) {
    return { signal: callerSignal, expired: () => false, clear: () => {} };
  }

  const controller = new AbortController();
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    controller.abort(new DOMException("The request took too long.", "TimeoutError"));
  }, timeoutMs);
  const forwardAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal?.aborted) forwardAbort();
  else callerSignal?.addEventListener("abort", forwardAbort, { once: true });

  return {
    signal: controller.signal,
    expired: () => expired,
    clear: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", forwardAbort);
    },
  };
}

function networkError(): ApiError {
  return new ApiError({
    code: NETWORK_ERROR_CODE,
    message: "Can't reach the server. Check your connection and try again.",
    status: 0,
  });
}

function timeoutError(): ApiError {
  return new ApiError({
    code: REQUEST_TIMEOUT_CODE,
    // Debug text only — lib/error-message.ts swaps this code for i18n copy.
    message: "The server did not answer in time.",
    status: 0,
  });
}
