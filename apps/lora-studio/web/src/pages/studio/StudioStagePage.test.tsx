import { act, render, screen, waitFor } from "@testing-library/react";
import { RouterProvider, createMemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ConfirmProvider } from "@/components/molecules/ConfirmDialog";
import { screenPath } from "@/lib/routes";
import { getWorkflow } from "@/services/workflows";
import type { WorkflowDetail } from "@/services/workflows";

import { LegacyStepRedirect } from "./LegacyStepRedirect";
import { StudioStagePage } from "./StudioStagePage";

vi.mock("@/services/workflows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/workflows")>()),
  getWorkflow: vi.fn(),
}));

// Each stage screen is exercised by its own suite; here a stand-in per stage proves
// which one the address chose.
vi.mock("@/components/organisms/studio/SubjectStage", () => ({
  SubjectStage: () => <p>subject screen</p>,
}));
vi.mock("@/components/organisms/studio/DatasetStage", () => ({
  DatasetStage: () => <p>dataset screen</p>,
}));
vi.mock("@/components/organisms/studio/TrainStage", () => ({
  TrainStage: () => <p>train screen</p>,
}));
vi.mock("@/components/organisms/studio/PublishStage", () => ({
  PublishStage: () => <p>publish screen</p>,
}));

const getWorkflowMock = vi.mocked(getWorkflow);

function lora(currentStep: string, sourceMode: "dataset_expand" | "upload_dataset" = "dataset_expand") {
  return {
    id: "wf-1",
    name: "Ava",
    triggerWord: null,
    type: "character",
    family: "sdxl",
    sourceMode,
    currentStep,
    description: null,
    createdAt: "2026-10-20T09:00:00.000Z",
    updatedAt: "2026-10-24T09:00:00.000Z",
    references: [],
    plan: null,
    itemSummary: { total: 0, captioned: 0, byStatus: {} },
  } as unknown as WorkflowDetail;
}

function renderAt(path: string) {
  const router = createMemoryRouter(
    [
      { path: screenPath("new-lora"), element: <p>new LoRA</p> },
      { path: screenPath("studio-subject"), handle: { stage: "subject" }, element: <StudioStagePage /> },
      { path: screenPath("studio-dataset"), handle: { stage: "dataset" }, element: <StudioStagePage /> },
      { path: screenPath("studio-train"), handle: { stage: "train" }, element: <StudioStagePage /> },
      { path: screenPath("studio-test"), handle: { segment: "preview" }, element: <LegacyStepRedirect /> },
      { path: screenPath("studio-publish"), handle: { stage: "publish" }, element: <StudioStagePage /> },
      { path: screenPath("wizard-start"), handle: { segment: "start" }, element: <LegacyStepRedirect /> },
      { path: screenPath("wizard-model"), handle: { segment: "model" }, element: <LegacyStepRedirect /> },
      { path: screenPath("wizard-captions"), handle: { segment: "captions" }, element: <LegacyStepRedirect /> },
      { path: screenPath("wizard-preview"), handle: { segment: "preview" }, element: <LegacyStepRedirect /> },
    ],
    { initialEntries: [path] },
  );
  render(
    <ConfirmProvider>
      <RouterProvider router={router} />
    </ConfirmProvider>,
  );
  return router;
}

beforeEach(() => vi.clearAllMocks());

describe("a studio stage", () => {
  it("shows each stage's own screen", async () => {
    getWorkflowMock.mockResolvedValue(lora("deliver"));
    renderAt("/w/wf-1/publish");
    expect(await screen.findByText("publish screen")).toBeTruthy();
  });

  it("shows Subject as one screen whichever of its steps is asked for", async () => {
    getWorkflowMock.mockResolvedValue(lora("captions"));
    renderAt("/w/wf-1/subject?step=model");
    expect(await screen.findByText("subject screen")).toBeTruthy();
    expect(screen.queryByText(/board:/)).toBe(null);
  });

  it("shows Train for a LoRA that has reached it", async () => {
    getWorkflowMock.mockResolvedValue(lora("targets"));
    renderAt("/w/wf-1/train");
    expect(await screen.findByText("train screen")).toBeTruthy();
  });

  it("shows Dataset as one screen for either source", async () => {
    getWorkflowMock.mockResolvedValue(lora("trigger", "upload_dataset"));
    renderAt("/w/wf-1/dataset?step=captions");
    expect(await screen.findByText("dataset screen")).toBeTruthy();
    expect(screen.queryByText(/board:/)).toBe(null);
  });

  it("moving to another LoRA draws that LoRA's stored copy at once, never the one left behind", async () => {
    getWorkflowMock.mockResolvedValueOnce({ ...lora("targets"), id: "wf-2", name: "Bea" });
    const router = renderAt("/w/wf-2/train");
    expect(await screen.findByText("train screen")).toBeTruthy();

    getWorkflowMock.mockResolvedValueOnce(lora("targets"));
    await act(() => router.navigate("/w/wf-1/train"));
    await waitFor(() => expect(screen.getAllByRole("textbox", { name: "LoRA name" })[0]).toHaveProperty("value", "Ava"));

    // This fetch never answers, so what draws is the stored copy.
    getWorkflowMock.mockReturnValueOnce(new Promise(() => {}));
    await act(() => router.navigate("/w/wf-2/train"));
    expect(screen.getByText("train screen")).toBeTruthy();
    expect(screen.getAllByRole("textbox", { name: "LoRA name" })[0]).toHaveProperty("value", "Bea");
  });

  it("draws one stepper only: the stage rail", async () => {
    getWorkflowMock.mockResolvedValue(lora("deliver"));
    renderAt("/w/wf-1/publish");
    await screen.findByText("publish screen");
    expect(screen.getAllByRole("navigation", { name: "Stages" })).toHaveLength(1);
  });
});

describe("old step addresses", () => {
  it("land on the step's stage with the step carried over", async () => {
    getWorkflowMock.mockResolvedValue(lora("captions"));
    const router = renderAt("/w/wf-1/model");
    await waitFor(() => expect(router.state.location.pathname).toBe("/w/wf-1/subject"));
    expect(router.state.location.search).toBe("?step=model");
    expect(await screen.findByText("subject screen")).toBeTruthy();
  });

  it("send a board's Next on to the following step's stage", async () => {
    getWorkflowMock.mockResolvedValue(lora("preview"));
    const router = renderAt("/w/wf-1/preview");
    await waitFor(() => expect(router.state.location.pathname).toBe("/w/wf-1/train"));
    expect(await screen.findByText("train screen")).toBeTruthy();
  });

  it("send the retired Review stage's address to Train, where review now happens", async () => {
    getWorkflowMock.mockResolvedValue(lora("preview"));
    const router = renderAt("/w/wf-1/test");
    await waitFor(() => expect(router.state.location.pathname).toBe("/w/wf-1/train"));
    expect(await screen.findByText("train screen")).toBeTruthy();
  });

  it("send the old new-workflow address to the new-LoRA screen", async () => {
    const router = renderAt("/w/new/start");
    await waitFor(() => expect(router.state.location.pathname).toBe("/w/new/subject"));
    expect(screen.getByText("new LoRA")).toBeTruthy();
  });
});
