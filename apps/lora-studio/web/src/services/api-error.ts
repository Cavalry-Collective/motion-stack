import { z } from "zod";

/**
 * The backend's error envelope, pinned (apps/lora-studio/api/CLAUDE.md "Error responses"):
 * every failure answers `{ error: { code, message, correlationId, details? } }`.
 */
const errorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    correlationId: z.string().nullish(),
    details: z
      .array(z.object({ field: z.string(), message: z.string() }))
      .optional(),
  }),
});

export type FieldError = { field: string; message: string };

/**
 * One typed failure for the whole app, so a screen's error state can show the
 * user-facing message and quote the correlation id (apps/lora-studio/web/CLAUDE.md
 * "Cross-app conventions") without ever parsing a response itself.
 */
export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly correlationId: string | null;
  readonly details: FieldError[];

  constructor(options: {
    code: string;
    message: string;
    status: number;
    correlationId?: string | null;
    details?: FieldError[];
  }) {
    super(options.message);
    this.name = "ApiError";
    this.code = options.code;
    this.status = options.status;
    this.correlationId = options.correlationId ?? null;
    this.details = options.details ?? [];
  }
}

/** Fallback message when the failure never reached the API (DNS, offline, abort). */
export const NETWORK_ERROR_CODE = "NETWORK_UNAVAILABLE";

/**
 * The server did not answer before the request's deadline (services/http.ts). The
 * request may still finish on the server, so the copy says to try again shortly
 * rather than that it failed.
 */
export const REQUEST_TIMEOUT_CODE = "REQUEST_TIMEOUT";

/** A response that wasn't the pinned envelope (a proxy error page, an empty 502). */
export const UNEXPECTED_RESPONSE_CODE = "UNEXPECTED_RESPONSE";

/**
 * A request the host refused before the API saw it. The deployed backend runs as a
 * serverless function behind a hard request-body limit, and that rejection is a
 * plain-text page — so without this it arrives as UNEXPECTED_RESPONSE and the screen
 * says "try again" for something retrying cannot fix.
 */
export const PAYLOAD_TOO_LARGE_CODE = "PAYLOAD_TOO_LARGE";

/**
 * Maps a failed response onto an ApiError. A body that isn't the envelope (a proxy
 * error page, an empty 502) still produces a typed error rather than a parse crash.
 */
export async function apiErrorFromResponse(response: Response): Promise<ApiError> {
  const correlationId = response.headers.get("x-correlation-id");

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  const parsed = errorEnvelopeSchema.safeParse(payload);
  if (!parsed.success) {
    return new ApiError({
      code: response.status === 413 ? PAYLOAD_TOO_LARGE_CODE : UNEXPECTED_RESPONSE_CODE,
      // Debug text only — lib/error-message.ts swaps this code for i18n copy
      // before anything reaches the user.
      message: `Unexpected ${response.status} response`,
      status: response.status,
      correlationId,
    });
  }

  const { error } = parsed.data;
  return new ApiError({
    code: error.code,
    message: error.message,
    status: response.status,
    correlationId: error.correlationId ?? correlationId,
    details: error.details,
  });
}
