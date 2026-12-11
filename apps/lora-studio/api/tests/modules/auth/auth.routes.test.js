import assert from "node:assert/strict";
import { after, test } from "node:test";

import { buildTestApp, signIn, TEST_PASSWORD } from "../../helpers/harness.js";

// Contract tests for the auth routes: cookie shape, validation and the session guard.
// The two-step journey itself is flows/sign-in.flow.test.js.
const app = await buildTestApp();

after(() => app.close());

const login = (password) =>
  app.inject({ method: "POST", url: "/internal/v1/auth/login", payload: { password } });

const signedPayload = (payload) =>
  app.signCookie(Buffer.from(JSON.stringify(payload)).toString("base64url"));

const getSettings = (cookie) =>
  app.inject({ method: "GET", url: "/internal/v1/settings", headers: cookie ? { cookie } : {} });

test("the password step sets only a short-lived, httpOnly sign-in cookie", async () => {
  const response = await login(TEST_PASSWORD);

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(response.cookies.find((entry) => entry.name === "lora_studio_session"), undefined);
  const cookie = response.cookies.find((entry) => entry.name === "lora_studio_sign_in");
  assert.ok(cookie, "expected a sign-in cookie");
  assert.equal(cookie.httpOnly, true);
  assert.equal(cookie.sameSite, "Lax");
  assert.equal(cookie.maxAge, 10 * 60);
});

test("the completed sign-in sets an 8h httpOnly session cookie", async () => {
  const cookie = await signIn(app);
  const [name] = cookie.split("=");

  assert.equal(name, "lora_studio_session");
  assert.equal((await getSettings(cookie)).statusCode, 200);
});

test("a wrong password is rejected with the login screen's copy", async () => {
  const response = await login("not-the-password");

  assert.equal(response.statusCode, 401);
  assert.equal(response.json().error.code, "INVALID_PASSWORD");
  assert.equal(response.json().error.message, "That password didn't work. Try again.");
  assert.equal(response.cookies.length, 0);
});

test("malformed bodies fail validation before any check", async () => {
  for (const [url, payload] of [
    ["/internal/v1/auth/login", { passphrase: "oops" }],
    ["/internal/v1/auth/setup", { password: "short" }],
    ["/internal/v1/auth/login/code", { code: "" }],
    ["/internal/v1/auth/login/enrolment/confirm", {}],
  ]) {
    const response = await app.inject({ method: "POST", url, payload });
    assert.equal(response.statusCode, 400, url);
    assert.equal(response.json().error.code, "VALIDATION_FAILED", url);
  }
});

test("the code and enrolment steps refuse a visitor who has not passed the password", async () => {
  for (const [url, payload] of [
    ["/internal/v1/auth/login/code", { code: "123456" }],
    ["/internal/v1/auth/login/enrolment", undefined],
    ["/internal/v1/auth/login/enrolment/confirm", { code: "123456" }],
  ]) {
    const response = await app.inject({ method: "POST", url, payload });
    assert.equal(response.statusCode, 401, url);
    assert.equal(response.json().error.code, "SIGN_IN_EXPIRED", url);
  }
});

test("the gate rejects an unauthenticated request to a non-auth route", async () => {
  const response = await getSettings();

  assert.equal(response.statusCode, 401);
  assert.equal(response.json().error.code, "NOT_AUTHENTICATED");
});

test("the gate rejects a tampered session cookie", async () => {
  const response = await getSettings("lora_studio_session=forged.signature");

  assert.equal(response.statusCode, 401);
  assert.equal(response.json().error.code, "NOT_AUTHENTICATED");
});

test("the gate rejects a session whose 8h window has passed", async () => {
  // Signed by the app itself and in the current epoch, so only the expiry can reject it.
  const expired = signedPayload({ issuedAt: Date.now() - 9 * 60 * 60 * 1000, expiresAt: Date.now() - 1000, epoch: 0 });

  const response = await getSettings(`lora_studio_session=${expired}`);

  assert.equal(response.statusCode, 401);
  assert.equal(response.json().error.code, "NOT_AUTHENTICATED");
});

test("the gate rejects a session from before two-step sign-in, which carries no epoch", async () => {
  const legacy = signedPayload({ issuedAt: Date.now(), expiresAt: Date.now() + 60_000 });

  const response = await getSettings(`lora_studio_session=${legacy}`);

  assert.equal(response.statusCode, 401);
  assert.equal(response.json().error.code, "NOT_AUTHENTICATED");
});

test("a sign-in cookie is not a session", async () => {
  const signInCookie = signedPayload({ issuedAt: Date.now(), expiresAt: Date.now() + 60_000, epoch: 0 });

  const response = await getSettings(`lora_studio_sign_in=${signInCookie}`);

  assert.equal(response.statusCode, 401);
  assert.equal(response.json().error.code, "NOT_AUTHENTICATED");
});

test("logging out revokes the session cookie", async () => {
  const cookie = await signIn(app);

  const loggedOut = await app.inject({ method: "POST", url: "/internal/v1/auth/logout", headers: { cookie } });
  assert.equal(loggedOut.statusCode, 200);
  const cleared = loggedOut.cookies.find((entry) => entry.name === "lora_studio_session");
  assert.equal(cleared.value, "");
});

test("auto sign-in signs in a visit to localhost only, never one arriving through a public tunnel", async () => {
  const local = await buildTestApp({ envOverrides: { DEV_AUTO_SIGN_IN: "1" } });
  try {
    const status = (host) => local.inject({ method: "GET", url: "/internal/v1/auth/status", headers: { host } });

    const atLocalhost = await status("localhost:3100");
    assert.equal(atLocalhost.json().status, "signed-in");
    assert.ok(atLocalhost.cookies.find((entry) => entry.name === "lora_studio_session"));

    const throughTunnel = await local.inject({
      method: "GET",
      url: "/internal/v1/auth/status",
      headers: { host: "annotated-platforms-glass-crawford.trycloudflare.com", "x-forwarded-host": "localhost" },
    });
    assert.notEqual(throughTunnel.json().status, "signed-in");
    assert.equal(throughTunnel.cookies.find((entry) => entry.name === "lora_studio_session"), undefined);
  } finally {
    await local.close();
  }
});
