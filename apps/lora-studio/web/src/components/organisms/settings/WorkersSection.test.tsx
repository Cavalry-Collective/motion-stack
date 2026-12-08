import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/molecules/Toast";
import { ApiError } from "@/services/api-error";
import { listWorkers, purgeQueue, resetEndpointWorkers, setWorkersMax, terminateWorker } from "@/services/runpod";
import type { WorkerPool } from "@/services/runpod";
import type { EndpointName } from "@/services/settings";
import { renderRouted as render } from "@/test-utils";

import { WorkersSection } from "./WorkersSection";
import { formatUptime, steppedMax } from "./workers-model";

vi.mock("@/services/runpod", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/runpod")>()),
  listWorkers: vi.fn(),
  purgeQueue: vi.fn(),
  setWorkersMax: vi.fn(),
  terminateWorker: vi.fn(),
  resetEndpointWorkers: vi.fn(),
}));

const listWorkersMock = vi.mocked(listWorkers);

function pool(kind: EndpointName, overrides: Partial<WorkerPool> = {}): WorkerPool {
  return {
    kind,
    endpointId: `ep-${kind}`,
    workersMax: 2,
    queue: { inQueue: 0, inProgress: 0 },
    canTerminateWorker: false,
    workers: [],
    ...overrides,
  };
}

const TRAINING = pool("lora_train", {
  queue: { inQueue: 1, inProgress: 1 },
  workers: [
    {
      id: "f2m6h9l3kc5d",
      status: "running",
      gpu: "NVIDIA A100 80GB PCIe",
      dataCenter: "US-TX-3",
      uptimeSeconds: 1560,
      isStale: false,
      job: { id: "job-1", type: "train", workflowId: "wf-juno", workflowName: "Juno" },
    },
    {
      id: "e5t0r8j2xn7p",
      status: "unhealthy",
      gpu: null,
      dataCenter: null,
      uptimeSeconds: null,
      isStale: false,
      job: null,
    },
  ],
});

function answerWith(pools: Partial<Record<EndpointName, WorkerPool | Error>>) {
  listWorkersMock.mockImplementation(async (kind) => {
    const answer = pools[kind] ?? pool(kind);
    if (answer instanceof Error) throw answer;
    return answer;
  });
}

function renderSection() {
  return render(
    <ToastProvider label="Notifications">
      <WorkersSection />
    </ToastProvider>,
  );
}

const groupRow = (name: string) => screen.getByText(name).closest("tr") as HTMLElement;

beforeEach(() => {
  vi.clearAllMocks();
  answerWith({ lora_train: TRAINING });
});

describe("WorkersSection", () => {
  it("groups workers by pool with GPU, location, state, job and uptime", async () => {
    renderSection();

    expect(await screen.findByText("f2m6h9l3kc5d")).toBeTruthy();
    expect(within(groupRow("Training")).getByText("· 2 workers · queue 1")).toBeTruthy();
    const row = screen.getByText("f2m6h9l3kc5d").closest("tr") as HTMLElement;
    expect(within(row).getByText((_, element) => element?.textContent === "NVIDIA A100 80GB PCIe · US-TX-3" && element.tagName === "TD")).toBeTruthy();
    expect(within(row).getByText("Running")).toBeTruthy();
    expect(within(row).getByRole("link", { name: "Juno" }).getAttribute("href")).toBe("/w/wf-juno");
    expect(within(row).getByText("26 min")).toBeTruthy();
    expect(screen.getByText("Unhealthy")).toBeTruthy();
    expect(screen.getAllByText("No workers up.")).toHaveLength(2);
  });

  it("steps a pool's maximum and shows the new value at once", async () => {
    vi.mocked(setWorkersMax).mockResolvedValue({ workersMax: 3 });
    renderSection();
    await screen.findByText("f2m6h9l3kc5d");

    await userEvent.click(within(groupRow("Training")).getByRole("button", { name: "One more" }));

    expect(setWorkersMax).toHaveBeenCalledWith("lora_train", 3);
  });

  it("says a pool at limit 0 is switched off, and offers no Terminate all for it", async () => {
    answerWith({ lora_train: { ...TRAINING, workersMax: 0 } });
    renderSection();
    await screen.findByText("f2m6h9l3kc5d");

    const row = groupRow("Training");
    expect(within(row).getByText("Switched off. No jobs run until Max is above 0.")).toBeTruthy();
    expect((within(row).getByRole("button", { name: "Terminate all" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("purges an empty queue without asking, and asks before dropping waiting jobs", async () => {
    vi.mocked(purgeQueue).mockResolvedValue({ removed: 0 });
    renderSection();
    await screen.findByText("f2m6h9l3kc5d");

    await userEvent.click(within(groupRow("Image editing")).getByRole("button", { name: "Purge queue" }));
    await waitFor(() => expect(purgeQueue).toHaveBeenCalledWith("qwen_edit"));
    expect(await screen.findByText("Image editing: 0 waiting jobs removed")).toBeTruthy();

    await userEvent.click(within(groupRow("Training")).getByRole("button", { name: "Purge queue" }));
    expect(await screen.findByText("Remove 1 waiting jobs from Training?")).toBeTruthy();
    expect(purgeQueue).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

    // A RunPod failure reads the one RunPod way, beside the pool, and can be re-run.
    vi.mocked(purgeQueue).mockRejectedValueOnce(
      new ApiError({ code: "RUNPOD_REQUEST_FAILED", message: "fetch failed", status: 502 }),
    );
    await userEvent.click(within(groupRow("Image editing")).getByRole("button", { name: "Purge queue" }));
    expect(await within(groupRow("Image editing")).findByText("Can't reach RunPod right now. Try again in a minute.")).toBeTruthy();
    await userEvent.click(within(groupRow("Image editing")).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(purgeQueue).toHaveBeenCalledTimes(3));
  });

  it("terminates a whole pool only after a confirm", async () => {
    vi.mocked(resetEndpointWorkers).mockResolvedValue({
      endpointId: "ep-lora_train",
      workersMaxRestored: 2,
      drainConfirmed: true,
      healthBefore: null,
      healthAfter: null,
    });
    renderSection();
    await screen.findByText("f2m6h9l3kc5d");

    await userEvent.click(within(groupRow("Training")).getByRole("button", { name: "Terminate all" }));
    expect(resetEndpointWorkers).not.toHaveBeenCalled();
    await userEvent.click(await screen.findByRole("button", { name: "Confirm" }));

    await waitFor(() => expect(resetEndpointWorkers).toHaveBeenCalledWith("lora_train"));
    expect(await screen.findByText("Training: all workers terminated")).toBeTruthy();
    // A pool with no workers has nothing to terminate.
    expect(within(groupRow("Test renders")).getByRole("button", { name: "Terminate all" }).hasAttribute("disabled")).toBe(true);
  });

  it("keeps saying a pool is still shutting down after Terminate all ran out of time, with a way to press again", async () => {
    vi.mocked(resetEndpointWorkers).mockResolvedValue({
      endpointId: "ep-lora_train",
      workersMaxRestored: 2,
      drainConfirmed: false,
      healthBefore: null,
      healthAfter: null,
    });
    renderSection();
    await screen.findByText("f2m6h9l3kc5d");

    await userEvent.click(within(groupRow("Training")).getByRole("button", { name: "Terminate all" }));
    await userEvent.click(await screen.findByRole("button", { name: "Confirm" }));

    const notice = await screen.findByText(
      "Some Training workers are still shutting down. They may stop on their own within a minute.",
    );
    expect(screen.queryByText("Training: all workers terminated")).toBe(null);
    await userEvent.click(within(notice.parentElement as HTMLElement).getByRole("button", { name: "Terminate all again" }));
    expect(await screen.findByRole("button", { name: "Confirm" })).toBeTruthy();
  });

  it("offers a per-worker Terminate only where RunPod supports it", async () => {
    renderSection();
    await screen.findByText("f2m6h9l3kc5d");
    expect(screen.queryByRole("button", { name: "Terminate" })).toBe(null);

    answerWith({ lora_train: { ...TRAINING, canTerminateWorker: true } });
    vi.mocked(terminateWorker).mockResolvedValue();
    renderSection();
    const buttons = await screen.findAllByRole("button", { name: "Terminate" });
    expect(buttons).toHaveLength(2);
  });

  it("says which pool RunPod could not answer for, and still lists the others", async () => {
    answerWith({
      lora_train: TRAINING,
      preview: new ApiError({ code: "RUNPOD_REQUEST_FAILED", message: "RunPod responded with 429.", status: 502, correlationId: "corr-7" }),
    });
    renderSection();

    expect(await screen.findByText("f2m6h9l3kc5d")).toBeTruthy();
    const preview = groupRow("Test renders");
    expect(within(preview).getByRole("alert").textContent).toContain("corr-7");
    expect(within(preview).queryByRole("button", { name: "Purge queue" })).toBe(null);
  });

  it("lists the pools that answered while a slow one still loads", async () => {
    let answerEditing: (value: WorkerPool) => void = () => {};
    listWorkersMock.mockImplementation((kind) =>
      kind === "qwen_edit" ? new Promise((resolve) => (answerEditing = resolve)) : Promise.resolve(kind === "lora_train" ? TRAINING : pool(kind)),
    );
    renderSection();

    expect(await screen.findByText("f2m6h9l3kc5d")).toBeTruthy();
    expect(screen.getByText("Still loading…")).toBeTruthy();
    expect(within(groupRow("Image editing")).queryByRole("button", { name: "Purge queue" })).toBe(null);

    answerEditing(pool("qwen_edit"));
    await waitFor(() => expect(screen.queryByText("Still loading…")).toBe(null));
    expect(within(groupRow("Image editing")).getByRole("button", { name: "Purge queue" })).toBeTruthy();
  });

  it("says once that RunPod is unreachable when no pool answers, and tries again on request", async () => {
    const unreachable = new ApiError({ code: "RUNPOD_UNREACHABLE", message: "x", status: 502 });
    answerWith({ qwen_edit: unreachable, lora_train: unreachable, preview: unreachable });
    renderSection();

    expect(await screen.findByText("Can't reach RunPod right now, so workers can't be listed.")).toBeTruthy();
    expect(screen.getAllByText("Not available")).toHaveLength(3);
    expect(screen.queryByText("Can't reach RunPod right now. Try again in a minute.")).toBe(null);

    answerWith({ lora_train: TRAINING });
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("f2m6h9l3kc5d")).toBeTruthy();
    expect(screen.queryByText("Can't reach RunPod right now, so workers can't be listed.")).toBe(null);
  });
});

describe("workers model", () => {
  it("keeps the maximum between 0 and 10", () => {
    expect(steppedMax(0, -1)).toBe(0);
    expect(steppedMax(10, 1)).toBe(10);
    expect(steppedMax(2, 1)).toBe(3);
  });

  it("reads uptime in minutes, then hours", () => {
    expect(formatUptime(null)).toBe(null);
    expect(formatUptime(30)).toBe("<1 min");
    expect(formatUptime(1560)).toBe("26 min");
    expect(formatUptime(7500)).toBe("2 h 5 min");
    expect(formatUptime(7200)).toBe("2 h");
  });
});
