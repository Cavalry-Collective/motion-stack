import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { en } from "@/i18n/en";
import { ApiError } from "@/services/api-error";
import {
  confirmSignInEnrolment,
  getSignInStatus,
  setUpPassword,
  signIn,
  startSignInEnrolment,
  submitSignInCode,
} from "@/services/auth";
import { renderRouted } from "@/test-utils";

import { SetupPage } from "@/pages/SetupPage";

import { RecoverySignInNotice } from "./RecoverySignInNotice";
import { RedirectIfSignedIn, RequireSession, SessionProvider } from "./SessionProvider";
import { SignInFlow } from "./SignInFlow";

const replace = vi.fn();

vi.mock("@/lib/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/navigation")>()),
  useRouter: () => ({ push: vi.fn(), replace }),
}));
vi.mock("@/services/auth", () => ({
  signIn: vi.fn(),
  getSignInStatus: vi.fn(),
  setUpPassword: vi.fn(),
  submitSignInCode: vi.fn(),
  startSignInEnrolment: vi.fn(),
  confirmSignInEnrolment: vi.fn(),
}));

const signInMock = vi.mocked(signIn);
const statusMock = vi.mocked(getSignInStatus);
const codeMock = vi.mocked(submitSignInCode);
const startMock = vi.mocked(startSignInEnrolment);
const confirmMock = vi.mocked(confirmSignInEnrolment);
const setUpMock = vi.mocked(setUpPassword);

const ENROLMENT = { secret: "ABCDEFGHIJKLMNOP", otpauthUri: "otpauth://totp/x", qrCodeSvg: "<svg/>" };
const CODES = Array.from({ length: 10 }, (_, index) => `code${index}-abcde`);
const apiError = (code: string, status = 401) => new ApiError({ code, message: "ignored", status });

beforeEach(() => {
  vi.clearAllMocks();
  statusMock.mockResolvedValue("signed-out");
});

function renderSignIn(returnTo = "/workflows") {
  return renderRouted(
    <SessionProvider>
      {/* The app frame shows this on the screen the sign-in returns to. */}
      <RecoverySignInNotice />
      <SignInFlow returnTo={returnTo} />
    </SessionProvider>,
    { route: "/login" },
  );
}

const passwordField = () => screen.getByLabelText(en["login.password_label"]);
const submitPassword = async (user: ReturnType<typeof userEvent.setup>, password = "correct-horse") => {
  await user.type(passwordField(), password);
  await user.click(screen.getByRole("button", { name: en["login.submit"] }));
};

describe("Sign-in: the password step", () => {
  it("lets a trusted device straight in and returns the user to where they were headed", async () => {
    signInMock.mockResolvedValue("signed-in");
    const user = userEvent.setup();
    renderSignIn("/w/abc/plan");

    await submitPassword(user);

    await waitFor(() => expect(signInMock).toHaveBeenCalledWith("correct-horse"));
    expect(replace).toHaveBeenCalledWith("/w/abc/plan", { viewTransition: true });
  });

  it("shows the approved copy when the password is wrong, and stays put", async () => {
    signInMock.mockRejectedValue(apiError("INVALID_PASSWORD"));
    const user = userEvent.setup();
    renderSignIn();

    await submitPassword(user, "wrong-one");

    expect((await screen.findByRole("alert")).textContent).toBe(en["login.invalid_password"]);
    expect(replace).not.toHaveBeenCalled();
    expect(passwordField().getAttribute("aria-invalid")).toBe("true");
    // Back in the field with the last attempt selected, so typing replaces it.
    const field = passwordField() as HTMLInputElement;
    expect(document.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, "wrong-one".length]);
  });

  it("asks for the password without calling the server when the field is empty, and lets typing clear it", async () => {
    const user = userEvent.setup();
    renderSignIn();

    await user.click(screen.getByRole("button", { name: en["login.submit"] }));
    expect((await screen.findByRole("alert")).textContent).toBe(en["login.password_required"]);
    expect(document.activeElement).toBe(passwordField());
    expect(signInMock).not.toHaveBeenCalled();

    await user.type(passwordField(), "a");
    expect(screen.queryByRole("alert")).toBe(null);
  });

  it("tells the user the server is unreachable or slow instead of blaming the password", async () => {
    signInMock.mockRejectedValueOnce(apiError("NETWORK_UNAVAILABLE", 0));
    signInMock.mockRejectedValueOnce(apiError("REQUEST_TIMEOUT", 0));
    const user = userEvent.setup();
    renderSignIn();

    await submitPassword(user, "anything");
    expect((await screen.findByRole("alert")).textContent).toBe(en["error.offline"]);
    await user.click(screen.getByRole("button", { name: en["login.submit"] }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(en["login.timeout"]));
  });
});

describe("Sign-in: the code step", () => {
  it("asks for a code after the password, and trusts the device when ticked", async () => {
    signInMock.mockResolvedValue("code-required");
    codeMock.mockResolvedValue({ status: "signed-in", usedRecoveryCode: false });
    const user = userEvent.setup();
    renderSignIn("/settings");

    await submitPassword(user);
    const field = await screen.findByLabelText(en["two_factor.code_label_app"]);
    // The accepted password stays on the card as a done line.
    expect(screen.getByText(en["two_factor.password_accepted"])).toBeTruthy();
    // A phone opens its number pad for the authenticator's digits.
    expect(field.getAttribute("inputmode")).toBe("numeric");
    // The recovery route is on screen, not behind a tooltip, and swaps the field over.
    const hint = screen.getByText(en["two_factor.lost_phone"], { exact: false });
    expect(field.getAttribute("aria-describedby")).toContain(hint.id);
    await user.type(field, "12");
    await user.click(screen.getByRole("button", { name: en["two_factor.use_recovery_code"] }));
    const recoveryField = screen.getByLabelText(en["two_factor.recovery_code_label"]) as HTMLInputElement;
    expect(recoveryField.getAttribute("inputmode")).toBe(null);
    expect(recoveryField.value).toBe("");
    expect(document.activeElement).toBe(recoveryField);
    await user.click(screen.getByRole("button", { name: en["two_factor.use_authenticator"] }));
    expect(document.activeElement).toBe(field);
    await user.type(field, "123456");
    await user.click(screen.getByLabelText(en["two_factor.trust_device"]));
    await user.click(screen.getByRole("button", { name: en["two_factor.verify"] }));

    await waitFor(() => expect(codeMock).toHaveBeenCalledWith("123456", true));
    expect(replace).toHaveBeenCalledWith("/settings", { viewTransition: true });
    expect(screen.queryByText(en["two_factor.recovery_sign_in_title"])).toBe(null);
  });

  it("after a recovery code, says one was spent and how many are left, with a way to a new phone", async () => {
    signInMock.mockResolvedValue("code-required");
    codeMock.mockResolvedValue({ status: "signed-in", usedRecoveryCode: true, recoveryCodesLeft: 9 });
    const user = userEvent.setup();
    renderSignIn();

    await submitPassword(user);
    await user.click(await screen.findByRole("button", { name: en["two_factor.use_recovery_code"] }));
    await user.type(screen.getByLabelText(en["two_factor.recovery_code_label"]), "abcde-fgh23");
    await user.click(screen.getByRole("button", { name: en["two_factor.verify"] }));

    await waitFor(() => expect(codeMock).toHaveBeenCalledWith("abcde-fgh23", false));
    expect(await screen.findByText(en["two_factor.recovery_sign_in_title"])).toBeTruthy();
    expect(screen.getByText(en["two_factor.recovery_sign_in_body_other"].replace("{count}", "9"), { exact: false })).toBeTruthy();
    expect(screen.getByRole("link", { name: en["two_factor.recovery_sign_in_link"] }).getAttribute("href")).toBe(
      "/settings?section=access",
    );
    await user.click(screen.getByRole("button", { name: en["two_factor.recovery_sign_in_dismiss"] }));
    expect(screen.queryByText(en["two_factor.recovery_sign_in_title"])).toBe(null);
  });

  it("says beside the field when a code is wrong or already used, and when a recovery code is", async () => {
    signInMock.mockResolvedValue("code-required");
    codeMock
      .mockRejectedValueOnce(apiError("INVALID_CODE"))
      .mockRejectedValueOnce(apiError("CODE_ALREADY_USED"))
      .mockRejectedValueOnce(apiError("INVALID_RECOVERY_CODE"));
    const user = userEvent.setup();
    renderSignIn();

    await submitPassword(user);
    const field = (await screen.findByLabelText(en["two_factor.code_label_app"])) as HTMLInputElement;
    await user.type(field, "000000");
    await user.click(screen.getByRole("button", { name: en["two_factor.verify"] }));
    expect((await screen.findByRole("alert")).textContent).toBe(en["two_factor.invalid_code"]);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 6]);

    await user.click(screen.getByRole("button", { name: en["two_factor.verify"] }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(en["two_factor.code_used"]));

    await user.click(screen.getByRole("button", { name: en["two_factor.use_recovery_code"] }));
    await user.type(screen.getByLabelText(en["two_factor.recovery_code_label"]), "abcde-fgh23");
    await user.click(screen.getByRole("button", { name: en["two_factor.verify"] }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(en["two_factor.invalid_recovery_code"]));
    expect(replace).not.toHaveBeenCalled();
  });

  it("sends the user back to the password when the sign-in timed out", async () => {
    signInMock.mockResolvedValue("code-required");
    codeMock.mockRejectedValue(apiError("SIGN_IN_EXPIRED"));
    const user = userEvent.setup();
    renderSignIn();

    await submitPassword(user);
    await user.type(await screen.findByLabelText(en["two_factor.code_label_app"]), "123456");
    await user.click(screen.getByRole("button", { name: en["two_factor.verify"] }));

    expect((await screen.findByRole("alert")).textContent).toBe(en["two_factor.sign_in_expired"]);
    expect(passwordField()).toBeTruthy();
  });

  it("resumes at the code when a reload lands between the steps, and goes back to the password on request", async () => {
    statusMock.mockResolvedValue("code-required");
    const user = userEvent.setup();
    renderSignIn();
    expect(await screen.findByLabelText(en["two_factor.code_label_app"])).toBeTruthy();

    await user.click(screen.getByRole("button", { name: en["two_factor.change_password"] }));
    expect(document.activeElement).toBe(passwordField());
    expect(screen.queryByLabelText(en["two_factor.code_label_app"])).toBe(null);
    expect(screen.queryByText(en["two_factor.password_accepted"])).toBe(null);
  });
});

describe("Sign-in: enrolment for an account with no authenticator", () => {
  it("shows the key, confirms a code, and opens the app only after the codes are saved", async () => {
    signInMock.mockResolvedValue("enrolment-required");
    startMock.mockResolvedValue(ENROLMENT);
    confirmMock.mockResolvedValue(CODES);
    const user = userEvent.setup();
    renderSignIn();

    await submitPassword(user);
    expect(await screen.findByAltText(en["two_factor.qr_alt"])).toBeTruthy();
    expect(screen.getByTestId("authenticator-key").textContent).toBe("ABCD EFGH IJKL MNOP");
    // A phone opens its authenticator app from a link, since it cannot scan its own screen.
    expect(screen.getByRole("link", { name: en["two_factor.add_to_app"] }).getAttribute("href")).toBe(ENROLMENT.otpauthUri);
    expect(startMock).toHaveBeenCalledTimes(1);

    await user.type(screen.getByLabelText(en["two_factor.new_code_label"]), "123456");
    await user.click(screen.getByRole("button", { name: en["two_factor.confirm"] }));

    const list = await screen.findByRole("list", { name: en["two_factor.recovery_list_label"] });
    expect(list.querySelectorAll("li")).toHaveLength(10);
    const enter = screen.getByRole("button", { name: en["two_factor.continue_to_app"] });
    expect((enter as HTMLButtonElement).disabled).toBe(true);
    // The codes are shown once: until they are saved, the page warns and a reload asks first.
    const reloadIsHeld = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    const notice = screen.getByRole("status");
    expect(notice.textContent).toContain(en["two_factor.recovery_notice"]);
    expect(reloadIsHeld()).toBe(true);
    // The first copy flashes the codes and points at the tick box, once.
    await user.click(screen.getByRole("button", { name: en["two_factor.copy_codes"] }));
    expect(await screen.findByTestId("codes-taken-flash")).toBeTruthy();
    expect(screen.getByTestId("saved-codes-nudge")).toBeTruthy();
    await user.click(screen.getByLabelText(en["two_factor.saved_codes"]));
    expect(reloadIsHeld()).toBe(false);
    // The notice stays where it was and says the codes are saved.
    expect(screen.getByRole("status")).toBe(notice);
    expect(screen.getByText(en["two_factor.recovery_saved_notice"]).getAttribute("aria-hidden")).toBe(null);
    expect(screen.getByText(en["two_factor.recovery_notice"]).getAttribute("aria-hidden")).toBe("true");
    await user.click(enter);
    expect(replace).toHaveBeenCalledWith("/workflows", { viewTransition: true });
  });
});

describe("First-time setup", () => {
  const renderSetup = () =>
    renderRouted(
      <SessionProvider>
        <SetupPage />
      </SessionProvider>,
    );
  // The mark above the card: each finished step sets one of its four pieces.
  const piecesSet = () => document.querySelectorAll("h1 svg rect[data-set]").length;
  const confirmField = () => screen.getByLabelText(en["setup.confirm_password_label"]);

  it("checks the password fields before sending, then moves on to the authenticator", async () => {
    setUpMock.mockRejectedValueOnce(apiError("INTERNAL", 500)).mockResolvedValue(undefined);
    startMock.mockResolvedValue(ENROLMENT);
    const user = userEvent.setup();
    renderSetup();

    const password = screen.getByLabelText(en["login.password_label"]);
    expect(piecesSet()).toBe(0);
    // Passing through the empty fields is not an attempt: the first letter typed later is not an error.
    await user.tab();
    await user.tab();
    await user.tab({ shift: true });
    await user.type(password, "s");
    expect(screen.queryByText(en["settings.password_too_short"].replace("{min}", "8"))).toBe(null);
    await user.clear(password);

    await user.click(screen.getByRole("button", { name: en["setup.save_password"] }));
    expect(screen.getByText(en["settings.new_password_required"])).toBeTruthy();
    expect(screen.getByText(en["settings.confirm_password_required"])).toBeTruthy();
    expect(password.getAttribute("aria-invalid")).toBe("true");
    expect(confirmField().getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(password);

    await user.type(password, "short");
    await user.type(confirmField(), "other");
    await user.click(screen.getByRole("button", { name: en["setup.save_password"] }));
    expect(screen.getByText(en["settings.password_too_short"].replace("{min}", "8"))).toBeTruthy();
    expect(screen.getByText(en["settings.password_mismatch"])).toBeTruthy();
    expect(setUpMock).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(password);

    // With the password fixed, the cursor goes to the field that is still wrong.
    await user.clear(password);
    await user.type(password, "long-enough-1");
    await user.click(screen.getByRole("button", { name: en["setup.save_password"] }));
    expect(document.activeElement).toBe(confirmField());
    expect(setUpMock).not.toHaveBeenCalled();

    await user.clear(confirmField());
    await user.type(confirmField(), "long-enough-1");
    await user.click(screen.getByRole("button", { name: en["setup.save_password"] }));
    expect((await screen.findByRole("alert")).textContent).toBe(en["setup.password_error"]);

    await user.click(screen.getByRole("button", { name: en["setup.save_password"] }));
    await waitFor(() => expect(setUpMock).toHaveBeenLastCalledWith("long-enough-1"));
    expect(await screen.findByText(en["setup.step"].replace("{step}", "2").replace("{total}", "3"))).toBeTruthy();
    expect(piecesSet()).toBe(1);
  });

  it("tells a second visitor the studio is already set up, without a step to do", async () => {
    setUpMock.mockRejectedValue(apiError("SETUP_ALREADY_DONE", 409));
    const user = userEvent.setup();
    renderSetup();

    await user.type(screen.getByLabelText(en["login.password_label"]), "long-enough-1");
    await user.type(confirmField(), "long-enough-1");
    await user.click(screen.getByRole("button", { name: en["setup.save_password"] }));

    expect((await screen.findByRole("alert")).textContent).toBe(en["setup.already_done"]);
    expect(screen.getByRole("heading", { name: en["setup.already_done_title"] })).toBeTruthy();
    expect(screen.queryByText(en["setup.step"].replace("{step}", "1").replace("{total}", "3"))).toBe(null);
    expect(screen.getByRole("link", { name: en["login.submit"] })).toBeTruthy();
  });
});

describe("Session check at boot", () => {
  it("shows the sign-in form while the session check is still out", () => {
    statusMock.mockReturnValue(new Promise(() => {}));
    renderRouted(
      <SessionProvider>
        <RedirectIfSignedIn>
          <SignInFlow returnTo="/workflows" />
        </RedirectIfSignedIn>
      </SessionProvider>,
      { route: "/login" },
    );
    expect(passwordField()).toBeTruthy();
  });

  it("sends every app route to setup while the studio has no password", async () => {
    statusMock.mockResolvedValue("setup-required");
    const { router } = renderRouted(
      <SessionProvider>
        <RequireSession>
          <p>Your LoRAs</p>
        </RequireSession>
      </SessionProvider>,
      { route: "/workflows" },
    );
    await waitFor(() => expect(router.state.location.pathname).toBe("/setup"));
  });

  it("says the check failed, with a retry, instead of sending a signed-in user to sign in", async () => {
    statusMock
      .mockRejectedValueOnce(new ApiError({ code: "INTERNAL", message: "x", status: 500, correlationId: "corr-7" }))
      .mockResolvedValue("signed-in");
    const user = userEvent.setup();
    renderRouted(
      <SessionProvider>
        <RequireSession>
          <p>Your LoRAs</p>
        </RequireSession>
      </SessionProvider>,
      { route: "/workflows" },
    );

    expect((await screen.findByRole("alert")).textContent).toContain(en["session.check_error"]);
    await user.click(screen.getByRole("button", { name: en["error.retry"] }));
    expect(await screen.findByText("Your LoRAs")).toBeTruthy();
  });
});
