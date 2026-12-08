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

  it("says what each stage holds, from the data it already has", () => {
    render(
      <StageRail
        workflowId="wf-1"
        current="dataset"
        workflow={lora({ currentStep: "captions", itemSummary: { total: 24, captioned: 24, byStatus: {} } })}
      />,
    );

    expect(screen.getByText("3 references · SDXL")).toBeTruthy();
    expect(screen.getByText("24 images · captioned")).toBeTruthy();
    expect(screen.getAllByText("Not started")).toHaveLength(3);
    // Each finished stage fills a dot, counted in words beside them.
    expect(screen.getByText("1 of 5 stages done")).toBeTruthy();
    expect(document.querySelectorAll('[data-stage-dot="done"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-stage-dot="current"]')).toHaveLength(1);
  });

  it("says Publish is done, and where the LoRA is live, once a site has its link", () => {
    render(
      <StageRail
        workflowId="wf-1"
        current="publish"
        workflow={lora({ currentStep: "deliver", trained: true, publishedOn: ["civitai", "tensorart"] })}
      />,
    );

    expect(screen.getByText("Live on civitai and tensor.art")).toBeTruthy();
    expect(screen.getByRole("link", { name: /^Publish\s*, done/ }).getAttribute("aria-current")).toBe("step");
    expect(screen.getByText("5 of 5 stages done")).toBeTruthy();
  });

  it("still names the stages while the LoRA is loading, with nothing linked", () => {
    render(<StageRail workflowId="wf-1" current="train" workflow={null} />);

    expect(screen.getByText("Train")).toBeTruthy();
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(["Your LoRAs"]);
    expect(screen.queryByText("Not started")).toBe(null);
  });
});
