import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, useLocation } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Run, TrainingTarget } from "@/services/training";
import { updateWorkflow } from "@/services/workflows";
import type { Workflow, WorkflowDetail } from "@/services/workflows";
import { renderRouted as render } from "@/test-utils";

import { ReviewStage } from "./ReviewStage";

vi.mock("@/services/workflows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/workflows")>()),
  updateWorkflow: vi.fn(),
}));
vi.mock("./TestPanel", () => ({ TestPanel: () => <p>test panel</p> }));

const state = vi.hoisted(() => ({ targets: [] as unknown[], runs: [] as unknown[] }));
vi.mock("../wizard/use-targets", () => ({
  useTargets: () => ({ status: "ready", targets: state.targets, catalog: null, error: null, reload: vi.fn() }),
}));
vi.mock("../wizard/use-runs", () => ({
  useRuns: () => ({ status: "ready", runs: state.runs, error: null, reload: vi.fn() }),
}));

const target = { id: "target-1", family: "sdxl", checkpointId: "sdxl-1.0", checkpointDisplay: "SDXL 1.0 base" } as TrainingTarget;
const run = (status: Run["status"]) => ({ id: `run-${status}`, targetId: "target-1", status }) as Run;
const workflow = { id: "wf-1", name: "Ava", triggerWord: "ava_lora" } as unknown as WorkflowDetail;
const applyWorkflow = vi.fn();

function Address() {
  return <span data-testid="address">{useLocation().pathname}</span>;
}

function renderStage() {
  return render(
    <Routes>
      <Route path="*" element={<><ReviewStage workflow={workflow} applyWorkflow={applyWorkflow} /><Address /></>} />
    </Routes>,
    { route: "/w/wf-1/test" },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  state.targets = [target];
  state.runs = [];
  vi.mocked(updateWorkflow).mockImplementation(async (id, patch) => ({ id, ...patch }) as unknown as Workflow);
});

describe("ReviewStage", () => {
  it("asks for a training run before it can render", () => {
    renderStage();
    expect(screen.getByText("Train the LoRA first")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to Train" }).getAttribute("href")).toBe("/w/wf-1/train");
    expect(screen.queryByText("test panel")).toBe(null);
    expect(screen.queryByRole("button", { name: "Continue to publish" })).toBe(null);
  });

  it("renders the trained LoRA and continues to Publish, saying so next to the button when that fails", async () => {
    const user = userEvent.setup();
    state.runs = [run("succeeded")];
    vi.mocked(updateWorkflow).mockRejectedValueOnce(new Error("offline"));
    renderStage();
    expect(screen.getByRole("heading", { name: "Review", level: 1 })).toBeTruthy();
    expect(screen.getByText("test panel")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Continue to publish" }));
    const failure = await screen.findByRole("alert");
    expect(failure.textContent).toContain("Couldn't move on to publishing.Try again");

    await user.click(within(failure).getByRole("button", { name: /try again/i }));
    expect(updateWorkflow).toHaveBeenCalledWith("wf-1", { current_step: "deliver" });
    await waitFor(() => expect(screen.getByTestId("address").textContent).toBe("/w/wf-1/publish"));
  });
});
