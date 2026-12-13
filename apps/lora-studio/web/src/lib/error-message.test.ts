import { afterEach, describe, expect, it } from "vitest";

import { setLocale } from "@/i18n";
import { cn } from "@/i18n/cn";
import { en } from "@/i18n/en";
import { ApiError, PAYLOAD_TOO_LARGE_CODE, REQUEST_TIMEOUT_CODE } from "@/services/api-error";

import { errorMessage, workerFailureMessage } from "./error-message";

afterEach(() => setLocale("en"));

describe("errorMessage", () => {
  it("shows the backend's own message for a client error it wrote to be read", () => {
    const error = new ApiError({
      code: "VALIDATION_FAILED",
      message: "That link is not a Civitai model page.",
      status: 400,
    });
    expect(errorMessage(error, "error.unexpected")).toBe("That link is not a Civitai model page.");
  });

  it("uses the caller's copy for a schema rejection, whose message names no field", () => {
    const error = new ApiError({
      code: "VALIDATION_FAILED",
      message: "The request was not valid.",
      status: 400,
      details: [{ field: "next", message: "String must contain at least 8 character(s)" }],
    });
    expect(errorMessage(error, "error.unexpected")).toBe(en["error.unexpected"]);
  });

  it("uses the caller's copy for a server failure, never its generic or raw provider text", () => {
    const internal = new ApiError({ code: "INTERNAL_ERROR", message: "Something went wrong.", status: 500 });
    const provider = new ApiError({
      code: "ITEM_SUBMIT_FAILED",
      message: "The generation job could not be submitted: fetch failed",
      status: 502,
    });
    expect(errorMessage(internal, "dataset.save_error")).toBe(en["dataset.save_error"]);
    expect(errorMessage(provider, "dataset.save_error")).toBe(en["dataset.save_error"]);
  });

  it("gives every RunPod outage one wording, whatever the provider said", () => {
    const unreachable = new ApiError({
      code: "RUNPOD_UNREACHABLE",
      message: "RunPod could not be reached: fetch failed",
      status: 502,
    });
    expect(errorMessage(unreachable, "error.unexpected")).toBe(en["error.runpod_unreachable"]);
  });

  it("says an incomplete planner answer in plain words, never naming a slot or field", () => {
    const incomplete = new ApiError({
      code: "PLANNER_INVALID_RESPONSE",
      message: "The planner did not provide an edit instruction for S01.",
      status: 400,
    });
    expect(errorMessage(incomplete, "dataset.write_error")).toBe(en["error.planner_incomplete"]);
  });

  it("says a locked sign-in in the chosen language", () => {
    const locked = new ApiError({ code: "SIGN_IN_LOCKED", message: "Too many attempts. Try again in 2 minutes.", status: 429 });
    setLocale("cn");
    expect(errorMessage(locked, "error.unexpected")).toBe(cn["login.locked"]);
  });

  it("says a pool that cannot take work is fixed in Settings, not by trying again", () => {
    for (const [code, status] of [["RUNPOD_POOL_DISABLED", 409], ["RUNPOD_SUBMIT_REFUSED", 502]] as const) {
      const refused = new ApiError({ code, message: "RunPod refused the job (409).", status });
      expect(errorMessage(refused, "dataset.save_error")).toBe(en["error.pool_disabled"]);
    }
  });

  it("points a missing service key at Settings", () => {
    const missing = new ApiError({ code: "GEMINI_NOT_CONFIGURED", message: "No Gemini API key…", status: 502 });
    expect(errorMessage(missing, "error.unexpected")).toBe(en["error.service_not_configured"]);
  });

  it("says a request that ran out of time is slow, not failed", () => {
    const slow = new ApiError({ code: REQUEST_TIMEOUT_CODE, message: "debug only", status: 0 });
    expect(errorMessage(slow, "error.unexpected")).toBe(en["error.timeout"]);
  });

  it("shows a known server error in the chosen language", () => {
    setLocale("cn");
    const wrongPassword = new ApiError({
      code: "INVALID_PASSWORD",
      message: "That password didn't work. Try again.",
      status: 401,
    });
    expect(errorMessage(wrongPassword, "error.unexpected")).toBe(cn["login.invalid_password"]);
  });

  it("never shows the service-layer debug text for an unparseable response", () => {
    const error = new ApiError({
      code: "UNEXPECTED_RESPONSE",
      message: "Unexpected 502 response",
      status: 502,
    });
    expect(errorMessage(error, "error.unexpected")).toBe(en["error.unexpected"]);
  });

  it("maps a network failure to the offline copy", () => {
    const error = new ApiError({
      code: "NETWORK_UNAVAILABLE",
      message: "debug only",
      status: 0,
    });
    expect(errorMessage(error, "error.unexpected")).toBe(en["error.offline"]);
  });

  it("falls back to the caller's key for a non-ApiError", () => {
    expect(errorMessage(new Error("boom"), "error.unexpected")).toBe(en["error.unexpected"]);
  });

  it("names an oversize payload the host refused, instead of offering a pointless retry", () => {
    // The deployed backend's serverless host rejects a large body with a plain-text page,
    // so no envelope is parsed and the status is all there is to go on.
    const refused = new ApiError({
      code: PAYLOAD_TOO_LARGE_CODE,
      message: "Unexpected 413 response",
      status: 413,
    });

    expect(errorMessage(refused, "upload.upload_error")).toBe(en["error.too_large"]);
  });
});

describe("workerFailureMessage", () => {
  it("names running out of GPU memory, with the next step for the kind of work", () => {
    const line = "inference_failed: RuntimeError: CUDA out of memory. Tried to allocate 2.00 GiB";
    expect(workerFailureMessage(line, "training")).toBe(
      "The GPU ran out of memory. Train again; if it fails twice, lower the resolution in Training parameters.",
    );
    expect(workerFailureMessage(line, "job")).toBe(en["failure.job_out_of_memory"]);
  });

  it("says the service lost the request when the worker never returned a result", () => {
    expect(workerFailureMessage("invalid_output: The worker returned no output pathname", "image")).toBe(
      en["failure.image_lost"],
    );
    expect(workerFailureMessage("runpod_failed: job timed out", "job")).toBe(en["failure.job_lost"]);
  });

  it("falls back to a plain sentence for anything else, including no stored line", () => {
    expect(workerFailureMessage("worker_error: KeyError 'latents'", "training")).toBe(
      en["failure.training_other"],
    );
    expect(workerFailureMessage(null, "image")).toBe(en["failure.image_other"]);
  });
});
