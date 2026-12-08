import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { Textarea } from "@/components/atoms/Textarea";

import { Field } from "./Field";

describe("Field character counter", () => {
  it("is absent unless both the count and the ceiling are known", () => {
    render(
      <Field label="Context" count={12}>
        <Textarea value="" readOnly />
      </Field>,
    );

    expect(screen.queryByText(/characters/)).toBeNull();
  });

  it("reports how much room is left and points the control at it", () => {
    render(
      <Field label="Context" count={12} max={4000}>
        <Textarea value="" readOnly />
      </Field>,
    );

    const counter = screen.getByText("12 / 4000 characters");
    // Described by, not merely adjacent: a counter a screen reader never reaches is a
    // limit the user only discovers when typing stops working.
    expect(screen.getByLabelText("Context").getAttribute("aria-describedby")).toContain(
      counter.getAttribute("id"),
    );
  });

  it("turns destructive at the ceiling, so a full field reads as full", () => {
    render(
      <Field label="Context" count={4000} max={4000}>
        <Textarea value="" readOnly />
      </Field>,
    );

    expect(screen.getByText("4000 / 4000 characters").className).toContain("text-destructive");
  });
});

describe("Field help", () => {
  it("opens on a tap, which a touch screen gives instead of a hover, and closes on the next", async () => {
    const user = userEvent.setup();
    render(
      <Field label="Sample prompt" help="Leave blank to train without sample images.">
        <Textarea value="" readOnly />
      </Field>,
    );

    await user.pointer({ keys: "[TouchA]", target: screen.getByRole("button", { name: "More about this field" }) });
    expect((await screen.findByRole("tooltip")).textContent).toBe("Leave blank to train without sample images.");

    await user.pointer({ keys: "[TouchA]", target: screen.getByRole("button", { name: "More about this field" }) });
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  });
});
