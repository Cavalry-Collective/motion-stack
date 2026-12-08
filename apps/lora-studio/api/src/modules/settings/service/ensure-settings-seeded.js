/**
 * Seeds the settings singleton on first boot and does nothing on every boot after that:
 * the env value is the seed, and the stored hash is what login checks from then on
 * (specs/002-wrapper-api/spec.md "Data model").
 *
 * Without APP_PASSWORD the row starts with no password, and the first visitor sets one
 * on the Setup screen (specs/013-two-factor-sign-in US2). An APP_PASSWORD added while
 * the row still has none is the operator closing setup, so it is written then.
 */
export function makeEnsureSettingsSeeded({ settingsRepo, hashPassword, env }) {
  return async function ensureSettingsSeeded() {
    const existing = await settingsRepo.find();
    if (existing && (existing.passwordHash || !env.APP_PASSWORD)) return existing;

    // Hashing costs a few hundred milliseconds, so it happens only on the path that
    // actually writes.
    const passwordHash = env.APP_PASSWORD ? await hashPassword(env.APP_PASSWORD) : null;
    if (existing) return settingsRepo.updatePasswordHash(passwordHash);

    const created = await settingsRepo.insertIfAbsent({ passwordHash });
    // Null means another instance won the race — its row is the one that counts.
    return created ?? (await settingsRepo.find());
  };
}
