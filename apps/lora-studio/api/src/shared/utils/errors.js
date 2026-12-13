// Domain-shaped failures. Inner rings raise these; the errors aspect is the single
// place that turns one into an HTTP response (apps/lora-studio/api/CLAUDE.md "Errors").

export class AppError extends Error {
  /**
   * @param {string} code SCREAMING_SNAKE_CASE, stable, named in domain terms.
   * @param {string} message Human-readable and safe to show a user.
   * @param {{ statusCode?: number, details?: Array<{ field: string, message: string }> }} [options]
   */
  constructor(code, message, { statusCode = 400, details } = {}) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export const unauthorized = (code, message) =>
  new AppError(code, message, { statusCode: 401 });

export const notFound = (code, message) => new AppError(code, message, { statusCode: 404 });

export const badRequest = (code, message, details) =>
  new AppError(code, message, { statusCode: 400, details });

export const conflict = (code, message) => new AppError(code, message, { statusCode: 409 });

export const tooManyRequests = (code, message, details) =>
  new AppError(code, message, { statusCode: 429, details });

// Reserved for a failure that originates from an upstream integration (Gemini, Blob,
// RunPod) responding badly rather than the caller's request being wrong
// (apps/lora-studio/api/CLAUDE.md "Integrations" — an unclear or malformed upstream result is
// never treated as success, and is routed back to the caller in domain terms).
export const badGateway = (code, message) => new AppError(code, message, { statusCode: 502 });
