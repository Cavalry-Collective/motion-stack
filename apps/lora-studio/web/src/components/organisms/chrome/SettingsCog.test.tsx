import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "@/i18n";
import { setThemePreference } from "@/lib/theme";
import { renderRouted as render } from "@/test-utils";

import { SettingsCog } from "./SettingsCog";

beforeEach(() => {
  localStorage.clear();
  setLocale("en");
  // jsdom has no matchMedia; resolving the "auto" preference goes through it.
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  );
  setThemePreference("auto");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function openMenu(name: string | RegExp) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name }));
  return user;
}

describe("SettingsCog", () => {
  it("opens Settings from the top of the menu, the header's only way there", async () => {
    render(<SettingsCog onSignOut={vi.fn()} signingOut={false} />);
    await openMenu("Settings and account");

    const item = screen.getByRole("menuitem", { name: "Settings" });
    expect(item.getAttribute("href")).toBe("/settings");
    expect(screen.getAllByRole("menuitem")[0]).toBe(item);
  });

  it("holds only Settings and Sign out; theme and language moved to Settings → Appearance", async () => {
    render(<SettingsCog onSignOut={vi.fn()} signingOut={false} />);
    await openMenu("Settings and account");

    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Settings", "Sign out"]);
    expect(screen.queryByRole("menuitemradio")).toBe(null);
  });

  it("signs out from the menu, so the header carries no separate sign-out control", async () => {
    const onSignOut = vi.fn();
    render(<SettingsCog onSignOut={onSignOut} signingOut={false} />);
    const user = await openMenu("Settings and account");

    await user.click(screen.getByRole("menuitem", { name: "Sign out" }));

    expect(onSignOut).toHaveBeenCalledOnce();
    // Still open, so the in-flight label that follows is on screen.
    expect(screen.getByRole("menu")).toBeTruthy();
  });

  it("says a failed sign-out inside the menu, under Sign out, and drops it once the menu closes", async () => {
    const onDismiss = vi.fn();
    render(<SettingsCog onSignOut={vi.fn()} signingOut={false} signOutFailed onDismissSignOutError={onDismiss} />);
    const user = await openMenu("Settings and account");

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("Couldn't sign out. Check your connection and try again.");
    expect(screen.getByRole("menu").contains(alert)).toBe(true);
    expect(onDismiss).not.toHaveBeenCalled();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(onDismiss).toHaveBeenCalled());
  });

  it("shows the in-flight label and refuses a second click while signing out", async () => {
    const onSignOut = vi.fn();
    render(<SettingsCog onSignOut={onSignOut} signingOut={true} />);
    await openMenu("Settings and account");

    const item = screen.getByRole("menuitem", { name: "Signing out…" });
    expect(item.getAttribute("aria-disabled")).toBe("true");
  });
});
