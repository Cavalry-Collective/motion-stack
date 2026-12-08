import { notFound, unauthorized } from "../../../shared/utils/errors.js";

export function makeChangePassword({ settingsRepo, hashPassword, verifyPassword }) {
  return async function changePassword({ current, next }) {
    const settings = await settingsRepo.find();
    if (!settings) throw notFound("SETTINGS_NOT_FOUND", "Settings have not been initialised.");

    if (!(await verifyPassword(current, settings.passwordHash))) {
      throw unauthorized("INVALID_PASSWORD", "That password didn't work. Try again.");
    }

    // Raises the session epoch too: every other session and trusted device ends
    // (specs/013-two-factor-sign-in US4).
    const updated = await settingsRepo.updatePasswordHash(await hashPassword(next));
    return { sessionEpoch: updated.sessionEpoch };
  };
}
