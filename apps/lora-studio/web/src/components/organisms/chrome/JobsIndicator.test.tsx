import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { dismissJob, listJobsInFlight, rerunJob, terminateJob } from "@/services/jobs";
import type { JobInFlight } from "@/services/jobs";
import { JobsProvider } from "@/store/jobs";
import { renderRouted as render } from "@/test-utils";

import { JobsIndicator } from "./JobsIndicator";

vi.mock("@/services/jobs", () => ({
  listJobsInFlight: vi.fn(),
  terminateJob: vi.fn(() => Promise.resolve()),
  rerunJob: vi.fn(() => Promise.resolve()),
  dismissJob: vi.fn(() => Promise.resolve()),
}));

const listJobsInFlightMock = vi.mocked(listJobsInFlight);
const terminateJobMock = vi.mocked(terminateJob);
const rerunJobMock = vi.mocked(rerunJob);
const dismissJobMock = vi.mocked(dismissJob);

const job = (id: string, workflowName: string, type = "dataset_item"): JobInFlight => ({
  id,
  type,
  workflowId: `wf-${id}`,
  workflowName,
  currentStep: "review",
  status: "running",
  progress: null,
  createdAt: "2026-08-04T00:00:00.000Z",
  provider: "runpod",
  queueState: "recovery_needed",
});

beforeEach(() => {
  vi.clearAllMocks();
  listJobsInFlightMock.mockResolvedValue([
    job("job-1", "Mei"),
    job("job-2", "Mei"),
    job("job-3", "Kai", "train"),
  ]);
});

async function openMenu() {
  const user = userEvent.setup();
  render(<JobsProvider enabled><JobsIndicator /></JobsProvider>);
  await user.click(await screen.findByRole("button", { name: /3 jobs running/ }));
  return user;
}

describe("JobsIndicator", () => {
  it("lists one row per job, not one per workflow", async () => {
    await openMenu();

    // Two of these three belong to the same workflow — the old menu showed one row for
    // both, which could not say which of them to stop.
    expect(await screen.findAllByText("Mei")).toHaveLength(2);
    expect(screen.getByText("Kai")).toBeTruthy();
    expect(screen.getAllByRole("menuitem", { name: "Terminate" })).toHaveLength(3);
  });

  it("names the studio stage each job is running, the step it is on, and how far it has got once known", async () => {
    listJobsInFlightMock.mockResolvedValue([
      { ...job("job-1", "Mei"), currentStep: "review" },
      { ...job("job-3", "Kai", "train"), currentStep: "targets", progress: { phase: "download" } },
      { ...job("job-5", "Lin", "train"), currentStep: "targets", progress: { phase: "load" } },
      {
        ...job("job-4", "Ana", "train"),
        currentStep: "targets",
        progress: { phase: "train", completed: 34, total: 100 },
        createdAt: new Date(Date.now() - 7 * 60_000).toISOString(),
      },
      { ...job("job-6", "Sol", "dataset_batch"), status: "queued" },
    ]);
    const user = userEvent.setup();
    render(<JobsProvider enabled><JobsIndicator /></JobsProvider>);
    await user.click(await screen.findByRole("button", { name: /5 jobs running/ }));

    // Before its own work a job names the step it is on, as the Train screen does.
    expect(await screen.findByText("Dataset · GPU worker started")).toBeTruthy();
    expect(screen.getByText("Train · Downloading the model and files")).toBeTruthy();
    expect(screen.getByText("Train · Loading the model")).toBeTruthy();
    // Progress takes the row's right edge in place of "Running".
    expect(screen.getByText("Train · 34% · ~14 min left")).toBeTruthy();
    expect(screen.getByText("34%")).toBeTruthy();
    expect(screen.getAllByText("Running")).toHaveLength(3);
    // A queued job says what kind it is.
    expect(screen.getByText("Dataset · Images")).toBeTruthy();
    expect(screen.queryByText(/· (Training|Job)$/)).toBe(null);
  });

  it("fades the list's bottom edge while rows remain below it, and not once scrolled to the end", async () => {
    // jsdom lays nothing out, so the list reports a 600 px run of rows in a 256 px box.
    const scrollHeight = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(600);
    const clientHeight = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(256);
    try {
      await openMenu();
      const list = (await screen.findByText("Kai")).closest<HTMLElement>(".overflow-y-auto");
      expect(list?.hasAttribute("data-more")).toBe(true);

      list!.scrollTop = 344;
      list!.dispatchEvent(new Event("scroll"));
      expect(list?.hasAttribute("data-more")).toBe(false);
    } finally {
      scrollHeight.mockRestore();
      clientHeight.mockRestore();
    }
  });

  it("asks for a fresh list as the menu opens, so a job started a moment ago is listed", async () => {
    const user = userEvent.setup();
    render(<JobsProvider enabled><JobsIndicator /></JobsProvider>);
    const trigger = await screen.findByRole("button", { name: /3 jobs running/ });
    listJobsInFlightMock.mockResolvedValue([job("job-1", "Mei"), job("job-2", "Mei"), job("job-3", "Kai", "train"), job("job-7", "Noa")]);

    await user.click(trigger);

    expect(await screen.findByText("Noa")).toBeTruthy();
    expect(screen.getByRole("button", { name: /4 jobs running/ })).toBeTruthy();
  });

  it("says in plain words when a job waits for a GPU, and when it is stuck and needs terminating", async () => {
    listJobsInFlightMock.mockResolvedValue([
      { ...job("job-1", "Mei"), status: "queued", queueState: "delayed", queueAgeMs: 22 * 60_000 },
      { ...job("job-2", "Kai"), status: "queued", queueState: "recovery_needed", queueAgeMs: 95 * 60_000 },
    ]);
    const user = userEvent.setup();
    render(<JobsProvider enabled><JobsIndicator /></JobsProvider>);
    await user.click(await screen.findByRole("button", { name: /2 jobs queued/ }));

    const waiting = await screen.findByText("Waiting for a GPU (22 min)");
    expect(waiting.className).toContain("text-muted-foreground");
    const stuck = screen.getByText("Stuck in the queue for 95 min. Terminate it and start again.");
    expect(stuck.className).toContain("text-destructive");
  });

  it("keeps the status out of the name line, on its own at the row's end", async () => {
    listJobsInFlightMock.mockResolvedValue([
      { ...job("job-1", "Mei"), status: "queued" },
      { ...job("job-3", "Kai", "train"), currentStep: "targets" },
    ]);
    const user = userEvent.setup();
    render(<JobsProvider enabled><JobsIndicator /></JobsProvider>);
    await user.click(await screen.findByRole("button", { name: /2 jobs running/ }));

    // Its own element, so the row can put it at the right edge while the workflow and
    // step stay left — not a suffix on the step line.
    // Capitalised as Home's Activity column writes the same states.
    expect((await screen.findByText("Queued")).textContent).toBe("Queued");
    expect(screen.getByText("Running").textContent).toBe("Running");
    expect(screen.getByText("Dataset · Image").textContent).not.toMatch(/queued/i);
  });

  it("names the provider running each job as the provider spells it, and says nothing when there is none", async () => {
    listJobsInFlightMock.mockResolvedValue([
      { ...job("job-1", "Mei"), provider: "runpod" },
      { ...job("job-3", "Kai", "caption"), provider: "grok" },
      { ...job("job-4", "Ana"), provider: null },
    ]);
    const user = userEvent.setup();
    render(<JobsProvider enabled><JobsIndicator /></JobsProvider>);
    await user.click(await screen.findByRole("button", { name: /3 jobs running/ }));

    expect(await screen.findByText("RunPod")).toBeTruthy();
    expect(screen.getByText("Grok")).toBeTruthy();
    // Three jobs, two pills — an unknown provider is left unsaid rather than guessed at.
    expect(screen.queryAllByText(/^(runpod|grok|gemini)$/i)).toHaveLength(2);
  });

  it("terminates just the job whose button was pressed, asking once the menu has closed", async () => {
    const user = await openMenu();
    const trigger = screen.getByRole("button", { name: /3 jobs running/ });

    await user.click((await screen.findAllByRole("menuitem", { name: "Terminate" }))[1]);
    const dialog = await screen.findByRole("alertdialog");
    expect(screen.queryByRole("menu")).toBe(null);
    // Cancel hands focus back to the jobs button, not the top of the page.
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(terminateJobMock).not.toHaveBeenCalled();

    await user.click(trigger);
    await user.click((await screen.findAllByRole("menuitem", { name: "Terminate" }))[1]);
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Terminate" }));

    await waitFor(() => expect(terminateJobMock).toHaveBeenCalledTimes(1));
    expect(terminateJobMock).toHaveBeenCalledWith("job-2");
  });

  it("offers Terminate all, which stops every one of them", async () => {
    const user = await openMenu();

    await user.click(await screen.findByRole("menuitem", { name: /Terminate all 3/ }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Terminate all 3" }));

    await waitFor(() => expect(terminateJobMock).toHaveBeenCalledTimes(3));
    expect(terminateJobMock.mock.calls.map((call) => call[0]).sort()).toEqual([
      "job-1",
      "job-2",
      "job-3",
    ]);
  });

  it("one job failing to terminate does not hide that the other two succeeded", async () => {
    terminateJobMock.mockImplementation((id: string) =>
      id === "job-2" ? Promise.reject(new Error("boom")) : Promise.resolve(),
    );
    // Opening the menu reloads too, so the list empties only once the terminations ran.
    listJobsInFlightMock.mockImplementation(async () =>
      terminateJobMock.mock.calls.length > 0
        ? []
        : [job("job-1", "Mei"), job("job-2", "Mei"), job("job-3", "Kai", "train")],
    );
    const user = await openMenu();

    await user.click(await screen.findByRole("menuitem", { name: /Terminate all 3/ }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Terminate all 3" }));

    await waitFor(() => expect(terminateJobMock).toHaveBeenCalledTimes(3));
    // The list re-fetches afterward regardless — the two that succeeded are gone
    // from it — rather than surfacing an error notice for a batch that mostly worked.
    await waitFor(() => expect(screen.getByRole("button", { name: /No jobs running/ })).toBeTruthy());
  });

  it("says queued, not running, while every in-flight job is still waiting", async () => {
    listJobsInFlightMock.mockResolvedValue([{ ...job("job-1", "Mei"), status: "queued" }]);
    render(<JobsProvider enabled><JobsIndicator /></JobsProvider>);

    // "1 job running" over a queued-only list hid a job RunPod never dispatched.
    expect(await screen.findByRole("button", { name: /1 job queued/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /running/ })).toBe(null);
  });

  it("does not offer Terminate all when there is only one job to stop", async () => {
    listJobsInFlightMock.mockResolvedValue([job("job-1", "Mei")]);
    const user = userEvent.setup();
    render(<JobsProvider enabled><JobsIndicator /></JobsProvider>);

    await user.click(await screen.findByRole("button", { name: /1 job running/ }));

    expect(await screen.findByRole("menuitem", { name: "Terminate" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /Terminate all/ })).toBe(null);
  });
});

describe("A failed job", () => {
  const failed = (over = {}) => ({
    ...job("job-9", "Mei"),
    status: "failed" as const,
    error: "Worker returned no output pathname",
    rerunnable: true,
    ...over,
  });

  it("stays listed, says what to do next, and reports the failure in the topbar", async () => {
    listJobsInFlightMock.mockResolvedValue([failed()]);
    const user = userEvent.setup();
    render(<JobsProvider enabled><JobsIndicator /></JobsProvider>);

    // A failure used to vanish the moment its webhook landed, on every screen at once.
    await user.click(await screen.findByRole("button", { name: /1 job failed/ }));
    expect(await screen.findByText("This job failed. Run it again, or open the LoRA for details.")).toBeTruthy();
    expect(screen.queryByText("Worker returned no output pathname")).toBe(null);
    expect(screen.getByText("Failed")).toBeTruthy();
  });

  it("reports the failure even while other jobs are running, and lists it first", async () => {
    // Newest first from the API, so the failure would sink below the running work.
    listJobsInFlightMock.mockResolvedValue([job("job-1", "Kai"), job("job-2", "Ana"), failed()]);
    const user = userEvent.setup();
    render(<JobsProvider enabled><JobsIndicator /></JobsProvider>);

    // Worst state wins: a count of healthy jobs cannot say something needs attention.
    await user.click(await screen.findByRole("button", { name: /1 job failed/ }));
    const rows = await screen.findAllByRole("menuitem", { name: /^(Mei|Kai|Ana)/ });
    expect(rows.map((row) => within(row).getByText(/^(Mei|Kai|Ana)$/).textContent)).toEqual(["Mei", "Kai", "Ana"]);
  });

  it("offers to run it again instead of terminating something already stopped", async () => {
    listJobsInFlightMock.mockResolvedValue([failed()]);
    const user = userEvent.setup();
    render(<JobsProvider enabled><JobsIndicator /></JobsProvider>);
    await user.click(await screen.findByRole("button", { name: /1 job failed/ }));

    await user.click(await screen.findByRole("menuitem", { name: "Run again" }));

    await waitFor(() => expect(rerunJobMock).toHaveBeenCalledWith("job-9"));
    expect(terminateJobMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("menuitem", { name: "Terminate" })).toBe(null);
  });

  it("offers only dismissal for a kind the backend cannot start from here", async () => {
    listJobsInFlightMock.mockResolvedValue([failed({ rerunnable: false })]);
    const user = userEvent.setup();
    render(<JobsProvider enabled><JobsIndicator /></JobsProvider>);
    await user.click(await screen.findByRole("button", { name: /1 job failed/ }));

    expect(await screen.findByRole("menuitem", { name: "Dismiss" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Run again" })).toBe(null);
  });

  it("dismisses the one whose button was pressed", async () => {
    listJobsInFlightMock.mockResolvedValue([failed()]);
    const user = userEvent.setup();
    render(<JobsProvider enabled><JobsIndicator /></JobsProvider>);
    await user.click(await screen.findByRole("button", { name: /1 job failed/ }));

    let finishDismiss = () => {};
    dismissJobMock.mockImplementationOnce(() => new Promise<void>((resolve) => (finishDismiss = resolve)));
    const dismiss = await screen.findByRole("menuitem", { name: "Dismiss" });
    await user.click(dismiss);

    await waitFor(() => expect(dismissJobMock).toHaveBeenCalledWith("job-9"));
    // The spinner takes the icon's place, so the button keeps its size: the X stays
    // only as an invisible spacer.
    expect(dismiss.getAttribute("aria-busy")).toBe("true");
    expect(dismiss.querySelectorAll(".animate-spin")).toHaveLength(1);
    expect(dismiss.querySelector(".lucide-x")!.closest(".invisible")).not.toBeNull();
    finishDismiss();
  });

  it("clears every failure in one go once there is more than one, leaving live work alone, from the keyboard", async () => {
    listJobsInFlightMock.mockResolvedValue([
      failed(),
      failed({ id: "job-8", rerunnable: false }),
      job("job-1", "Kai"),
    ]);
    const user = userEvent.setup();
    render(<JobsProvider enabled><JobsIndicator /></JobsProvider>);
    (await screen.findByRole("button", { name: /2 jobs failed/ })).focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("menu");

    // The arrows walk every control in reading order: row, its actions, …, the footer.
    const reached: string[] = [];
    for (let press = 0; press < 8; press += 1) {
      await user.keyboard("{ArrowDown}");
      reached.push(document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent ?? "");
    }
    expect(reached).toContain("Dismiss");
    expect(reached).toContain("Run again");
    expect(reached).toContain("Terminate");
    expect(reached).toContain("Clear 2 failed");

    while (document.activeElement?.textContent !== "Clear 2 failed") await user.keyboard("{ArrowDown}");
    await user.keyboard("{Enter}");

    await waitFor(() => expect(dismissJobMock).toHaveBeenCalledTimes(2));
    expect(dismissJobMock).toHaveBeenCalledWith("job-9");
    expect(dismissJobMock).toHaveBeenCalledWith("job-8");
    expect(terminateJobMock).not.toHaveBeenCalled();
  });

  it("does not offer Clear for a single failure, which has its own Dismiss", async () => {
    listJobsInFlightMock.mockResolvedValue([failed()]);
    const user = userEvent.setup();
    render(<JobsProvider enabled><JobsIndicator /></JobsProvider>);
    await user.click(await screen.findByRole("button", { name: /1 job failed/ }));

    expect(await screen.findByRole("menuitem", { name: "Dismiss" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /^Clear/ })).toBe(null);
  });

  it("is left out of Terminate all, which can only stop live work", async () => {
    listJobsInFlightMock.mockResolvedValue([failed(), job("job-1", "Kai"), job("job-2", "Kai")]);
    const user = userEvent.setup();
    render(<JobsProvider enabled><JobsIndicator /></JobsProvider>);
    await user.click(await screen.findByRole("button", { name: /1 job failed/ }));

    await user.click(await screen.findByRole("menuitem", { name: /Terminate all 2/ }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Terminate all 2" }));

    await waitFor(() => expect(terminateJobMock).toHaveBeenCalledTimes(2));
    expect(terminateJobMock.mock.calls.map((call) => call[0]).sort()).toEqual(["job-1", "job-2"]);
  });
});
