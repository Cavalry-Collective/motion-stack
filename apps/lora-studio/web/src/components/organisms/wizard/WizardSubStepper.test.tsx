import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderRouted as render } from "@/test-utils";

import { WizardSubStepper } from "./WizardSubStepper";
import type { WizardProgress } from "./wizard-model";

const at = (currentStep: string, sourceMode: WizardProgress["sourceMode"]): WizardProgress => ({
  currentStep,
  sourceMode,
});

describe("WizardSubStepper", () => {
  it("renders the dataset_expand rail and marks the finished steps", () => {
    render(
      <WizardSubStepper
        workflowId="wf-1"
        tab="dataset"
        segment="references"
        sourceMode="dataset_expand"
        progress={at("references", "dataset_expand")}
      />,
    );

    expect(screen.getByRole("link", { name: /references/i }).getAttribute("aria-current")).toBe(
      "step",
    );
    expect(screen.queryByRole("link", { name: /Source/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /^Upload$/ })).toBeNull();
  });

  it("swaps in the upload_dataset rail (Upload → Captions → Trigger)", () => {
    render(
      <WizardSubStepper
        workflowId="wf-1"
        tab="dataset"
        segment="upload"
        sourceMode="upload_dataset"
        progress={at("upload", "upload_dataset")}
      />,
    );

    expect(screen.getByRole("link", { name: /Upload/ }).getAttribute("aria-current")).toBe("step");
    expect(screen.queryByRole("link", { name: /references/i })).toBeNull();
  });

  it("shows Targets alone under the Train tab — Runs is retired into its table", () => {
    render(
      <WizardSubStepper
        workflowId="wf-1"
        tab="train"
        segment="targets"
        sourceMode="dataset_expand"
        progress={at("targets", "dataset_expand")}
      />,
    );

    expect(screen.getByRole("link", { name: /Targets/ }).getAttribute("aria-current")).toBe("step");
    expect(screen.queryByRole("link", { name: /Runs/ })).toBeNull();
  });

  it("keeps a completed sub-step's tick when you return to it later", () => {
    // Viewing References, but the workflow has already finished the Dataset tab.
    render(
      <WizardSubStepper
        workflowId="wf-1"
        tab="dataset"
        segment="references"
        sourceMode="dataset_expand"
        progress={at("targets", "dataset_expand")}
      />,
    );

    for (const name of [/references/i, /Generate dataset/, /Caption/, /Trigger/]) {
      expect(screen.getByRole("link", { name }).textContent).toContain("✓");
    }
  });

  it("does not link a sub-step the workflow has not reached", () => {
    render(
      <WizardSubStepper
        workflowId="wf-1"
        tab="dataset"
        segment="references"
        sourceMode="dataset_expand"
        progress={at("references", "dataset_expand")}
      />,
    );

    expect(screen.queryByRole("link", { name: /Caption/ })).toBeNull();
    expect(screen.getByText("Generate dataset")).toBeTruthy();
  });

  it("highlights Generate dataset while image review is open", () => {
    render(
      <WizardSubStepper
        workflowId="wf-1"
        tab="dataset"
        segment="review"
        sourceMode="dataset_expand"
        progress={at("review", "dataset_expand")}
      />,
    );

    expect(screen.getByRole("link", { name: /Generate dataset/ }).getAttribute("aria-current")).toBe(
      "step",
    );
    expect(screen.queryByRole("link", { name: /Review images/ })).toBeNull();
  });

  it("opens a finished Generate dataset on image review, not back on the plan form", () => {
    render(
      <WizardSubStepper
        workflowId="wf-1"
        tab="dataset"
        segment="captions"
        sourceMode="dataset_expand"
        progress={at("captions", "dataset_expand")}
      />,
    );

    expect(screen.getByRole("link", { name: /Generate dataset/ }).getAttribute("href")).toBe(
      "/w/wf-1/review",
    );
  });

  it("keeps the plan form as the target while Generate dataset is still the current step", () => {
    render(
      <WizardSubStepper
        workflowId="wf-1"
        tab="dataset"
        segment="references"
        sourceMode="dataset_expand"
        progress={at("review", "dataset_expand")}
      />,
    );

    expect(screen.getByRole("link", { name: /Generate dataset/ }).getAttribute("href")).toBe(
      "/w/wf-1/plan",
    );
  });

  it("links each reachable sub-step through the route registry", () => {
    render(
      <WizardSubStepper
        workflowId="wf-1"
        tab="dataset"
        segment="plan"
        sourceMode="dataset_expand"
        progress={at("plan", "dataset_expand")}
      />,
    );

    expect(screen.getByRole("link", { name: /references/i }).getAttribute("href")).toBe(
      "/w/wf-1/references",
    );
  });
});
