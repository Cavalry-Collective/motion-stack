import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { ApiError, NETWORK_ERROR_CODE, REQUEST_TIMEOUT_CODE } from "./api-error";
import { READ_TIMEOUT_MS, apiRequest, apiUpload } from "./http";
import { redirectToLogin } from "./session-expiry";

vi.mock("./session-expiry", () => ({ redirectToLogin: vi.fn() }));

const schema = z.object({ status: z.string() });

function respondWith(body: unknown, init: ResponseInit = {}) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), init));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** A server that never answers: the request only ends when its signal aborts. */
function neverAnswer() {
  const fetchMock = vi.fn(
    (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("apiRequest", () => {
  it("calls the /api proxy on the frontend origin and parses the response", async () => {
    const fetchMock = respondWith({ status: "signed-in" }, { status: 200 });

    await expect(
      apiRequest("/auth/login", { method: "POST", body: { password: "x" }, schema }),
    ).resolves.toEqual({ status: "signed-in" });

    const [url, options] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/auth/login");
    expect(options.credentials).toBe("same-origin");
    expect(options.body).toBe(JSON.stringify({ password: "x" }));
  });

  it("maps the backend error envelope onto a typed ApiError", async () => {
    respondWith(
      {
        error: {
          code: "INVALID_PASSWORD",
          message: "That password didn't work. Try again.",
          correlationId: "corr-1",
        },
      },
      { status: 401 },
    );

    const failure = await apiRequest("/auth/login", { method: "POST", schema }).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({
      code: "INVALID_PASSWORD",
      status: 401,
      correlationId: "corr-1",
      message: "That password didn't work. Try again.",
    });
  });

  it("keeps a failure typed when the body is not the error envelope", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html>gateway error</html>", { status: 502 })),
    );

    const failure = await apiRequest("/workflows", { schema }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).code).toBe("UNEXPECTED_RESPONSE");
  });

  it("sends an expired session to login exactly once, and still throws", async () => {
    respondWith(
      { error: { code: "NOT_AUTHENTICATED", message: "Sign in to continue." } },
      { status: 401 },
    );

    await expect(apiRequest("/workflows", { schema })).rejects.toBeInstanceOf(ApiError);
    expect(redirectToLogin).toHaveBeenCalledTimes(1);
  });

  it("does not treat an ordinary 401 as a session expiry", async () => {
    respondWith(
      { error: { code: "INVALID_PASSWORD", message: "That password didn't work. Try again." } },
      { status: 401 },
    );

    await expect(apiRequest("/auth/login", { method: "POST", schema })).rejects.toBeInstanceOf(
      ApiError,
    );
    expect(redirectToLogin).not.toHaveBeenCalled();
  });

  it("turns an unreachable server into a typed error, not a raw fetch rejection", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );

    const failure = await apiRequest("/workflows", { schema }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).code).toBe(NETWORK_ERROR_CODE);
  });

  it("surfaces a contract break as a validation failure rather than undefined fields", async () => {
    respondWith({ unexpected: true }, { status: 200 });

    await expect(apiRequest("/workflows", { schema })).rejects.toBeInstanceOf(z.ZodError);
  });

  describe("when the server never answers", () => {
    it("gives up on a read after the read deadline with a typed timeout", async () => {
      vi.useFakeTimers();
      neverAnswer();

      const failure = apiRequest("/workflows", { schema }).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS - 1);
      let settled = false;
      void failure.then(() => (settled = true));
      await Promise.resolve();
      expect(settled).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      expect(await failure).toMatchObject({ code: REQUEST_TIMEOUT_CODE });
    });

    it("leaves a write without a deadline unless the caller sets one", async () => {
      vi.useFakeTimers();
      neverAnswer();

      let settled = false;
      void apiRequest("/workflows/1/train", { method: "POST" }).catch(() => (settled = true));
      await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS * 10);
      expect(settled).toBe(false);

      const bounded = apiRequest("/workflows/1", { method: "PATCH", timeoutMs: 20_000 }).catch(
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(20_000);
      expect(await bounded).toMatchObject({ code: REQUEST_TIMEOUT_CODE });
    });

    it("applies a caller's deadline to an upload", async () => {
      vi.useFakeTimers();
      neverAnswer();

      const failure = apiUpload("/workflows/1/references", {
        formData: new FormData(),
        schema,
        timeoutMs: 60_000,
      }).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await failure).toMatchObject({ code: REQUEST_TIMEOUT_CODE });
    });

    it("still reports the caller's own cancel as an abort, not a timeout", async () => {
      neverAnswer();
      const controller = new AbortController();

      const failure = apiRequest("/workflows", { schema, signal: controller.signal }).catch(
        (error: unknown) => error,
      );
      controller.abort();

      expect(await failure).toMatchObject({ name: "AbortError" });
    });
  });
});
