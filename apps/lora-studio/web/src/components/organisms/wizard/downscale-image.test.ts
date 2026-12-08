import { describe, expect, it } from "vitest";

import { MAX_UPLOAD_DIMENSION, scaledSize } from "./downscale-image";

describe("scaledSize", () => {
  it("leaves an image that already fits alone, rather than re-encoding it", () => {
    expect(scaledSize(1024, 1024)).toBeNull();
    expect(scaledSize(MAX_UPLOAD_DIMENSION, 1200)).toBeNull();
  });

  it("brings the longest side to the ceiling and keeps the aspect ratio", () => {
    // A 12 MP phone photo — the case the platform's request-body limit rejects whole.
    expect(scaledSize(4032, 3024)).toEqual({ width: 2048, height: 1536 });
    // Portrait: the ceiling applies to whichever side is longer, not to the width.
    expect(scaledSize(3024, 4032)).toEqual({ width: 1536, height: 2048 });
  });

  it("treats a zero-sized image as nothing to do, not as a division by zero", () => {
    expect(scaledSize(0, 0)).toBeNull();
  });
});
