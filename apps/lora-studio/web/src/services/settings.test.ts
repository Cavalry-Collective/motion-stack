import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "./api-error";
import { changePassword, getSettings, testToken, updateSettings, updateSettingsDefaults } from "./settings";

const SETTINGS_ROW = {
  tokens: {
    runpod: { present: true, last4: "9c41" },
    civitai: { present: true, last4: "9bxx" },
    tensorart: { present: false, last4: null },
    gemini: { present: true, last4: "xxxx" },
  },
  endpoints: {
    qwen_edit: { value: "ep-qwen", source: "settings" },
    lora_train: { value: "ep-train", source: "settings" },
    preview: { value: "ep-preview", source: "env" },
  },
  defaults: { edit_model: "qwen-image-edit-2511-fp8", planner_model: "gemini-2.5-pro" },
};

function respondWith(body: unknown, init: ResponseInit = {}) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), init));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const callOf = (fetchMock: ReturnType<typeof respondWith>, index = 0) =>
  fetchMock.mock.calls[index] as unknown as [string, RequestInit];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("getSettings", () => {
  it("parses masked tokens, endpoints and defaults", async () => {
    respondWith(SETTINGS_ROW);

    const settings = await getSettings();
    expect(settings.tokens.runpod).toEqual({ present: true, last4: "9c41" });
    expect(settings.endpoints.lora_train).toEqual({ value: "ep-train", source: "settings" });
    expect(settings.endpoints.preview).toEqual({ value: "ep-preview", source: "env" });
  });

  // The cache lives in the module, so each of these takes a fresh copy of it.
  const freshModule = async () => {
    vi.resetModules();
    return import("./settings");
  };

  it("fetches once however many screens ask for it", async () => {
    const fetchMock = respondWith(SETTINGS_ROW);
    const settings = await freshModule();

    await Promise.all([settings.getSettings(), settings.getSettings()]);
    await settings.getSettings();

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("serves what a save just returned, without going back for it", async () => {
    const saved = { ...SETTINGS_ROW, defaults: { edit_model: "qwen-image-edit-2511" } };
    const fetchMock = respondWith(saved);
    const settings = await freshModule();

    await settings.updateSettings({ defaults: { edit_model: "qwen-image-edit-2511" } });
    const read = await settings.getSettings();

    expect(read.defaults.edit_model).toBe("qwen-image-edit-2511");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("updateSettings", () => {
  it("PATCHes whichever sections were given, together in one call", async () => {
    const fetchMock = respondWith(SETTINGS_ROW);

    await updateSettings({ tokens: { civitai: "civ_live_new" }, endpoints: { preview: "ep-preview-2" } });

    const [url, options] = callOf(fetchMock);
    expect(url).toBe("/api/settings");
    expect(options.method).toBe("PATCH");
    expect(JSON.parse(options.body as string)).toEqual({
      tokens: { civitai: "civ_live_new" },
      endpoints: { preview: "ep-preview-2" },
    });
  });
});

describe("updateSettingsDefaults", () => {
  it("wraps the patch under `defaults`, for the wizard's Advanced disclosures", async () => {
    const fetchMock = respondWith(SETTINGS_ROW);

    await updateSettingsDefaults({ planner_model: "gemini-2.5-flash" });

    const [, options] = callOf(fetchMock);
    expect(JSON.parse(options.body as string)).toEqual({ defaults: { planner_model: "gemini-2.5-flash" } });
  });
});

describe("testToken", () => {
  it("POSTs to the named token's test route and parses the live result", async () => {
    const fetchMock = respondWith({ ok: true, detail: "3 endpoints reachable" });

    const result = await testToken("runpod");

    expect(callOf(fetchMock)[0]).toBe("/api/settings/tokens/runpod/test");
    expect(result).toEqual({ ok: true, detail: "3 endpoints reachable" });
  });

  it("still resolves (never throws) for a bad credential — the result just says so", async () => {
    respondWith({ ok: false, detail: "civitai answered HTTP 401." });

    const result = await testToken("civitai");
    expect(result.ok).toBe(false);
  });
});

describe("changePassword", () => {
  it("POSTs current/next and resolves with no body on success", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(changePassword({ current: "old-password", next: "new-password" })).resolves.toBeUndefined();

    const [url, options] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/settings/password");
    expect(JSON.parse(options.body as string)).toEqual({ current: "old-password", next: "new-password" });
  });

  it("maps a wrong current password onto a typed 401", async () => {
    respondWith({ error: { code: "INVALID_PASSWORD", message: "That password didn't work. Try again." } }, { status: 401 });

    const failure = await changePassword({ current: "wrong", next: "new-password" }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).code).toBe("INVALID_PASSWORD");
  });
});
