import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { TabBar } from "./TabBar";

type Section = "dataset" | "train" | "test";

const OPTIONS = [
  { value: "dataset", label: "Dataset" },
  { value: "train", label: "Train" },
  { value: "test", label: "Test" },
] as const;

function Harness({ trailing }: { trailing?: React.ReactNode }) {
  const [value, setValue] = useState<Section>("dataset");
  return (
    <>
      <TabBar label="Stage" options={OPTIONS} value={value} onChange={setValue} panelId="panel" trailing={trailing} />
      <div id="panel" role="tabpanel">
        {value}
      </div>
    </>
  );
}

describe("TabBar", () => {
  it("selects a tab on click and moves with the arrow keys", () => {
    render(<Harness />);

    fireEvent.click(screen.getByRole("tab", { name: "Train" }));
    expect(screen.getByRole("tab", { name: "Train" }).getAttribute("aria-selected")).toBe("true");

    fireEvent.keyDown(screen.getByRole("tab", { name: "Train" }), { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Test" }).getAttribute("aria-selected")).toBe("true");

    fireEvent.keyDown(screen.getByRole("tab", { name: "Test" }), { key: "Home" });
    expect(screen.getByRole("tab", { name: "Dataset" }).getAttribute("aria-selected")).toBe("true");
  });

  it("moves focus with the selection, so repeated arrows walk every tab", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    screen.getByRole("tab", { name: "Dataset" }).focus();
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Test" }).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Test" }));

    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Dataset" }));
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Test" }));
  });

  it("underlines the active tab in the foreground colour, never the primary red", () => {
    render(<Harness />);
    const active = (screen.getByRole("tab", { name: "Dataset" }).getAttribute("class") ?? "").split(/\s+/);

    expect(active).toContain("border-foreground");
    expect(active.some((name) => name.includes("primary"))).toBe(false);
  });

  it("renders the trailing slot in the row but outside the tab list", () => {
    render(<Harness trailing={<button type="button">Grid view</button>} />);

    const trailing = screen.getByRole("button", { name: "Grid view" });
    expect(screen.getByRole("tablist", { name: "Stage" }).contains(trailing)).toBe(false);
    expect(screen.getAllByRole("tab")).toHaveLength(3);
  });
});
