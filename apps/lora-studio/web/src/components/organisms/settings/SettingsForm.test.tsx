import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/services/api-error";
import { changePassword, getSettings, testToken, updateSettings } from "@/services/settings";
import { getWorkflow } from "@/services/workflows";
import type { WorkflowDetail } from "@/services/workflows";
import type { Settings } from "@/services/settings";
import { setLocale } from "@/i18n";
import { SettingsPage } from "@/pages/SettingsPage";
import { setThemePreference } from "@/lib/theme";
import { renderRouted as render } from "@/test-utils";

import { SettingsForm } from "./SettingsForm";

vi.mock("@/services/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/settings")>()),
  getSettings: vi.fn(),
  testToken: vi.fn(),
  updateSettings: vi.fn(),
  changePassword: vi.fn(),
}));

// Access also shows two-step sign-in, which has its own tests (TwoFactorSection.test.tsx).
vi.mock("@/services/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/auth")>()),
  getTwoFactorStatus: vi.fn(() => Promise.resolve({ enrolled: true, enrolledAt: null, recoveryCodesLeft: 10 })),
}));

vi.mock("@/services/workflows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/workflows")>()),
  getWorkflow: vi.fn(),
}));

const getSettingsMock = vi.mocked(getSettings);
const testTokenMock = vi.mocked(testToken);
const updateSettingsMock = vi.mocked(updateSettings);

const SETTINGS: Settings = {
  tokens: {
    runpod: { present: true, last4: "9c41" },
    civitai: { present: false, last4: null },
    tensorart: { present: false, last4: null },
    gemini: { present: true, last4: "1f0a" },
  },
  endpoints: {
    qwen_edit: { value: "ep-qwen", source: "settings" },
    lora_train: { value: "ep-train", source: "settings" },
    preview: { value: "ep-preview", source: "settings" },
  },
  defaults: {},
};

beforeEach(() => {
  vi.clearAllMocks();
  getSettingsMock.mockResolvedValue(SETTINGS);
  testTokenMock.mockResolvedValue({ ok: true, detail: "Key accepted." });
});

async function renderAt(route: string) {
  const rendered = render(<SettingsForm />, { route });
  // The rail is on screen before the settings are, so a section's own content is what
  // says the load has landed.
  await waitFor(() => expect(screen.queryByRole("status")).toBe(null));
  return rendered;
}

const SDXL_RECIPE = {
  epochs: 12, repeats: 6, lr: 0.0001, network_dim: 16, alpha: 16, resolution: 1024, batch_size: 1,
  save_every: 3, scheduler: "constant", optimizer: "adamw8bit", precision: "bf16", sample_prompt: "",
};
const RECOMMENDED_SDXL = { ...SDXL_RECIPE, epochs: 10, repeats: 10, save_every: 2 };

/** A row as the backend answers it: the recipe filled in, and the recommendations beside it. */
const TRAINED: Settings = {
  ...SETTINGS,
  defaults: {
    training_params_sdxl: SDXL_RECIPE,
    training_params_flux: RECOMMENDED_SDXL,
    training_params_krea: RECOMMENDED_SDXL,
    caption_prompt_sdxl: "my tags",
    edit_model: "qwen-image-edit-2511-int8",
  },
  recommended: { training_params_sdxl: RECOMMENDED_SDXL, caption_prompt_sdxl: "Write concise tags." },
};

describe("SettingsForm while its settings load", () => {
  it("puts the rail and the section's own heading up straight away, skeletoning only the fields", async () => {
    getSettingsMock.mockReturnValue(new Promise(() => {}));

    render(<SettingsForm />, { route: "/settings?section=training" });

    expect(screen.getByRole("navigation", { name: "Settings sections" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Training" })).toBeTruthy();
    expect(screen.getByRole("status")).toBeTruthy();
    // Which section is showing comes from the URL, so its heading is known before the
    // request goes out — a placeholder there would hide text the app already has.
    expect(screen.getByRole("heading", { name: "Training" })).toBeTruthy();
    // The values are what nobody has read yet, so no field has landed.
    expect(screen.queryByRole("spinbutton")).toBe(null);
    expect(screen.queryByRole("textbox")).toBe(null);
  });
});

describe("SettingsForm sections", () => {
  it("shows only the section the URL names", async () => {
    await renderAt("/settings?section=training");

    expect(screen.getByRole("heading", { name: "Training" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Connections" })).toBe(null);
    expect(screen.queryByRole("heading", { name: "Access password" })).toBe(null);
  });

  it("opens on Generate dataset: planner and editor, shared and per-type planner, trigger word", async () => {
    await renderAt("/settings");

    expect(screen.getByRole("heading", { name: "Generate dataset" })).toBeTruthy();
    expect(screen.getByLabelText("Planner provider")).toBeTruthy();
    expect(screen.getByLabelText("Image edit model")).toBeTruthy();
    expect(screen.getByLabelText("Planner instructions (all types)")).toBeTruthy();
    expect(screen.getByLabelText("Planner instructions · Character")).toBeTruthy();
    expect(screen.getByLabelText("Trigger word instructions")).toBeTruthy();
    // Image size is not a setting (FR-015).
    expect(screen.queryByLabelText(/image size/i)).toBe(null);
    // Every prompt box reads at body size, not caption size.
    expect(screen.getByLabelText("Planner instructions (all types)").className).toContain("text-200");
  });

  it("shows the image edit model in use and offers every model the server accepts", async () => {
    getSettingsMock.mockResolvedValue(TRAINED);
    await renderAt("/settings");

    const select = screen.getByLabelText("Image edit model") as HTMLSelectElement;
    expect(select.selectedOptions[0].textContent).toBe("Qwen 2511 (int8)");
    expect(select.options).toHaveLength(9);

    await userEvent.selectOptions(select, "qwen-image-edit-2511-fp8");
    expect(screen.getByRole("button", { name: "Save changes" }).hasAttribute("disabled")).toBe(false);
  });

  it.each(["plan", "trigger", "prompts"])("maps the old %s bookmark onto Generate dataset", async (legacy) => {
    await renderAt(`/settings?section=${legacy}`);

    expect(screen.getByRole("heading", { name: "Generate dataset" })).toBeTruthy();
  });

  it("puts the family switch on the box it changes, and follows the type and family from the URL", async () => {
    getSettingsMock.mockResolvedValue(TRAINED);
    await renderAt("/settings?section=captions&type=pose&family=flux");

    expect(screen.getByRole("tab", { name: "Pose", selected: true })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Flux", checked: true })).toBeTruthy();
    expect(screen.getByLabelText("What to caption · Pose")).toBeTruthy();
    // The type tab row holds only types; the switch sits on the caption form box.
    expect(within(screen.getByRole("tablist")).queryByRole("radio")).toBe(null);
    const form = screen.getByLabelText("Caption form") as HTMLTextAreaElement;
    expect(within(form.parentElement as HTMLElement).getByRole("radio", { name: "SDXL" })).toBeTruthy();

    await userEvent.click(screen.getByRole("tab", { name: "Clothing" }));
    expect(await screen.findByLabelText("What to caption · Clothing")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Flux", checked: true })).toBeTruthy();

    await userEvent.click(screen.getByRole("radio", { name: "SDXL" }));
    await waitFor(() => expect((screen.getByLabelText("Caption form") as HTMLTextAreaElement).value).toBe("my tags"));
  });

  it("brings a saved prompt back to the recommended text, as a draft Cancel can undo", async () => {
    getSettingsMock.mockResolvedValue(TRAINED);
    await renderAt("/settings?section=captions&family=sdxl");

    const form = screen.getByLabelText("Caption form") as HTMLTextAreaElement;
    expect(form.value).toBe("my tags");
    const resets = screen.getAllByRole("button", { name: "Reset to recommended" });
    // Only prompts with a recommendation offer it; this row sent one for the SDXL form.
    expect(resets).toHaveLength(1);

    await userEvent.click(resets[0]);
    expect(form.value).toBe("Write concise tags.");
    expect(resets[0].hasAttribute("disabled")).toBe(true);
    expect(await screen.findByRole("img", { name: "Unsaved changes" })).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(form.value).toBe("my tags");
  });

  it("offers Coverage axes for the six non-character types, with Reset to recommended", async () => {
    await renderAt("/settings?section=axes");

    expect(screen.getByRole("heading", { name: "Coverage axes" })).toBeTruthy();
    const tabs = screen.getAllByRole("tab").map((tab) => tab.textContent);
    expect(tabs).toEqual(["Clothing", "Expression", "Pose", "Camera angle", "Object", "Location"]);
    expect(screen.getByDisplayValue("wearer")).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Values" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reset to recommended" })).toBeTruthy();
  });

  it("toggles which values a plan starts on, and Reset to recommended brings the catalogue back", async () => {
    await renderAt("/settings?section=coverage-axes&type=clothing");

    const slim = screen.getByRole("button", { name: "Pick slim woman, East Asian by default" });
    const petite = screen.getByRole("button", { name: "Pick petite woman, Black by default" });
    expect(slim.getAttribute("aria-pressed")).toBe("true");
    expect(petite.getAttribute("aria-pressed")).toBe("false");

    await userEvent.click(petite);
    expect(screen.getByRole("button", { name: "Pick petite woman, Black by default" }).getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(screen.getByRole("img", { name: "Unsaved changes" })).toBeTruthy());

    await userEvent.click(screen.getByRole("button", { name: "Reset to recommended" }));
    expect(screen.getByRole("button", { name: "Pick petite woman, Black by default" }).getAttribute("aria-pressed")).toBe("false");
    await waitFor(() => expect(screen.queryByRole("img", { name: "Unsaved changes" })).toBe(null));

    // A value keeps its commas, in the shape the built-in values have.
    await userEvent.type(screen.getAllByLabelText("Values")[0], "tall man, Pacific Islander{Enter}");
    expect(screen.getByRole("button", { name: "Remove tall man, Pacific Islander" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove Pacific Islander" })).toBe(null);
  });

  it("holds the save while an axis with values has no name, and names the empty field", async () => {
    await renderAt("/settings?section=coverage-axes&type=clothing");
    const rows = screen.getAllByLabelText("Axis name").length;

    await userEvent.click(screen.getByRole("button", { name: "Add axis" }));
    await userEvent.type(screen.getAllByLabelText("Values")[rows], "red{Enter}");
    expect(screen.queryByText("Name this axis")).toBe(null);

    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(updateSettingsMock).not.toHaveBeenCalled();
    expect(await screen.findByText("Name this axis")).toBeTruthy();
    const name = screen.getAllByLabelText("Axis name")[rows];
    await waitFor(() => expect(document.activeElement).toBe(name));

    await userEvent.type(name, "colour");
    expect(screen.queryByText("Name this axis")).toBe(null);
  });

  it("sets the theme and language in Appearance, which act at once", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    );
    await renderAt("/settings?section=appearance");

    expect(screen.queryByRole("button", { name: "Save changes" })).toBe(null);
    await userEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem("lora-studio.theme")).toBe("dark");

    await userEvent.click(screen.getByRole("radio", { name: "中文" }));
    expect(localStorage.getItem("lora-studio.locale")).toBe("cn");
    // The theme options follow the language without a reload.
    expect(await screen.findByRole("radio", { name: "跟随系统" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "深色" })).toBeTruthy();
    setLocale("en");
    setThemePreference("auto");
    vi.unstubAllGlobals();
  });

  it("drops the page-level Save on the password section, which saves on its own", async () => {
    await renderAt("/settings?section=access");

    expect(screen.getByRole("button", { name: "Change password" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save changes" })).toBe(null);
  });

  it("checks the confirmation once it is left, says other devices are signed out, and confirms the change beside its button", async () => {
    vi.mocked(changePassword).mockResolvedValue(undefined);
    await renderAt("/settings?section=access");

    await userEvent.type(screen.getByLabelText("Current password"), "old-password");
    await userEvent.type(screen.getByLabelText("New shared password"), "new-password");
    const confirmField = screen.getByLabelText("Confirm new password");
    await userEvent.type(confirmField, "n");
    expect(screen.queryByText("Passwords don't match.")).toBe(null);
    await userEvent.tab();
    expect(screen.getByText("Passwords don't match.")).toBeTruthy();
    await userEvent.type(confirmField, "ew-password");
    expect(screen.queryByText("Passwords don't match.")).toBe(null);

    await userEvent.click(screen.getByRole("button", { name: "Change password" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Change the shared password?")).toBeTruthy();
    expect(within(dialog).getByText("Every other device is signed out. This one stays signed in.")).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(changePassword).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Change password" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Change password" }));
    await waitFor(() => expect(changePassword).toHaveBeenCalledWith({ current: "old-password", next: "new-password" }));
    expect(await screen.findByText("Password changed")).toBeTruthy();

    await userEvent.type(screen.getByLabelText("Current password"), "x");
    expect(screen.queryByText("Password changed")).toBe(null);

    // A password typed once is never sent: an empty confirmation stops the change.
    await userEvent.type(screen.getByLabelText("New shared password"), "another-password");
    await userEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect(screen.getByText("Enter the password again to confirm it.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText("Confirm new password"));
    expect(screen.queryByRole("alertdialog")).toBe(null);
    expect(changePassword).toHaveBeenCalledTimes(1);
  });

  it("says what each empty field needs, a new password too short at its field, and a wrong current one under Current password", async () => {
    vi.mocked(changePassword).mockRejectedValue(
      new ApiError({ code: "INVALID_PASSWORD", message: "ignored", status: 401 }),
    );
    await renderAt("/settings?section=access");

    // The button is always ready; pressing it with nothing typed says what is missing.
    await userEvent.click(screen.getByRole("button", { name: "Change password" }));
    const currentRequired = screen.getByText("Enter your current password.");
    expect(screen.getByLabelText("Current password").getAttribute("aria-describedby")).toBe(currentRequired.id);
    expect(screen.getByText("Enter a password.")).toBeTruthy();
    expect(screen.getByText("Enter the password again to confirm it.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText("Current password"));
    expect(screen.queryByRole("alertdialog")).toBe(null);

    await userEvent.type(screen.getByLabelText("Current password"), "old-password");
    expect(screen.queryByText("Enter your current password.")).toBe(null);
    await userEvent.type(screen.getByLabelText("New shared password"), "abc");
    await userEvent.tab();
    expect(screen.getByText("Use at least 8 characters.")).toBeTruthy();
    await userEvent.type(screen.getByLabelText("Confirm new password"), "abc");
    await userEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect(screen.queryByRole("alertdialog")).toBe(null);
    expect(changePassword).not.toHaveBeenCalled();

    await userEvent.type(screen.getByLabelText("New shared password"), "defgh");
    expect(screen.queryByText("Use at least 8 characters.")).toBe(null);
    await userEvent.type(screen.getByLabelText("Confirm new password"), "defgh");
    await userEvent.click(screen.getByRole("button", { name: "Change password" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Change password" }));
    const rejected = await screen.findByText("That password didn't work. Check the current password.");
    expect(screen.getByLabelText("Current password").getAttribute("aria-describedby")).toBe(rejected.id);
    expect(screen.queryByText("Couldn't change the password. Try again.")).toBe(null);

    await userEvent.type(screen.getByLabelText("Current password"), "x");
    expect(screen.queryByText("That password didn't work. Check the current password.")).toBe(null);
  });

  it("keeps the page-level Save on sections it governs", async () => {
    await renderAt("/settings?section=training");

    expect(screen.getByRole("button", { name: "Save changes" })).toBeTruthy();
  });

  it("marks the rail entry holding unsaved edits, since its section may be hidden", async () => {
    await renderAt("/settings?section=training");

    expect(screen.queryByRole("img", { name: "Unsaved changes" })).toBe(null);

    await userEvent.type(screen.getByLabelText("Save every N epochs"), "5");

    await waitFor(() => expect(screen.getByRole("img", { name: "Unsaved changes" })).toBeTruthy());
  });
});

describe("saving Settings", () => {
  it("saves, keeps a value typed while the save was out, and says so until the next edit", async () => {
    getSettingsMock.mockResolvedValue(TRAINED);
    let answer: (settings: Settings) => void = () => {};
    updateSettingsMock.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await renderAt("/settings?section=training&family=sdxl");

    const epochs = screen.getByLabelText("Epochs");
    await userEvent.clear(epochs);
    await userEvent.type(epochs, "20");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(updateSettingsMock).toHaveBeenCalledWith({ defaults: { training_params_sdxl: { epochs: 20 } } });

    // Repeats 6 -> 8 while the request is out.
    const repeats = screen.getByLabelText("Repeats");
    await userEvent.clear(repeats);
    await userEvent.type(repeats, "8");
    answer({ ...TRAINED, defaults: { ...TRAINED.defaults, training_params_sdxl: { ...SDXL_RECIPE, epochs: 20 } } });

    await waitFor(() => expect(screen.getByRole("button", { name: "Save changes" }).getAttribute("aria-busy")).toBe(null));
    expect((screen.getByLabelText("Repeats") as HTMLInputElement).value).toBe("8");
    expect((screen.getByLabelText("Epochs") as HTMLInputElement).value).toBe("20");
    // The typed value is still unsaved, so there is no "saved" line yet.
    expect(screen.queryByText("Changes saved")).toBe(null);

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    updateSettingsMock.mockResolvedValue(TRAINED);
    await userEvent.clear(repeats);
    await userEvent.type(repeats, "7");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    // Said beside the button that was pressed.
    const saved = await screen.findByText("Changes saved");
    expect(saved.parentElement?.contains(screen.getByRole("button", { name: "Save changes" }))).toBe(true);
    await userEvent.type(screen.getByLabelText("Alpha"), "6");
    expect(screen.queryByText("Changes saved")).toBe(null);
  });

  it("names the allowed range on a field the worker would reject, and sends nothing", async () => {
    getSettingsMock.mockResolvedValue(TRAINED);
    await renderAt("/settings?section=training&family=sdxl");

    // A value that passes through invalid prefixes raises nothing while it is typed,
    // even in a field that was left before.
    const lr = screen.getByLabelText("Learning rate");
    await userEvent.click(lr);
    await userEvent.tab();
    await userEvent.clear(lr);
    for (const character of "0.00005") {
      await userEvent.type(lr, character);
      expect(screen.queryByText("Enter a number from 0.0000001 to 0.01.")).toBe(null);
    }
    await userEvent.clear(lr);
    await userEvent.type(lr, "0.5");
    await userEvent.tab();
    expect(screen.getByText("Enter a number from 0.0000001 to 0.01.")).toBeTruthy();
    // An error that showed stays while the value is retyped, until it turns valid.
    await userEvent.clear(lr);
    await userEvent.type(lr, "0.00");
    expect(screen.getByText("Enter a number from 0.0000001 to 0.01.")).toBeTruthy();
    await userEvent.type(lr, "5");
    expect(screen.queryByText("Enter a number from 0.0000001 to 0.01.")).toBe(null);
    await userEvent.clear(lr);
    expect(screen.queryByText("Enter a number from 0.0000001 to 0.01.")).toBe(null);
    await userEvent.type(lr, "0.0001");
    await userEvent.tab();

    const epochs = screen.getByLabelText("Epochs");
    await userEvent.clear(epochs);
    await userEvent.type(epochs, "999");
    expect(screen.queryByText("Enter a whole number from 1 to 200.")).toBe(null);
    await userEvent.tab();
    expect(screen.getByText("Enter a whole number from 1 to 200.")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(updateSettingsMock).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(epochs));

    await userEvent.clear(epochs);
    await userEvent.type(epochs, "20");
    expect(screen.queryByText("Enter a whole number from 1 to 200.")).toBe(null);

    // A rejection the form did not foresee still lands on the field it names.
    updateSettingsMock.mockRejectedValue(
      new ApiError({
        code: "VALIDATION_FAILED",
        message: "The request was not valid.",
        status: 400,
        details: [{ field: "defaults.training_params_sdxl.lr", message: "Too big" }],
      }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Enter a number from 0.0000001 to 0.01.")).toBeTruthy();
    expect(screen.queryByText("Couldn't save your changes.")).toBe(null);
  });

  it("brings the training recipe back to the recommended one, as a draft Cancel can undo", async () => {
    getSettingsMock.mockResolvedValue(TRAINED);
    await renderAt("/settings?section=training&family=sdxl");

    await userEvent.click(screen.getByRole("button", { name: "Reset to recommended" }));
    expect((screen.getByLabelText("Epochs") as HTMLInputElement).value).toBe("10");
    expect((screen.getByLabelText("Repeats") as HTMLInputElement).value).toBe("10");
    expect(screen.getByRole("button", { name: "Reset to recommended" }).hasAttribute("disabled")).toBe(true);
    expect(await screen.findByRole("img", { name: "Unsaved changes" })).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect((screen.getByLabelText("Epochs") as HTMLInputElement).value).toBe("12");
    // Blank means no sample images, and the field says so.
    expect(screen.getByText("(optional)")).toBeTruthy();
  });

  it("asks before leaving Settings with unsaved edits, and lets the user stay", async () => {
    const { router } = await renderAt("/settings?section=listing");
    await userEvent.type(screen.getByLabelText("Listing prompt"), "x");

    // Moving between sections keeps the shared draft, so it is not held.
    await router.navigate("/settings?section=training");
    expect(screen.queryByRole("alertdialog")).toBe(null);

    await router.navigate("/workflows");
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Your edits in Model listing are not saved yet.")).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect(router.state.location.pathname).toBe("/settings");

    await router.navigate("/workflows");
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Discard and leave" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/workflows"));
  });
});

describe("SettingsForm load states", () => {
  it("shows a loading status while settings are on the wire", () => {
    getSettingsMock.mockReturnValue(new Promise(() => {}));
    render(<SettingsForm />, { route: "/settings" });

    expect(screen.getByRole("status")).toBeTruthy();
  });

  it("shows a retryable error state when the first load fails", async () => {
    getSettingsMock.mockRejectedValue(new Error("boom"));
    render(<SettingsForm />, { route: "/settings" });

    expect(await screen.findByText("Couldn't load settings.")).toBeTruthy();
    // Try again shows it is working at once, and a second press sends nothing more.
    getSettingsMock.mockReturnValue(new Promise(() => {}));
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByRole("button", { name: "Try again" }).getAttribute("aria-busy")).toBe("true");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(getSettingsMock).toHaveBeenCalledTimes(2);
    // The rail stays, and a section that needs no settings still opens.
    await userEvent.click(screen.getByRole("link", { name: "Appearance" }));
    expect(await screen.findByRole("radio", { name: "Dark" })).toBeTruthy();
  });
});

describe("token Test button", () => {
  it("tests the saved token while the field is untouched", async () => {
    await renderAt("/settings?section=connections");

    const runpodTest = screen.getAllByRole("button", { name: "Test" })[0];
    expect(runpodTest.hasAttribute("disabled")).toBe(false);

    await userEvent.click(runpodTest);
    await waitFor(() => expect(testTokenMock).toHaveBeenCalledWith("runpod"));
    expect(await screen.findByText("Connected")).toBeTruthy();

    // A second test replaces the old verdict while it runs, rather than showing both.
    let answer: (result: { ok: boolean; detail: string }) => void = () => {};
    testTokenMock.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await userEvent.click(screen.getAllByRole("button", { name: "Test" })[0]);
    expect(screen.getByText("Checking the saved key…")).toBeTruthy();
    expect(screen.queryByText("Connected")).toBe(null);
    answer({ ok: true, detail: "Key accepted." });
    expect(await screen.findByText("Connected")).toBeTruthy();
    expect(screen.queryByText("Checking the saved key…")).toBe(null);
  });

  it("refuses to test an unsaved value, rather than reporting on the old token", async () => {
    await renderAt("/settings?section=connections");

    await userEvent.click(screen.getAllByRole("button", { name: "Edit" })[0]);
    const box = screen.getByLabelText("API key") as HTMLInputElement;
    expect(document.activeElement).toBe(box);
    await userEvent.type(box, "not-a-real-key");

    expect(screen.getAllByRole("button", { name: "Test" })[0].hasAttribute("disabled")).toBe(true);
    expect(
      screen.getByText(
        "Test checks the saved key, not what's in the box. Save your changes, then test.",
      ),
    ).toBeTruthy();
    expect(testTokenMock).not.toHaveBeenCalled();

    // The pasted key can be checked, and backed out of without touching the rest.
    expect(box.type).toBe("password");
    await userEvent.click(screen.getByRole("button", { name: "Show key" }));
    expect(box.type).toBe("text");
    await userEvent.click(screen.getByRole("button", { name: "Hide key" }));
    expect(box.type).toBe("password");
    // The row's own Cancel comes before the page's.
    await userEvent.click(screen.getAllByRole("button", { name: "Cancel" })[0]);
    expect((screen.getByLabelText("API key") as HTMLInputElement).value).toBe("•••• 9c41");
    expect(screen.queryByRole("img", { name: "Unsaved changes" })).toBe(null);

    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    await userEvent.type(screen.getByLabelText("API key"), "abc{Escape}");
    expect((screen.getByLabelText("API key") as HTMLInputElement).value).toBe("•••• 9c41");
  });

  it("offers Add key and no Test where no key is saved, opened from a LoRA's Connect with a way back", async () => {
    vi.mocked(getWorkflow).mockResolvedValue({ id: "wf-1", name: "Ava" } as WorkflowDetail);
    // Connect on a Publish page names the site's tab and the page to return to.
    render(<SettingsPage />, { route: "/settings?section=connections&platform=tensorart&from=%2Fw%2Fwf-1%2Fpublish" });
    expect(await screen.findByRole("tab", { name: "TensorArt", selected: true })).toBeTruthy();
    const back = await screen.findByRole("link", { name: "Back to Ava · Publish" });
    expect(back.getAttribute("href")).toBe("/w/wf-1/publish");

    expect(screen.getByPlaceholderText("No key saved")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Test" })).toBe(null);
    await userEvent.click(screen.getByRole("button", { name: "Add key" }));
    expect(screen.getByPlaceholderText("Paste a new key")).toBeTruthy();
  });

  it.each([
    ["the provider refused the key", { ok: false, detail: "x", reason: "rejected" }, "Key rejected", "RunPod refused this key. Paste a new key, save, then test again."],
    ["the provider could not be reached", { ok: false, detail: "x", reason: "unreachable" }, "Test didn't run", "Couldn't reach RunPod. Try again in a few minutes."],
    ["our server failed", new ApiError({ code: "INTERNAL_ERROR", message: "boom", status: 500 }), "Test didn't run", "Something went wrong on our side. Try again."],
    ["the session ended", new ApiError({ code: "NOT_AUTHENTICATED", message: "Sign in again.", status: 401 }), "Test didn't run", "Your session ended."],
  ])("says Key rejected only for a refused key: %s", async (_case, answer, badge, detail) => {
    if (answer instanceof Error) testTokenMock.mockRejectedValue(answer);
    else testTokenMock.mockResolvedValue(answer);
    await renderAt("/settings?section=connections");

    await userEvent.click(screen.getByRole("button", { name: "Test" }));
    expect(await screen.findByText(badge)).toBeTruthy();
    expect(screen.getByText(detail, { exact: false })).toBeTruthy();
  });

  it("shows a key from the environment muted, and says where it comes from", async () => {
    getSettingsMock.mockResolvedValue({
      ...SETTINGS,
      tokens: { ...SETTINGS.tokens, runpod: { present: true, last4: "js4l", source: "env" } },
      endpoints: { ...SETTINGS.endpoints, preview: { value: "preview-endpoint-1", source: "env" } },
    });
    await renderAt("/settings?section=connections");

    expect((screen.getByLabelText(/API key/) as HTMLInputElement).value).toBe("•••• js4l");
    expect(screen.getAllByText("· from environment")).toHaveLength(2);
    expect((screen.getByPlaceholderText("preview-endpoint-1") as HTMLInputElement).value).toBe("");
  });

  it("says Clear removes the saved key on Save, and Cancel keeps it", async () => {
    getSettingsMock.mockResolvedValue({
      ...TRAINED,
      tokens: { ...SETTINGS.tokens, civitai: { present: true, last4: "77aa", source: "settings" } },
    });
    await renderAt("/settings?section=connections&platform=civitai");

    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByPlaceholderText("Removed when you save")).toBeTruthy();
    expect(screen.getByText("Save changes to remove the Civitai key. Cancel keeps it.")).toBeTruthy();
    for (const name of ["Clear", "Test", "Show key"]) expect(screen.queryByRole("button", { name })).toBe(null);

    await userEvent.click(screen.getAllByRole("button", { name: "Cancel" })[0]);
    expect((screen.getByLabelText("API key") as HTMLInputElement).value).toBe("•••• 77aa");

    updateSettingsMock.mockResolvedValue(TRAINED);
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(updateSettingsMock).toHaveBeenCalledWith({ tokens: { civitai: null } }));
    expect(await screen.findByPlaceholderText("No key saved")).toBeTruthy();
  });

  it("hides a passing result once a new value is typed over it", async () => {
    await renderAt("/settings?section=connections");

    await userEvent.click(screen.getAllByRole("button", { name: "Test" })[0]);
    await screen.findByText("Connected");

    await userEvent.click(screen.getAllByRole("button", { name: "Edit" })[0]);
    await userEvent.type(screen.getByPlaceholderText("Paste a new key"), "not-a-real-key");

    expect(screen.queryByText("Connected")).toBe(null);
  });
});
