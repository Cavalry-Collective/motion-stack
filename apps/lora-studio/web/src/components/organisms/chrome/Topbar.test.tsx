import { screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SessionProvider } from "@/components/organisms/auth/SessionProvider";
import { getSignInStatus } from "@/services/auth";
import { listJobsInFlight } from "@/services/jobs";
import { AppShell } from "@/components/templates/AppShell";
import { renderRouted as render } from "@/test-utils";


vi.mock("@/services/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/auth")>()),
  getSignInStatus: vi.fn(),
}));
vi.mock("@/services/jobs", () => ({
  listJobsInFlight: vi.fn(() => Promise.resolve([])),
  terminateJob: vi.fn(() => Promise.resolve()),
}));

const getSignInStatusMock = vi.mocked(getSignInStatus);
const listJobsInFlightMock = vi.mocked(listJobsInFlight);

beforeEach(() => vi.clearAllMocks());

/**
 * The bar is the app's one piece of persistent chrome, so what it does *before* the
 * boot probe answers decides whether a reload starts on a blank document.
 */
describe("Topbar during the boot session probe", () => {
  it("is on screen with its wordmark before the probe answers", () => {
    getSignInStatusMock.mockReturnValue(new Promise(() => {}));

    render(
      <SessionProvider>
        <AppShell>
          <span />
        </AppShell>
      </SessionProvider>,
    );

    expect(screen.getByRole("link", { name: "Motion Stack LoRA Studio" })).toBeTruthy();
    // …but nothing in it calls the API without a session to call with.
    expect(listJobsInFlightMock).not.toHaveBeenCalled();
  });

  it("steps aside once the probe says there is no session", async () => {
    getSignInStatusMock.mockResolvedValue("signed-out");

    render(
      <SessionProvider>
        <AppShell>
          <span />
        </AppShell>
      </SessionProvider>,
    );

    await waitFor(() => expect(screen.queryByRole("link", { name: "Motion Stack LoRA Studio" })).toBe(null));
    expect(listJobsInFlightMock).not.toHaveBeenCalled();
  });

  it("starts the jobs light once there is a session", async () => {
    getSignInStatusMock.mockResolvedValue("signed-in");

    render(
      <SessionProvider>
        <AppShell>
          <span />
        </AppShell>
      </SessionProvider>,
    );

    await waitFor(() => expect(listJobsInFlightMock).toHaveBeenCalled());
    expect(screen.getByRole("link", { name: "Motion Stack LoRA Studio" })).toBeTruthy();
  });
});

describe("Topbar contents", () => {
  it("carries no worker counters and no section links beside the wordmark", async () => {
    getSignInStatusMock.mockResolvedValue("signed-in");

    render(
      <SessionProvider>
        <AppShell>
          <span />
        </AppShell>
      </SessionProvider>,
    );

    await waitFor(() => expect(listJobsInFlightMock).toHaveBeenCalled());
    expect(screen.queryByRole("navigation", { name: "Main" })).toBe(null);
    expect(screen.queryByText(/workers?/i)).toBe(null);
    // The shell's own skip link is not part of the bar.
    expect(
      screen.getAllByRole("link").map((link) => link.textContent).filter((text) => text !== "Skip to content"),
    ).toEqual(["Motion Stack LoRA Studio"]);
  });
});
