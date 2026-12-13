import { describe, expect, it } from "vitest";

import { routes, safeReturnTo, segmentForWorkflowStep, settingsSectionFrom, studioStageFrom } from "./routes";

describe("settings sections in the URL", () => {
  it("leaves the default section out of the href, so /settings stays the plain link", () => {
    expect(routes.settings()).toBe("/settings");
    expect(routes.settings("generate")).toBe("/settings");
  });

  it("names every other section in the query", () => {
    expect(routes.settings("coverage-axes")).toBe("/settings?section=coverage-axes");
    expect(routes.settings("workers")).toBe("/settings?section=workers");
  });

  it("carries the type and family tabs, so a link lands on the same tab", () => {
    expect(routes.settings("captions", { type: "pose", family: "flux" })).toBe(
      "/settings?section=captions&type=pose&family=flux",
    );
    expect(routes.settings("generate", { type: "object" })).toBe("/settings?type=object");
  });

  it("round-trips a section through its own href", () => {
    const href = routes.settings("access");
    const section = new URL(href, "http://localhost").searchParams.get("section");
    expect(settingsSectionFrom(section)).toBe("access");
  });

  it.each([
    ["plan", "generate"],
    ["trigger", "generate"],
    ["prompts", "generate"],
    ["axes", "coverage-axes"],
    ["defaults", "coverage-axes"],
    ["expand", "coverage-axes"],
    ["tokens", "connections"],
    ["password", "access"],
  ])("maps the old section %s to %s, so old bookmarks still land", (legacy, current) => {
    expect(settingsSectionFrom(legacy)).toBe(current);
  });

  it.each(["endpoints", "", null, undefined, "../etc"])(
    "falls back to the first section for %s rather than rendering nothing",
    (candidate) => {
      expect(settingsSectionFrom(candidate)).toBe("generate");
    },
  );
});

describe("safeReturnTo", () => {
  it("keeps a same-origin path", () => {
    expect(safeReturnTo("/w/abc/plan")).toBe("/w/abc/plan");
  });

  it.each(["https://evil.example/steal", "//evil.example/steal", "/\\evil.example/steal", "javascript:alert(1)", undefined])(
    "refuses %s and falls back to the workflows table",
    (candidate) => {
      expect(safeReturnTo(candidate)).toBe(routes.workflows());
    },
  );

  it("never sends the user back to login, which would loop", () => {
    expect(safeReturnTo("/login?next=%2Fsettings")).toBe(routes.workflows());
  });
});

describe("studioStageFrom", () => {
  it("reads a studio stage address back into its LoRA and stage", () => {
    expect(studioStageFrom(routes.studioStage("abc-123", "publish"))).toEqual({ workflowId: "abc-123", stage: "publish" });
  });

  it.each(["https://evil.example/w/abc/publish", "//evil.example", "/w/abc/plan", "/w/new/subject", "/settings", null])(
    "reads %s as no studio page",
    (candidate) => {
      expect(studioStageFrom(candidate)).toBe(null);
    },
  );
});

describe("segmentForWorkflowStep", () => {
  it("sends a workflow left on the retired `runs` step to Targets", () => {
    expect(segmentForWorkflowStep("runs")).toBe("targets");
  });

  it("passes a step whose name is already a segment straight through", () => {
    expect(segmentForWorkflowStep("captions")).toBe("captions");
  });

  it("falls back to the first step for a step it doesn't know", () => {
    expect(segmentForWorkflowStep("something-new")).toBe("start");
  });
});
