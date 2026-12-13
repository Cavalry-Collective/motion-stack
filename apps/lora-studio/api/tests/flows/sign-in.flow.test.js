import assert from "node:assert/strict";
import { after, test } from "node:test";

import { TEST_MODE_AUTHENTICATOR_SECRET } from "../../src/modules/auth/repo/authenticator-secrets.js";
import {
  authenticatorCode,
  buildTestApp,
  cookieFrom,
  testEnv,
  withDbClient,
} from "../helpers/harness.js";

// Flow: first-time setup and two-step sign-in (specs/test-flows.md, flow 6). One ordered run over HTTP against the real app and
// database. The app starts with no APP_PASSWORD, as a fresh install does. Test mode
// enrols the documented key, so the codes below come from it.

const VISITOR_PASSWORDS = ["first-visitor-password", "second-visitor-password"];
// Whichever visitor wins setup; every later step signs in with it.
let password;
const STEP_MS = 30_000;
const env = testEnv({ APP_PASSWORD: "" });
const app = await buildTestApp({ envOverrides: { APP_PASSWORD: "" } });
after(() => app.close());

const post = (url, { cookie, payload } = {}) =>
  app.inject({ method: "POST", url: `/internal/v1${url}`, headers: cookie ? { cookie } : {}, payload });
const get = (url, cookie) => app.inject({ method: "GET", url: `/internal/v1${url}`, headers: cookie ? { cookie } : {} });
const status = async (cookie) => (await get("/auth/status", cookie)).json().status;
const errorCode = (response) => response.json().error?.code;
const session = (response) => cookieFrom(response, "lora_studio_session");
const signInCookie = (response) => cookieFrom(response, "lora_studio_sign_in");
const canReachApp = async (cookie) => (await get("/settings", cookie)).statusCode === 200;
const passwordStep = (attempt = password, trusted) =>
  post("/auth/login", { payload: { password: attempt }, cookie: trusted });
const codeStep = async (code, { trustDevice = false } = {}) =>
  post("/auth/login/code", { cookie: signInCookie(await passwordStep()), payload: { code, trustDevice } });

const settingsRow = () =>
  withDbClient(env.DATABASE_URL, async (client) => (await client.query("SELECT * FROM settings")).rows[0]);

test("First-time setup and two-step sign-in", async (t) => {
  let setupCookie;
  let enrolledAt;
  let recoveryCodes;
  let current;

  await t.test("a fresh install leads every visitor to setup and opens nothing", async () => {
    assert.equal(await status(), "setup-required");
    const login = await passwordStep("anything-at-all");
    assert.equal(login.statusCode, 409);
    assert.equal(errorCode(login), "SETUP_REQUIRED");
    assert.equal(await canReachApp(), false);
  });

  await t.test("two visitors set up at once: exactly one wins", async () => {
    const attempts = await Promise.all(
      VISITOR_PASSWORDS.map((candidate) => post("/auth/setup", { payload: { password: candidate } })),
    );
    const winners = attempts.filter((response) => response.statusCode === 200);
    const losers = attempts.filter((response) => response.statusCode === 409);
    assert.equal(winners.length, 1);
    assert.equal(losers.length, 1);
    assert.equal(errorCode(losers[0]), "SETUP_ALREADY_DONE");

    password = VISITOR_PASSWORDS[attempts.indexOf(winners[0])];
    setupCookie = signInCookie(winners[0]);
    assert.deepEqual(winners[0].json(), { status: "enrolment-required" });

    const again = await post("/auth/setup", { payload: { password: "a-third-password" } });
    assert.equal(again.statusCode, 409);
    assert.equal(errorCode(again), "SETUP_ALREADY_DONE");
  });

  await t.test("after the password, the visitor must enrol and still reaches no app route", async () => {
    assert.equal(await status(setupCookie), "enrolment-required");
    assert.equal(await canReachApp(setupCookie), false);
  });

  await t.test("enrolment shows the key, refuses a wrong code and ends with ten recovery codes", async () => {
    const started = await post("/auth/login/enrolment", { cookie: setupCookie });
    assert.equal(started.statusCode, 200);
    const { secret, otpauthUri, qrCodeSvg } = started.json();
    assert.equal(secret, TEST_MODE_AUTHENTICATOR_SECRET);
    assert.match(otpauthUri, new RegExp(`^otpauth://totp/LoRA%20Studio:owner\\?issuer=LoRA%20Studio&secret=${secret}&algorithm=SHA1&digits=6&period=30$`));
    assert.match(qrCodeSvg, /^<svg/);

    const wrong = await post("/auth/login/enrolment/confirm", {
      cookie: setupCookie,
      payload: { code: authenticatorCode(Date.now() + 5 * STEP_MS) },
    });
    assert.equal(wrong.statusCode, 401);
    assert.equal(errorCode(wrong), "INVALID_CODE");

    enrolledAt = Date.now();
    const confirmed = await post("/auth/login/enrolment/confirm", {
      cookie: setupCookie,
      payload: { code: authenticatorCode(enrolledAt) },
    });
    assert.equal(confirmed.statusCode, 200);
    recoveryCodes = confirmed.json().recoveryCodes;
    assert.equal(recoveryCodes.length, 10);
    for (const code of recoveryCodes) assert.match(code, /^[a-z2-9]{5}-[a-z2-9]{5}$/);
    current = session(confirmed);
    assert.equal(await canReachApp(current), true);
    assert.equal(await status(current), "signed-in");

    // Nothing readable is stored: the key is encrypted and the codes are hashes.
    const row = await settingsRow();
    assert.doesNotMatch(JSON.stringify(row.totp_secret_encrypted), new RegExp(secret));
    assert.equal(row.recovery_codes.length, 10);
    assert.doesNotMatch(JSON.stringify(row.recovery_codes), new RegExp(recoveryCodes[0].replace("-", "")));
  });

  await t.test("the password alone can no longer enrol a new authenticator", async () => {
    const login = await passwordStep();
    assert.deepEqual(login.json(), { status: "code-required" });
    const enrol = await post("/auth/login/enrolment", { cookie: signInCookie(login) });
    assert.equal(enrol.statusCode, 409);
    assert.equal(errorCode(enrol), "TWO_FACTOR_ALREADY_ENROLLED");
  });

  await t.test("a code works once, and the next step's code is accepted for clock drift", async () => {
    const reused = await codeStep(authenticatorCode(enrolledAt));
    assert.equal(reused.statusCode, 401);
    assert.equal(errorCode(reused), "CODE_ALREADY_USED");

    const tooFarAhead = await codeStep(authenticatorCode(enrolledAt + 3 * STEP_MS));
    assert.equal(errorCode(tooFarAhead), "INVALID_CODE");

    const drifted = await codeStep(authenticatorCode(enrolledAt + STEP_MS));
    assert.equal(drifted.statusCode, 200);
    assert.deepEqual(drifted.json(), { status: "signed-in", usedRecoveryCode: false });
    assert.equal(await canReachApp(session(drifted)), true);
  });

  await t.test("a recovery code signs in once, typed in any case, and says how many are left", async () => {
    const first = await codeStep(recoveryCodes[0].toUpperCase());
    assert.equal(first.statusCode, 200);
    assert.deepEqual(first.json(), { status: "signed-in", usedRecoveryCode: true, recoveryCodesLeft: 9 });
    const again = await codeStep(recoveryCodes[0]);
    assert.equal(errorCode(again), "INVALID_RECOVERY_CODE", "a spent recovery code gets the recovery-code answer");
    assert.equal(errorCode(await codeStep("zzzzz-zzzzz")), "INVALID_RECOVERY_CODE", "and so does one never issued");
    assert.equal((await get("/auth/two-factor", current)).json().recoveryCodesLeft, 9);
  });

  await t.test("a password step older than 10 minutes must be redone", async () => {
    const stale = app.signCookie(
      Buffer.from(JSON.stringify({ issuedAt: 0, expiresAt: Date.now() - 1, epoch: (await settingsRow()).session_epoch })).toString("base64url"),
    );
    const response = await post("/auth/login/code", { cookie: `lora_studio_sign_in=${stale}`, payload: { code: recoveryCodes[1] } });
    assert.equal(errorCode(response), "SIGN_IN_EXPIRED");
  });

  let trusted;
  await t.test("a trusted device skips the code, not the password, and stays trusted after sign-out", async () => {
    const response = await codeStep(recoveryCodes[1], { trustDevice: true });
    trusted = cookieFrom(response, "lora_studio_trusted_device");
    assert.ok(trusted);
    assert.equal(response.cookies.find((entry) => entry.name === "lora_studio_trusted_device").maxAge, 30 * 24 * 60 * 60);

    const skip = await passwordStep(password, trusted);
    assert.deepEqual(skip.json(), { status: "signed-in" });
    assert.equal(await canReachApp(session(skip)), true);
    assert.equal(errorCode(await passwordStep("wrong-password", trusted)), "INVALID_PASSWORD");
    assert.deepEqual((await passwordStep()).json(), { status: "code-required" });

    const loggedOut = await post("/auth/logout", { cookie: session(skip) });
    assert.equal(loggedOut.cookies.some((entry) => entry.name === "lora_studio_trusted_device"), false);
  });

  await t.test("new recovery codes ask for both factors and sign out everywhere else", async () => {
    const other = session(await passwordStep(password, trusted));

    const wrongPassword = await post("/auth/two-factor/recovery-codes", {
      cookie: current,
      payload: { password: "wrong-password", code: recoveryCodes[2] },
    });
    assert.equal(errorCode(wrongPassword), "INVALID_PASSWORD");
    const wrongCode = await post("/auth/two-factor/recovery-codes", {
      cookie: current,
      payload: { password, code: "zzzzz-zzzzz" },
    });
    assert.equal(errorCode(wrongCode), "INVALID_RECOVERY_CODE");

    const regenerated = await post("/auth/two-factor/recovery-codes", {
      cookie: current,
      payload: { password, code: recoveryCodes[2] },
    });
    assert.equal(regenerated.statusCode, 201);
    const fresh = regenerated.json().recoveryCodes;
    assert.equal(fresh.length, 10);

    current = session(regenerated);
    assert.equal(await canReachApp(current), true, "the session that asked stays signed in");
    assert.equal(await canReachApp(other), false, "every other session ends");
    assert.deepEqual((await passwordStep(password, trusted)).json(), { status: "code-required" }, "trust ends too");
    assert.equal(errorCode(await codeStep(recoveryCodes[3])), "INVALID_RECOVERY_CODE", "the old codes stop working");
    recoveryCodes = fresh;
  });

  await t.test("moving to a new phone asks for both factors, then a code from the new key", async () => {
    const other = session(await codeStep(recoveryCodes[0]));

    const notStarted = await post("/auth/two-factor/enrolment/confirm", {
      cookie: current,
      payload: { code: authenticatorCode() },
    });
    assert.equal(notStarted.statusCode, 409);
    assert.equal(errorCode(notStarted), "ENROLMENT_NOT_STARTED");

    const started = await post("/auth/two-factor/enrolment", {
      cookie: current,
      payload: { password, code: recoveryCodes[1] },
    });
    assert.equal(started.statusCode, 200);
    assert.ok(started.json().qrCodeSvg);

    const confirmed = await post("/auth/two-factor/enrolment/confirm", {
      cookie: current,
      payload: { code: authenticatorCode() },
    });
    assert.equal(confirmed.statusCode, 200);
    assert.equal(confirmed.json().recoveryCodes.length, 10);

    current = session(confirmed);
    assert.equal(await canReachApp(current), true);
    assert.equal(await canReachApp(other), false);
    recoveryCodes = confirmed.json().recoveryCodes;
  });

  await t.test("changing the password signs out every other session", async () => {
    const other = session(await codeStep(recoveryCodes[0]));

    const changed = await post("/settings/password", {
      cookie: current,
      payload: { current: password, next: "second-password-2" },
    });
    assert.equal(changed.statusCode, 204);
    assert.equal(await canReachApp(session(changed)), true);
    assert.equal(await canReachApp(other), false);
    password = "second-password-2";
  });

  await t.test("five wrong passwords or codes in a row lock sign-in, and a trusted device still gets in", async () => {
    const trustedNow = cookieFrom(await codeStep(recoveryCodes[2], { trustDevice: true }), "lora_studio_trusted_device");
    for (let guess = 1; guess <= 3; guess += 1) {
      assert.equal(errorCode(await passwordStep(`guess-${guess}`)), "INVALID_PASSWORD");
    }
    // A right password does not reset the count, or the code could be guessed for ever.
    assert.equal(errorCode(await codeStep("000000")), "INVALID_CODE");
    assert.equal(errorCode(await codeStep("000001")), "INVALID_CODE");

    const locked = await passwordStep();
    assert.equal(locked.statusCode, 429);
    assert.equal(errorCode(locked), "SIGN_IN_LOCKED");
    assert.ok(Number(locked.headers["retry-after"]) > 0);
    assert.equal((await settingsRow()).failed_sign_ins, 5);

    const owner = await passwordStep(password, trustedNow);
    assert.deepEqual(owner.json(), { status: "signed-in" });
    assert.equal((await settingsRow()).failed_sign_ins, 0, "a completed sign-in clears the count");
    assert.deepEqual((await passwordStep()).json(), { status: "code-required" });
  });
});
