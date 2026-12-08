import { describe, expect, it, vi } from "vitest";

import { cachedResource } from "./cached-resource";

describe("cachedResource", () => {
  it("fetches once and serves every later read from the cache", async () => {
    const fetch = vi.fn(async () => "settings");
    const resource = cachedResource(fetch);

    expect(await resource.get()).toBe("settings");
    expect(await resource.get()).toBe("settings");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("shares one request between readers that ask before it lands", async () => {
    let release: (value: string) => void = () => undefined;
    const fetch = vi.fn(() => new Promise<string>((resolve) => {
      release = resolve;
    }));
    const resource = cachedResource(fetch);

    const both = Promise.all([resource.get(), resource.get()]);
    release("settings");

    expect(await both).toEqual(["settings", "settings"]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does not cache a failure, so the next reader retries", async () => {
    const fetch = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce("settings");
    const resource = cachedResource(fetch);

    await expect(resource.get()).rejects.toThrow("offline");
    expect(await resource.get()).toBe("settings");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("serves a value a mutation seeded without fetching", async () => {
    const fetch = vi.fn(async () => "stale");
    const resource = cachedResource(fetch);

    resource.set("saved");

    expect(await resource.get()).toBe("saved");
    expect(fetch).not.toHaveBeenCalled();
  });
});
