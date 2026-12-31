import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, useLocation } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError, REQUEST_TIMEOUT_CODE } from "@/services/api-error";
import { getWorkflow } from "@/services/workflows";
import type { WorkflowDetail } from "@/services/workflows";
import { renderRouted as render } from "@/test-utils";

import { StudioShell } from "./StudioShell";
import type { StudioShellChildProps } from "./StudioShell";

vi.mock("@/services/workflows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/workflows")>()),
  getWorkflow: vi.fn(),
}));

const getWorkflowMock = vi.mocked(getWorkflow);

function lora(currentStep: string): WorkflowDetail {
  return {
    id: "wf-1",
    name: "Ava",
    triggerWord: "ava_lora",
    type: "character",
    family: "sdxl",
    sourceMode: "dataset_expand",
    currentStep,
    description: null,
    clothingMode: "plain_fitted",
    clothingDescription: null,
    recommendedWeight: null,
    effort: null,
    testPrompts: null,
    createdAt: "2026-10-20T09:00:00.000Z",
    updatedAt: "2026-10-24T09:00:00.000Z",
    references: [],
    plan: null,
    itemSummary: { total: 0, captioned: 0, byStatus: {} },
    trained: false,
    targets: [],
    testPromptsDefault: [],
    publishedOn: [],
  } as WorkflowDetail;
}

function Board({ segment, locked, refresh }: StudioShellChildProps) {
  return (
    <div>
      <span>board: {segment}</span>
      <span>locked: {String(locked)}</span>
      <button type="button">Save</button>
      <button type="button" onClick={() => void refresh()}>
        Reload
      </button>
    </div>
  );
}

function Address() {
  const location = useLocation();
  return <span data-testid="address">{location.pathname + location.search}</span>;
}

function renderShell(stage: "subject" | "dataset" | "train" | "publish", requestedStep: string | null, route: string) {
  return render(
    <Routes>
      <Route
        path="*"
        element={
          <>
            <StudioShell workflowId="wf-1" stage={stage} requestedStep={requestedStep}>
              {(props) => <Board {...props} />}
            </StudioShell>
            <Address />
          </>
        }
      />
    </Routes>,
    { route },
  );
}

beforeEach(() => vi.clearAllMocks());

describe("StudioShell", () => {
  it("draws the stage names and the stage's title while the LoRA loads", () => {
    getWorkflowMock.mockReturnValue(new Promise(() => {}));
    renderShell("subject", null, "/w/wf-1/subject");

    expect(screen.getByRole("navigation", { name: "Stages" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Subject" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Loading…");
    expect(screen.queryByText(/board:/)).toBe(null);
    // The stage is the page's main landmark, and the tab names it before the LoRA is known.
    expect(screen.getByRole("main").contains(screen.getByRole("heading", { level: 1 }))).toBe(true);
    expect(document.title).toBe("Subject · LoRA Studio");
  });

  it("shows the furthest step reached in the stage, editable", async () => {
    getWorkflowMock.mockResolvedValue(lora("review"));
    renderShell("dataset", null, "/w/wf-1/dataset");

    expect(await screen.findByText("board: review")).toBeTruthy();
    expect(screen.getByText("locked: false")).toBeTruthy();
    expect(screen.getAllByRole("textbox", { name: "LoRA name" }).length).toBeGreaterThan(0);
  });

  it("keeps the step a LoRA is on editable, and names the LoRA and its trained checkpoint in the rail", async () => {
    getWorkflowMock.mockResolvedValue({
      ...lora("deliver"),
      trained: true,
      targets: [{ checkpointId: "sdxl-1.0", checkpointDisplay: "SDXL 1.0 base" }],
    });
    renderShell("publish", null, "/w/wf-1/publish");

    expect(await screen.findByText("board: deliver")).toBeTruthy();
    expect(screen.getByText("locked: false")).toBeTruthy();
    const rail = within(screen.getByRole("navigation", { name: "Stages" }));
    expect((rail.getByRole("textbox", { name: "LoRA name" }) as HTMLInputElement).value).toBe("Ava");
    expect(rail.getByText("Character")).toBeTruthy();
    expect(rail.getByText("SDXL 1.0 base")).toBeTruthy();
    expect(document.title).toBe("Ava · Publish · LoRA Studio");
  });

  it("never locks Train as a whole step, since its checkpoint locks on its own", async () => {
    getWorkflowMock.mockResolvedValue(lora("deliver"));
    renderShell("train", "targets", "/w/wf-1/train?step=targets");

    expect(await screen.findByText("locked: false")).toBeTruthy();
  });

  it("never locks Subject as a whole step, since its fields lock one by one", async () => {
    getWorkflowMock.mockResolvedValue(lora("targets"));
    renderShell("subject", "references", "/w/wf-1/subject?step=references");

    expect(await screen.findByText("locked: false")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" }).matches(":disabled")).toBe(false);
  });

  it("draws a LoRA handed over in navigation state without waiting for the fetch", async () => {
    getWorkflowMock.mockReturnValue(new Promise(() => {}));
    render(
      <Routes>
        <Route
          path="*"
          element={
            <StudioShell workflowId="wf-1" stage="subject" requestedStep={null}>
              {(props) => <Board {...props} />}
            </StudioShell>
          }
        />
      </Routes>,
      { route: { pathname: "/w/wf-1/subject", state: { workflow: lora("start"), focus: null } } },
    );

    expect(screen.getByText("board: start")).toBeTruthy();
  });

  it("draws the LoRA stored from the last visit at once, holds its controls, and swaps in the fresh one", async () => {
    getWorkflowMock.mockResolvedValueOnce(lora("review"));
    const first = renderShell("dataset", null, "/w/wf-1/dataset");
    expect(await screen.findByText("board: review")).toBeTruthy();
    first.unmount();

    let answer!: (workflow: WorkflowDetail) => void;
    getWorkflowMock.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    renderShell("dataset", null, "/w/wf-1/dataset");

    expect(screen.getByText("board: review")).toBeTruthy();
    expect(screen.queryByRole("status")).toBe(null);
    // A press on the stored picture could act on a state that has moved on.
    expect(screen.getByText("board: review").closest("[inert]")).not.toBe(null);

    answer({ ...lora("captions"), name: "Ava 2", updatedAt: "2026-10-25T09:00:00.000Z" });
    expect(await screen.findByText("board: captions")).toBeTruthy();
    expect(screen.getByText("board: captions").closest("[inert]")).toBe(null);
    expect(screen.getAllByRole("textbox", { name: "LoRA name" })[0]).toHaveProperty("value", "Ava 2");

    // A photo upload re-reads the LoRA while the name save is still settling. A copy
    // from before that save must not put the previous name back.
    const user = userEvent.setup();
    let finishReload!: (workflow: WorkflowDetail) => void;
    getWorkflowMock.mockReturnValueOnce(new Promise((resolve) => (finishReload = resolve)));
    await user.click(screen.getByRole("button", { name: "Reload" }));
    await act(async () => {
      finishReload({ ...lora("review"), name: "Ava", updatedAt: "2026-10-24T09:00:00.000Z" });
    });
    expect(screen.getByText("board: captions")).toBeTruthy();
    expect(screen.getAllByRole("textbox", { name: "LoRA name" })[0]).toHaveProperty("value", "Ava 2");

    getWorkflowMock.mockResolvedValueOnce({
      ...lora("captions"),
      name: "Ava 3",
      updatedAt: "2026-10-26T09:00:00.000Z",
    });
    await user.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() =>
      expect(screen.getAllByRole("textbox", { name: "LoRA name" })[0]).toHaveProperty("value", "Ava 3"),
    );
    expect(screen.getByText("board: captions")).toBeTruthy();

    // The same timestamp still applies, so a reload is not stuck on the first copy.
    getWorkflowMock.mockResolvedValueOnce({
      ...lora("captions"),
      name: "Ava 4",
      updatedAt: "2026-10-26T09:00:00.000Z",
    });
    await user.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() =>
      expect(screen.getAllByRole("textbox", { name: "LoRA name" })[0]).toHaveProperty("value", "Ava 4"),
    );
  });

  it("sends a stage the LoRA has not reached to the one it has", async () => {
    getWorkflowMock.mockResolvedValue(lora("plan"));
    renderShell("publish", null, "/w/wf-1/publish");

    await waitFor(() => expect(screen.getByTestId("address").textContent).toBe("/w/wf-1/dataset"));
  });

  it("offers a retry with the error reference when loading fails", async () => {
    getWorkflowMock.mockRejectedValueOnce(
      new ApiError({ code: "UNKNOWN", message: "boom", status: 500, correlationId: "corr-1" }),
    );
    getWorkflowMock.mockResolvedValueOnce(lora("plan"));
    renderShell("dataset", null, "/w/wf-1/dataset");

    expect(await screen.findByText("Couldn't load this LoRA.")).toBeTruthy();
    expect(screen.getByText(/corr-1/)).toBeTruthy();
    await userEvent.setup().click(screen.getByRole("button", { name: /try again/i }));
    expect(await screen.findByText("board: plan")).toBeTruthy();
  });

  it("turns a load that runs out of time into the same retry", async () => {
    getWorkflowMock.mockRejectedValueOnce(
      new ApiError({ code: REQUEST_TIMEOUT_CODE, message: "timed out", status: 0 }),
    );
    renderShell("subject", null, "/w/wf-1/subject");

    expect(await screen.findByText("Couldn't load this LoRA.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();
  });

  it("says the LoRA does not exist and links home when it is gone", async () => {
    getWorkflowMock.mockRejectedValue(new ApiError({ code: "NOT_FOUND", message: "gone", status: 404 }));
    renderShell("dataset", null, "/w/wf-1/dataset");

    expect(await screen.findByText("This LoRA doesn't exist, or it was deleted.")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Your LoRAs" }).length).toBeGreaterThan(0);
  });
});
