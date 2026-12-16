import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderRouted as render } from "@/test-utils";

import { StageRail } from "./StageRail";
import type { StageSummaryInput } from "./stage-model";

function lora(overrides: Partial<StageSummaryInput> = {}): StageSummaryInput {
  return {
    currentStep: "plan",
    sourceMode: "dataset_expand",
    family: "sdxl",
    references: [{}, {}, {}],
    plan: null,
    itemSummary: { total: 0, captioned: 0, byStatus: {} },
    ...overrides,
  };
}

describe("StageRail", () => {
  it("lists the four stages and marks the one on screen", () => {
    render(<StageRail workflowId="wf-1" current="dataset" workflow={lora()} />);

    const nav = screen.getByRole("navigation", { name: "Stages" });
    expect(within(nav).getByText("Subject")).toBeTruthy();
    expect(within(nav).getByText("Publish")).toBeTruthy();
    expect(within(nav).getByRole("link", { name: /Dataset/ }).getAttribute("aria-current")).toBe("step");
  });

  it("links the stages the LoRA has reached and leaves the rest unlinked", () => {
    render(<StageRail workflowId="wf-1" current="dataset" workflow={lora()} />);

    expect(screen.getByRole("link", { name: /Subject/ }).getAttribute("href")).toBe("/w/wf-1/subject");
    expect(screen.queryByRole("link", { name: /Train/ })).toBe(null);
    // Done and not-reached are said aloud, not left to the dot's colour.
    expect(screen.getByRole("link", { name: /^Subject\s*, done/ })).toBeTruthy();
    const unreached = screen.getAllByText(", not reached yet").map((note) => note.closest("li")?.textContent ?? "");
    expect(unreached.map((text) => text.replace(/^\d/, "").split(",")[0])).toEqual(["Train", "Review", "Publish"]);
  });

  it("marks finished stages done in words, with no progress dots or count", () => {
    render(
      <StageRail
        workflowId="wf-1"
        current="dataset"
        workflow={lora({ currentStep: "captions", itemSummary: { total: 24, captioned: 24, byStatus: {} } })}
      />,
    );

    // No status line under a stage's name, and no dots or "N of M stages done" summary.
    expect(screen.queryByText("3 references · SDXL")).toBeNull();
    expect(screen.queryByText(/stages done/)).toBeNull();
    expect(document.querySelectorAll("[data-stage-dot]")).toHaveLength(0);
    expect(screen.getByRole("link", { name: /^Subject\s*, done/ })).toBeTruthy();
  });

  it("says Publish is done once a site has its link", () => {
    render(
      <StageRail
        workflowId="wf-1"
        current="publish"
        workflow={lora({ currentStep: "deliver", trained: true, publishedOn: ["civitai", "tensorart"] })}
      />,
    );

    expect(screen.getByRole("link", { name: /^Publish\s*, done/ }).getAttribute("aria-current")).toBe("step");
  });

  it("still names the stages while the LoRA is loading, with nothing linked", () => {
    render(<StageRail workflowId="wf-1" current="train" workflow={null} />);

    expect(screen.getByText("Train")).toBeTruthy();
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(["Your LoRAs"]);
    expect(screen.queryByText("Not started")).toBe(null);
  });
});
