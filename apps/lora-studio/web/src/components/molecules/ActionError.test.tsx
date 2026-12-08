import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { en } from "@/i18n/en";
import { ApiError } from "@/services/api-error";

import { ActionError } from "./ActionError";

describe("ActionError", () => {
  it("announces the action's own copy for a server failure, and re-runs it on Try again", async () => {
    const retry = vi.fn();
    render(
      <ActionError
        error={new ApiError({ code: "INTERNAL_ERROR", message: "Something went wrong.", status: 500, correlationId: "corr-9" })}
        fallbackKey="dataset.save_error"
        onRetry={retry}
      />,
    );

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(en["dataset.save_error"]);
    expect(alert.textContent).not.toContain("Something went wrong.");
    expect(alert.textContent).toContain("corr-9");

    await userEvent.setup().click(screen.getByRole("button", { name: en["error.retry"] }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("offers no Try again when the action cannot be re-run as it was", () => {
    render(<ActionError error={new Error("boom")} fallbackKey="error.unexpected" />);

    expect(screen.getByRole("alert").textContent).toBe(en["error.unexpected"]);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
