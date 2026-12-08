import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Select } from "./Select";

/**
 * These assert the class list rather than pixels because the failure they guard against
 * is invisible in a diff and silent at runtime: tailwind-merge treats an unrecognised
 * utility as a conflict and deletes it (lib/cn.ts, root CLAUDE.md Learnings). The select
 * looked native for exactly that kind of reason once already.
 */
describe("Select", () => {
  const classesOf = (ui: React.ReactNode) => {
    render(ui);
    return (screen.getByRole("combobox").getAttribute("class") ?? "").split(/\s+/);
  };

  it("resets the browser's own control so the shared shape is what shows", () => {
    expect(classesOf(<Select aria-label="s" />)).toContain("appearance-none");
  });

  it("keeps the chevron background alongside the surface colour — different groups, both must survive cn()", () => {
    const classes = classesOf(<Select aria-label="s" />);
    expect(classes).toContain("bg-(image:--select-chevron)");
    expect(classes).toContain("bg-card");
  });

  it("reserves room for the chevron on the right while the shared inset still sets the left", () => {
    const classes = classesOf(<Select aria-label="s" size="sm" />);
    expect(classes).toContain("pr-5");
    // sm's own px-2 still supplies the left inset; only the right is overridden.
    expect(classes).toContain("px-2");
  });

  it("still lets a caller override, so this is a default and not a lock", () => {
    const classes = classesOf(<Select aria-label="s" className="pr-3" />);
    expect(classes).toContain("pr-3");
    expect(classes).not.toContain("pr-5");
  });
});
