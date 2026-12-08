import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { en } from "@/i18n/en";
import { ApiError } from "@/services/api-error";
import { confirmReEnrolment, getTwoFactorStatus, regenerateRecoveryCodes, startReEnrolment } from "@/services/auth";
import { renderRouted } from "@/test-utils";

import { TwoFactorSection } from "./TwoFactorSection";

vi.mock("@/services/auth", () => ({
  getTwoFactorStatus: vi.fn(),
  startReEnrolment: vi.fn(),
  confirmReEnrolment: vi.fn(),
  regenerateRecoveryCodes: vi.fn(),
}));

const statusMock = vi.mocked(getTwoFactorStatus);
const regenerateMock = vi.mocked(regenerateRecoveryCodes);
const startMock = vi.mocked(startReEnrolment);
const confirmMock = vi.mocked(confirmReEnrolment);
const CODES = Array.from({ length: 10 }, (_, index) => `new${index}0-abcde`);

beforeEach(() => {
  vi.clearAllMocks();
  statusMock.mockResolvedValue({ enrolled: true, enrolledAt: "2026-12-06T00:00:00.000Z", recoveryCodesLeft: 7 });
});

const SUBMIT_LABEL = { move: en["two_factor.show_new_qr"], codes: en["two_factor.get_new_codes"] } as const;

const reauthenticate = async (
  user: ReturnType<typeof userEvent.setup>,
  action: keyof typeof SUBMIT_LABEL,
  password: string,
  code: string,
) => {
  await user.type(screen.getByLabelText(en["settings.current_password_label"]), password);
  await user.type(screen.getByLabelText(en["two_factor.code_label"]), code);
  await user.click(screen.getByRole("button", { name: SUBMIT_LABEL[action] }));
};

const finishRecoveryCodes = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByLabelText(en["two_factor.saved_codes"]));
  await user.click(screen.getByRole("button", { name: en["two_factor.done"] }));
};

describe("TwoFactorSection", () => {
  it("shows two-step sign-in as on, with no way to turn it off", async () => {
    renderRouted(<TwoFactorSection />);

    expect(await screen.findByText(en["two_factor.codes_left"].replace("{count}", "7"))).toBeTruthy();
    expect(screen.getByText(en["two_factor.on"])).toBeTruthy();
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual([
      en["two_factor.move_phone"],
      en["two_factor.new_codes"],
    ]);
  });

  it("warns when so few recovery codes are left that losing the phone would lock the owner out", async () => {
    statusMock.mockResolvedValueOnce({ enrolled: true, enrolledAt: null, recoveryCodesLeft: 1 });
    const { unmount } = renderRouted(<TwoFactorSection />);
    expect(await screen.findByText(en["two_factor.codes_low_one"].replace("{count}", "1"))).toBeTruthy();
    expect(screen.getByText(en["two_factor.codes_low_hint"])).toBeTruthy();
    unmount();

    statusMock.mockResolvedValueOnce({ enrolled: true, enrolledAt: null, recoveryCodesLeft: 0 });
    renderRouted(<TwoFactorSection />);
    expect(await screen.findByText(en["two_factor.codes_none"])).toBeTruthy();
  });

  it("asks for both factors before new recovery codes, says what failed, then shows the codes and confirms the change", async () => {
    regenerateMock
      .mockRejectedValueOnce(new ApiError({ code: "INVALID_PASSWORD", message: "x", status: 401 }))
      .mockRejectedValueOnce(new ApiError({ code: "INTERNAL", message: "x", status: 500 }))
      .mockResolvedValueOnce(CODES);
    const user = userEvent.setup();
    renderRouted(<TwoFactorSection />);

    await user.click(await screen.findByRole("button", { name: en["two_factor.new_codes"] }));
    expect(screen.getByText(en["two_factor.signs_out_others"])).toBeTruthy();
    await reauthenticate(user, "codes", "wrong", "123456");
    expect((await screen.findByRole("alert")).textContent).toBe(en["settings.current_password_rejected"]);

    await user.click(screen.getByRole("button", { name: SUBMIT_LABEL.codes }));
    expect((await screen.findByRole("alert")).textContent).toContain(en["two_factor.codes_error"]);
    await user.click(screen.getByRole("button", { name: en["error.retry"] }));
    await waitFor(() => expect(regenerateMock).toHaveBeenCalledTimes(3));
    expect(regenerateMock).toHaveBeenLastCalledWith({ password: "wrong", code: "123456" });
    expect(await screen.findByRole("list", { name: en["two_factor.recovery_list_label"] })).toBeTruthy();

    await finishRecoveryCodes(user);
    await waitFor(() => expect(statusMock).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("status").textContent).toBe(en["two_factor.codes_done"]);

    // Starting another change retires the message about the last one.
    await user.click(screen.getByRole("button", { name: en["two_factor.move_phone"] }));
    await user.click(screen.getByRole("button", { name: en["two_factor.cancel"] }));
    expect(screen.queryByText(en["two_factor.codes_done"])).toBe(null);
  });

  it("moves to a new phone: both factors, the new key, then new recovery codes; the QR step can be abandoned", async () => {
    startMock.mockResolvedValue({ secret: "NEWKEYNEWKEYNEWK", otpauthUri: "otpauth://totp/x", qrCodeSvg: "<svg/>" });
    confirmMock.mockResolvedValue(CODES);
    const user = userEvent.setup();
    renderRouted(<TwoFactorSection />);

    await user.click(await screen.findByRole("button", { name: en["two_factor.move_phone"] }));
    await reauthenticate(user, "move", "the-password", "abcde-fgh23");
    expect(await screen.findByAltText(en["two_factor.qr_alt"])).toBeTruthy();
    expect(startMock).toHaveBeenCalledWith({ password: "the-password", code: "abcde-fgh23" });
    await user.click(screen.getByRole("button", { name: en["two_factor.cancel"] }));
    expect(screen.getByRole("button", { name: en["two_factor.move_phone"] })).toBeTruthy();
    expect(confirmMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: en["two_factor.move_phone"] }));
    await reauthenticate(user, "move", "the-password", "123456");
    await user.type(await screen.findByLabelText(en["two_factor.new_code_label"]), "654321");
    await user.click(screen.getByRole("button", { name: en["two_factor.confirm"] }));

    expect(await screen.findByRole("list", { name: en["two_factor.recovery_list_label"] })).toBeTruthy();
    expect(confirmMock).toHaveBeenCalledWith("654321");
    await finishRecoveryCodes(user);
    expect((await screen.findByRole("status")).textContent).toBe(en["two_factor.move_done"]);
  });
});

