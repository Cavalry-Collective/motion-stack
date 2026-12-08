import { describe, expect, it } from "vitest";

import { draftFromCheckpoint, isCheckpointDraftDirty, slugFromDisplay } from "./checkpoints-model";

describe("slugFromDisplay: the id a checkpoint's name suggests", () => {
  it("lower-cases the name and joins its words with single dashes", () => {
    expect(slugFromDisplay("SDXL 1.0 Base")).toBe("sdxl-1.0-base");
    expect(slugFromDisplay("Juggernaut  XL /  v9")).toBe("juggernaut-xl-v9");
  });

  it("drops accents and keeps dots, dashes and underscores the id rule allows", () => {
    expect(slugFromDisplay("Café Réaliste")).toBe("cafe-realiste");
    expect(slugFromDisplay("flux_1-krea.dev")).toBe("flux_1-krea.dev");
  });

  it("starts with a letter or digit and ends without a dash", () => {
    expect(slugFromDisplay("  -- Example (v6) --  ")).toBe("example-v6");
  });

  it("is empty when the name has nothing usable", () => {
    expect(slugFromDisplay("")).toBe("");
    expect(slugFromDisplay("模型")).toBe("");
  });

  it("stops at the id rule's 64 characters", () => {
    expect(slugFromDisplay("a".repeat(80))).toHaveLength(64);
  });
});

describe("isCheckpointDraftDirty: whether closing would lose typing", () => {
  it("is clean as opened and dirty once any field differs", () => {
    const initial = draftFromCheckpoint(null);
    expect(isCheckpointDraftDirty(initial, initial)).toBe(false);
    expect(isCheckpointDraftDirty({ ...initial, display: "x" }, initial)).toBe(true);
    expect(isCheckpointDraftDirty({ ...initial, base: true }, initial)).toBe(true);
  });
});
