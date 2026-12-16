import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, useLocation } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/molecules/Toast";
import { ApiError } from "@/services/api-error";
import { rerunJob, terminateJob } from "@/services/jobs";
import type { JobInFlight } from "@/services/jobs";
import { deleteWorkflow, duplicateWorkflow, getWorkflow, listWorkflows, updateWorkflow } from "@/services/workflows";
import type { Workflow, WorkflowDetail, WorkflowList, WorkflowListItem } from "@/services/workflows";
import { readCached, writeCached } from "@/lib/resource-cache";
import { renderRouted as render } from "@/test-utils";

import { workflowCacheKey } from "../studio/workflow-cache";
import { ConnectionsNotice } from "./ConnectionsNotice";
import { LoraTable } from "./LoraTable";

const connectionsState = vi.hoisted(() => ({ runpod: true, planner: true }));
vi.mock("@/services/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/settings")>()),
  getSettings: vi.fn(async () => ({
    tokens: {},
    endpoints: {},
    defaults: {},
    connections: { ...connectionsState, plannerProvider: "grok" },
  })),
}));

vi.mock("@/services/workflows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/workflows")>()),
  listWorkflows: vi.fn(),
  updateWorkflow: vi.fn(),
  duplicateWorkflow: vi.fn(),
  deleteWorkflow: vi.fn(),
  getWorkflow: vi.fn(),
}));
vi.mock("@/services/jobs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/jobs")>()),
  terminateJob: vi.fn(),
  rerunJob: vi.fn(),
}));
const jobsState = vi.hoisted(() => ({ jobs: [] as unknown[], reload: vi.fn() }));
vi.mock("@/store/jobs", () => ({ useJobsInFlight: () => ({ status: "ready", jobs: jobsState.jobs, reload: jobsState.reload }) }));

const row = (overrides: Partial<WorkflowListItem>): WorkflowListItem =>
  ({
    id: "wf-1",
    name: "Ava",
    triggerWord: "ava_lora",
    type: "character",
    family: "sdxl",
    sourceMode: "dataset_expand",
    currentStep: "targets",
    description: null,
    createdAt: "2026-10-20T09:00:00.000Z",
    updatedAt: "2026-10-24T09:00:00.000Z",
    stepIndex: 3,
    totalSteps: 5,
    stageLine: "",
    jobCounts: {},
    thumbnailUrl: "/files/ava.png",
    published: false,
    ...overrides,
  }) as WorkflowListItem;
const page = (rows: WorkflowListItem[]): WorkflowList => ({ data: rows, page: 1, recordsPerPage: 25, totalRecords: rows.length });
const job = (overrides: Partial<JobInFlight>) =>
  ({ id: "job-1", type: "train", workflowId: "wf-1", workflowName: "Ava", currentStep: "targets", status: "running", progress: null, createdAt: new Date().toISOString(), ...overrides }) as JobInFlight;

function Address() {
  const location = useLocation();
  return <span data-testid="address">{location.pathname + location.search}</span>;
}
function renderTable(route = "/", onFirstRunChange?: (firstRun: boolean) => void) {
  return render(
    <ToastProvider label="Notifications">
      <Routes>
        <Route path="*" element={<><LoraTable onFirstRunChange={onFirstRunChange} /><Address /></>} />
      </Routes>
    </ToastProvider>,
    { route },
  );
}
const rowOf = async (name: string) => (await screen.findByRole("link", { name })).closest("tr")!;
const openMenu = async (name: string) => userEvent.setup().click(await screen.findByRole("button", { name: `Actions for ${name}` }));

beforeEach(() => {
  vi.clearAllMocks();
  jobsState.jobs = [];
  vi.mocked(listWorkflows).mockResolvedValue(page([row({})]));
  // Pointing at a row loads its LoRA ahead of opening it; only one case looks at that.
  vi.mocked(getWorkflow).mockRejectedValue(new Error("not under test"));
});

describe("LoraTable", () => {
  it("shows running work with its time left and a bar, and no buttons in the cell", async () => {
    jobsState.jobs = [job({ progress: { phase: "train", step: 4, total: 10 }, createdAt: new Date(Date.now() - 20 * 60_000).toISOString() })];
    renderTable();
    const cells = within(await rowOf("Ava")).getAllByRole("cell");
    const activity = cells[5];
    expect(within(activity).getByText("Training")).toBeTruthy();
    expect(within(activity).getByText("~30 min left")).toBeTruthy();
    expect(within(activity).getByRole("progressbar")).toBeTruthy();
    expect(within(activity).queryByRole("button")).toBe(null);
    expect(within(cells[2]).getByText("ava_lora")).toBeTruthy();
    expect(within(cells[4]).getByText("SDXL")).toBeTruthy();
  });

  it("says what failed and where, and the menu offers Retry", async () => {
    vi.mocked(rerunJob).mockResolvedValue();
    jobsState.jobs = [job({ status: "failed", type: "dataset_batch", currentStep: "review", rerunnable: true })];
    renderTable();
    expect(within(await rowOf("Ava")).getByText("Dataset generation failed · Dataset")).toBeTruthy();
    await openMenu("Ava");
    await userEvent.setup().click(await screen.findByRole("menuitem", { name: "Retry" }));
    expect(rerunJob).toHaveBeenCalledWith("job-1");
  });

  it("stops running work from the menu, only after a confirmation that names the LoRA", async () => {
    const user = userEvent.setup();
    vi.mocked(terminateJob).mockResolvedValue();
    jobsState.jobs = [job({})];
    renderTable();
    await openMenu("Ava");
    await user.click(await screen.findByRole("menuitem", { name: "Stop training" }));
    expect(terminateJob).not.toHaveBeenCalled();
    expect(screen.getByText("Stop training on Ava? Finished checkpoints are kept.")).toBeTruthy();
    // Keep takes focus, so the click or Enter that chose Stop cannot also confirm it.
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Keep" }));

    await user.click(screen.getByRole("menuitem", { name: "Keep" }));
    expect(terminateJob).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("menuitem", { name: "Stop training" }));
    await user.click(screen.getByRole("menuitem", { name: "Stop training" }));
    expect(terminateJob).toHaveBeenCalledWith("job-1");
    expect(await screen.findByText("Stopped")).toBeTruthy();
  });

  it("warns on Home while a service the studio needs has no key, with a link to set it up", async () => {
    const { unmount } = render(<ConnectionsNotice />);
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    unmount();

    connectionsState.runpod = false;
    connectionsState.planner = false;
    try {
      render(<ConnectionsNotice />);
      expect((await screen.findByRole("status")).textContent).toContain("Connect RunPod and Grok before you make a LoRA.");
      expect(screen.getByRole("link", { name: "Open Connections" }).getAttribute("href")).toBe(
        "/settings?section=connections&platform=runpod&from=%2Fworkflows",
      );
    } finally {
      connectionsState.runpod = true;
      connectionsState.planner = true;
    }
  });

  it("leaves the activity empty when nothing runs or failed", async () => {
    renderTable();
    expect(within(await rowOf("Ava")).getAllByRole("cell")[5].textContent).toBe("");
  });

  it("starts loading a LoRA when the pointer reaches its row, once, so the studio opens on it", async () => {
    vi.mocked(getWorkflow).mockResolvedValue({ id: "wf-1", name: "Ava" } as WorkflowDetail);
    const user = userEvent.setup();
    renderTable();
    const ava = await rowOf("Ava");

    await user.hover(ava);
    await waitFor(() => expect(readCached(workflowCacheKey("wf-1"))).toEqual({ id: "wf-1", name: "Ava" }));
    await user.unhover(ava);
    await user.hover(ava);
    expect(getWorkflow).toHaveBeenCalledTimes(1);
  });

  it("deletes only after a confirmation that names the LoRA, shows the work on the row, and keeps a failure there to try again", async () => {
    const user = userEvent.setup();
    let fail: (cause: unknown) => void = () => {};
    vi.mocked(deleteWorkflow)
      .mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
      .mockResolvedValue();
    renderTable();
    await openMenu("Ava");
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    expect(deleteWorkflow).not.toHaveBeenCalled();
    expect(screen.getByText("Delete Ava and its dataset?")).toBeTruthy();
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(deleteWorkflow).toHaveBeenCalledWith("wf-1");

    // While the server answers, the row says so and the keyboard stays on its menu.
    const menuButton = screen.getByRole("button", { name: "Actions for Ava" });
    expect(within(await rowOf("Ava")).getByText("Deleting…")).toBeTruthy();
    expect((await rowOf("Ava")).getAttribute("aria-busy")).toBe("true");
    await waitFor(() => expect(document.activeElement).toBe(menuButton));

    fail(new ApiError({ code: "INTERNAL", message: "Something went wrong", status: 500 }));
    const alert = await within(await rowOf("Ava")).findByRole("alert");
    expect(alert.textContent).toContain("Couldn't delete.");
    expect(screen.queryByText("That didn't work. Try again.")).toBe(null);

    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(deleteWorkflow).toHaveBeenCalledTimes(2);
    expect(await screen.findByText("Ava deleted")).toBeTruthy();
  });

  it("deletes several selected LoRAs after one confirmation that names the count, and keeps a failed one selected to try again", async () => {
    const user = userEvent.setup();
    vi.mocked(listWorkflows).mockResolvedValue(
      page([row({}), row({ id: "wf-2", name: "Juno" }), row({ id: "wf-3", name: "Mio" })]),
    );
    let failJuno: (cause: unknown) => void = () => {};
    vi.mocked(deleteWorkflow).mockImplementation((id) =>
      id === "wf-2" && vi.mocked(deleteWorkflow).mock.calls.length <= 2
        ? new Promise((_, reject) => (failJuno = reject))
        : Promise.resolve(),
    );
    writeCached(workflowCacheKey("wf-1"), { id: "wf-1", name: "Ava" });
    writeCached(workflowCacheKey("wf-3"), { id: "wf-3", name: "Mio" });
    renderTable();
    await rowOf("Ava");
    // Visiting In progress stores its list, with the rows about to be deleted.
    await user.click(screen.getByRole("radio", { name: "In progress" }));
    await waitFor(() => expect(listWorkflows).toHaveBeenLastCalledWith(expect.objectContaining({ status: "in_progress" }), expect.anything()));
    await user.click(screen.getByRole("radio", { name: "All" }));
    await rowOf("Juno");
    const selectAll = screen.getAllByRole("checkbox", { name: "Select all on this page" })[0] as HTMLInputElement;
    expect(screen.queryByText(/ selected$/)).toBe(null);

    await user.click(screen.getByRole("checkbox", { name: "Select Ava" }));
    await user.click(screen.getByRole("checkbox", { name: "Select Juno" }));
    // Clicking a checkbox selects; it does not open the LoRA.
    expect(screen.getByTestId("address").textContent).toBe("/");
    expect(screen.getByText("2 selected").getAttribute("role")).toBe("status");
    expect(selectAll.indeterminate).toBe(true);

    // Keep leaves everything in place.
    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.getByText("Delete 2 LoRAs and their datasets?")).toBeTruthy();
    // The confirm names what was ticked, in the order it was ticked.
    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Ava", "Juno"]);
    await user.click(screen.getByRole("button", { name: "Keep" }));
    expect(deleteWorkflow).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Delete" }));
    await user.click(screen.getByRole("button", { name: "Delete 2 LoRAs" }));
    expect(deleteWorkflow).toHaveBeenCalledWith("wf-1");
    await waitFor(() => expect(deleteWorkflow).toHaveBeenCalledWith("wf-2"));

    // While the server answers, the selected rows show the row's own busy state and the bar's Delete is busy.
    expect(within(await rowOf("Juno")).getByText("Deleting…")).toBeTruthy();
    expect((await rowOf("Juno")).getAttribute("aria-busy")).toBe("true");
    expect((await rowOf("Mio")).getAttribute("aria-busy")).toBe(null);
    expect(screen.getByRole("button", { name: "Delete" }).getAttribute("aria-busy")).toBe("true");

    vi.mocked(listWorkflows).mockResolvedValue(page([row({ id: "wf-2", name: "Juno" }), row({ id: "wf-3", name: "Mio" })]));
    failJuno(new ApiError({ code: "INTERNAL", message: "Something went wrong", status: 500 }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain('Deleted 1 of 2. Couldn\'t delete "Juno".');
    await waitFor(() => expect(screen.queryByRole("link", { name: "Ava" })).toBe(null));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Delete" }));
    expect((screen.getByRole("checkbox", { name: "Select Juno" }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("checkbox", { name: "Select Mio" }) as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText("1 selected").getAttribute("role")).toBe("status");

    vi.mocked(listWorkflows).mockResolvedValue(page([row({ id: "wf-3", name: "Mio" })]));
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(deleteWorkflow).toHaveBeenCalledTimes(3);
    expect(await screen.findByText("1 LoRA deleted")).toBeTruthy();
    expect(screen.queryByText(/ selected$/)).toBe(null);
    expect(screen.queryByRole("alert")).toBe(null);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("link", { name: "Mio" })));

    // No stored view draws a deleted LoRA again: In progress waits for its own answer,
    // and the deleted LoRAs' stored details are gone while the kept one's stays.
    expect(readCached(workflowCacheKey("wf-1"))).toBeUndefined();
    expect(readCached(workflowCacheKey("wf-3"))).toEqual({ id: "wf-3", name: "Mio" });
    let answerInProgress: (list: WorkflowList) => void = () => {};
    vi.mocked(listWorkflows).mockReturnValueOnce(new Promise((resolve) => (answerInProgress = resolve)));
    await user.click(screen.getByRole("radio", { name: "In progress" }));
    await waitFor(() => expect(listWorkflows).toHaveBeenLastCalledWith(expect.objectContaining({ status: "in_progress" }), expect.anything()));
    expect(screen.queryByRole("link", { name: "Ava" })).toBe(null);
    expect(screen.queryByRole("link", { name: "Juno" })).toBe(null);
    answerInProgress(page([row({ id: "wf-3", name: "Mio" })]));
    expect(await screen.findByRole("link", { name: "Mio" })).toBeTruthy();

    // Clear goes with the bar, so the keyboard moves to the search field it uncovers.
    await user.click(screen.getAllByRole("checkbox", { name: "Select all on this page" })[0]);
    expect(screen.getByText("1 selected").getAttribute("role")).toBe("status");
    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.queryByText(/ selected$/)).toBe(null);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("searchbox")));

    // A selection belongs to the view: changing the filter clears it.
    await user.click(screen.getAllByRole("checkbox", { name: "Select all on this page" })[0]);
    expect(screen.getByText("1 selected").getAttribute("role")).toBe("status");
    await user.click(screen.getByRole("radio", { name: "Published" }));
    await waitFor(() => expect(screen.queryByText(/ selected$/)).toBe(null));
  });

  it("hands focus to the next row's name after a delete, so the keyboard is not dropped", async () => {
    const user = userEvent.setup();
    vi.mocked(listWorkflows).mockResolvedValue(page([row({}), row({ id: "wf-2", name: "Juno" })]));
    vi.mocked(deleteWorkflow).mockResolvedValue();
    renderTable();
    await openMenu("Ava");
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));

    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("link", { name: "Juno" })));
  });

  it("renames in place, saving on Enter and never on clicking away", async () => {
    const user = userEvent.setup();
    vi.mocked(updateWorkflow).mockResolvedValue({} as Workflow);
    renderTable();
    await openMenu("Ava");
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const field = await screen.findByRole("textbox", { name: "New name for Ava" });
    await user.clear(field);
    await user.type(field, "Ava Mk2");
    // Clicking away keeps the edit open and saves nothing.
    await user.click(document.body);
    expect(updateWorkflow).not.toHaveBeenCalled();
    await user.type(field, "{Enter}");
    expect(updateWorkflow).toHaveBeenCalledWith("wf-1", { name: "Ava Mk2" });
    expect(await screen.findByText("Renamed to Ava Mk2")).toBeTruthy();
    // Enter hands focus back to the row's name rather than the top of the page.
    await waitFor(() => expect(document.activeElement?.closest("tr")?.textContent).toContain("Ava"));
    expect(document.activeElement?.tagName).toBe("A");
  });

  it("opens the rename field from the keyboard, and keeps it once the menu has closed", async () => {
    const user = userEvent.setup();
    renderTable();
    (await screen.findByRole("button", { name: "Actions for Ava" })).focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("menuitem", { name: "Rename" });
    await user.keyboard("{ArrowDown}{Enter}");
    const field = await screen.findByRole("textbox", { name: "New name for Ava" });
    await waitFor(() => expect(document.activeElement).toBe(field));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole("textbox", { name: "New name for Ava" })).toBe(field);
    expect(updateWorkflow).not.toHaveBeenCalled();
  });

  it("duplicates from the menu", async () => {
    vi.mocked(duplicateWorkflow).mockResolvedValue({ id: "wf-2", name: "Ava v2" } as Workflow);
    renderTable();
    await openMenu("Ava");
    await userEvent.setup().click(await screen.findByRole("menuitem", { name: "New LoRA from this subject" }));
    expect(await screen.findByText("Created Ava v2 from the same subject")).toBeTruthy();
  });

  it("invites a first LoRA when there are none, and tells the page so it can drop its own button", async () => {
    const onFirstRunChange = vi.fn();
    vi.mocked(listWorkflows).mockResolvedValue(page([]));
    renderTable("/", onFirstRunChange);
    expect(await screen.findByText("Start your first LoRA")).toBeTruthy();
    expect(screen.getByRole("link", { name: "New LoRA" }).getAttribute("href")).toBe("/w/new/subject");
    expect(onFirstRunChange).toHaveBeenLastCalledWith(true);
    // The stack to build starts as outlines; pointing at New LoRA sets its first piece.
    const pieces = () => document.querySelectorAll("svg rect[data-set]").length;
    expect(pieces()).toBe(0);
    await userEvent.setup().hover(screen.getByRole("link", { name: "New LoRA" }));
    expect(pieces()).toBe(1);
  });

  it("goes to the last real page when the address names a page past the end, or its last rows are deleted", async () => {
    const user = userEvent.setup();
    const firstPage = Array.from({ length: 25 }, (_, index) => row({ id: `wf-first-${index}`, name: `LoRA ${1 + index}` }));
    const rows = Array.from({ length: 12 }, (_, index) => row({ id: `wf-${index}`, name: `LoRA ${26 + index}` }));
    let lastPageDeleted = false;
    vi.mocked(listWorkflows).mockImplementation(async (query) => {
      const totalRecords = lastPageDeleted ? 25 : 37;
      if (query?.page === 1) return { data: firstPage, page: 1, recordsPerPage: 25, totalRecords };
      if (query?.page === 2 && !lastPageDeleted) return { data: rows, page: 2, recordsPerPage: 25, totalRecords };
      return { data: [], page: query?.page ?? 1, recordsPerPage: 25, totalRecords };
    });
    vi.mocked(deleteWorkflow).mockImplementation(async () => {
      lastPageDeleted = true;
    });
    renderTable("/?page=99");
    expect(await screen.findByRole("link", { name: "LoRA 37" })).toBeTruthy();
    expect(screen.getByTestId("address").textContent).toBe("/?page=2");
    expect(screen.queryByText("Start your first LoRA")).toBe(null);

    // Deleting every row on the last page lands on the page before, with the keyboard
    // still on the search field rather than dropped at the top of the document.
    await user.click(screen.getAllByRole("checkbox", { name: "Select all on this page" })[0]);
    await user.click(screen.getByRole("button", { name: "Delete" }));
    // Past three names the confirm counts the rest rather than listing every one.
    expect(within(screen.getByRole("alertdialog")).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "LoRA 26",
      "LoRA 27",
      "LoRA 28",
      "and 9 more",
    ]);
    await user.click(screen.getByRole("button", { name: "Delete 12 LoRAs" }));
    expect(await screen.findByRole("link", { name: "LoRA 25" })).toBeTruthy();
    expect(screen.getByTestId("address").textContent).toBe("/");
    expect(document.activeElement).toBe(screen.getByRole("searchbox"));
  });

  it("keeps the status filter in the address and sends it with the search", async () => {
    const user = userEvent.setup();
    renderTable();
    await rowOf("Ava");
    await user.click(screen.getByRole("radio", { name: "Published" }));
    await waitFor(() => expect(screen.getByTestId("address").textContent).toBe("/?status=published"));
    await waitFor(() => expect(listWorkflows).toHaveBeenLastCalledWith(expect.objectContaining({ status: "published" }), expect.anything()));
  });

  it("says it is searching while new results load, and keeps the old rows until they land", async () => {
    const user = userEvent.setup();
    renderTable();
    await rowOf("Ava");
    let answer: (list: WorkflowList) => void = () => {};
    vi.mocked(listWorkflows).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await user.type(screen.getByRole("searchbox"), "juno");

    expect(await screen.findByText("Searching…", {}, { timeout: 2000 })).toBeTruthy();
    expect(screen.getByRole("table").getAttribute("aria-busy")).toBe("true");
    expect(screen.getByRole("link", { name: "Ava" })).toBeTruthy();

    answer(page([row({ id: "wf-2", name: "Juno" })]));
    expect(await screen.findByRole("link", { name: "Juno" })).toBeTruthy();
    expect(screen.queryByText("Searching…")).toBe(null);
    expect(screen.getByRole("table").getAttribute("aria-busy")).toBe(null);
  });

  it("says when a search or filter matches nothing, and clears it", async () => {
    const user = userEvent.setup();
    vi.mocked(listWorkflows).mockResolvedValue({ ...page([]), unfilteredTotal: 9 });
    const { unmount } = renderTable("/?q=zzz");
    // A search names what was typed, offers to clear just that, and counts it as a result.
    expect(await screen.findByText("No LoRAs match “zzz”")).toBeTruthy();
    expect(screen.getByText("0 of 9")).toBeTruthy();
    await user.click(within(screen.getByRole("table")).getByRole("button", { name: "Clear search" }));
    await waitFor(() => expect(screen.getByTestId("address").textContent).toBe("/"));
    unmount();

    renderTable("/?status=published");
    expect(await screen.findByText("No LoRAs match")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(screen.getByTestId("address").textContent).toBe("/"));
  });

  it("draws the table while loading, and a retry when the list cannot load", async () => {
    vi.mocked(listWorkflows).mockReturnValueOnce(new Promise(() => {}));
    const { unmount } = renderTable();
    expect(screen.getByRole("columnheader", { name: /Activity/ })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Ava" })).toBe(null);
    unmount();

    vi.mocked(listWorkflows).mockRejectedValueOnce(new Error("boom")).mockResolvedValue(page([row({})]));
    renderTable();
    await userEvent.setup().click(await screen.findByRole("button", { name: /try again/i }));
    expect(await screen.findByRole("link", { name: "Ava" })).toBeTruthy();
  });
});
