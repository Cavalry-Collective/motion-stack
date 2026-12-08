import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { MenuConfirm, MenuItem, MenuPop, MenuSeparator } from "./MenuPop";

function renderRowMenu({ onRename = vi.fn(), onDelete = vi.fn() } = {}) {
  render(
    <MenuPop trigger={<button type="button">Actions for Mira</button>}>
      <MenuItem onSelect={onRename}>Rename</MenuItem>
      <MenuSeparator />
      <MenuConfirm
        title="Delete Mira and its dataset?"
        confirmLabel="Delete"
        keepLabel="Keep"
        onConfirm={onDelete}
      >
        Delete
      </MenuConfirm>
    </MenuPop>,
  );
  return { onRename, onDelete };
}

async function openMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Actions for Mira" }));
  return screen.findByRole("menu");
}

describe("MenuPop", () => {
  it("runs a plain item and closes", async () => {
    const user = userEvent.setup();
    const { onRename } = renderRowMenu();

    await openMenu(user);
    await user.click(screen.getByRole("menuitem", { name: "Rename" }));

    expect(onRename).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("shows the focus outline on the highlighted item only while the keyboard is in use", async () => {
    const user = userEvent.setup();
    renderRowMenu();

    const menu = await openMenu(user);
    await user.keyboard("{ArrowDown}");
    expect(menu.hasAttribute("data-keyboard")).toBe(true);

    await user.pointer({ target: screen.getByRole("menuitem", { name: "Rename" }) });
    expect(menu.hasAttribute("data-keyboard")).toBe(false);
  });
});

describe("MenuConfirm", () => {
  it("swaps the menu body for a confirmation that names the target, without acting yet", async () => {
    const user = userEvent.setup();
    const { onDelete } = renderRowMenu();

    await openMenu(user);
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));

    expect(screen.getByRole("menu")).toBeTruthy();
    expect(screen.getByRole("group", { name: "Delete Mira and its dataset?" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Delete" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Keep" })).toBeTruthy();
    // Keep first and the filled confirm last, as in the confirm dialog.
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Keep", "Delete"]);
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("puts focus on Keep, so a second Enter cannot delete by accident", async () => {
    const user = userEvent.setup();
    const { onDelete } = renderRowMenu();

    await openMenu(user);
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));

    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Keep" })));
    await user.keyboard("{Enter}");
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("returns to the items on Keep, with the menu still open and focus back on the item", async () => {
    const user = userEvent.setup();
    const { onDelete } = renderRowMenu();

    await openMenu(user);
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));
    // Focus return matters to keyboard users, so Keep is chosen from the keyboard.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Keep" })));
    await user.keyboard("{Enter}");

    expect(screen.getByRole("menu")).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Rename" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Delete Mira and its dataset?" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Delete" })));
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("calls the action once on Confirm and closes the menu", async () => {
    const user = userEvent.setup();
    const { onDelete } = renderRowMenu();

    await openMenu(user);
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));

    expect(onDelete).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("starts from the items again the next time the menu opens", async () => {
    const user = userEvent.setup();
    renderRowMenu();

    await openMenu(user);
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    await openMenu(user);
    expect(screen.getByRole("menuitem", { name: "Rename" })).toBeTruthy();
  });
});
