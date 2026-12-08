import { afterEach, describe, expect, it } from "vitest";

import { setLocale, tCount } from "./index";

afterEach(() => setLocale("en"));

describe("tCount", () => {
  it("uses the singular for one and the plural for every other count", () => {
    expect(tCount("upload.image_count", 1)).toBe("1 image");
    expect(tCount("upload.image_count", 0)).toBe("0 images");
    expect(tCount("upload.image_count", 12)).toBe("12 images");
  });

  it("fills the sentence's other placeholders alongside the count", () => {
    expect(tCount("workers.pool_summary", 1, { queue: 3 })).toBe("· 1 worker · queue 3");
  });

  it("follows the chosen language", () => {
    setLocale("cn");
    expect(tCount("upload.image_count", 1)).toBe("1 张图片");
  });
});
