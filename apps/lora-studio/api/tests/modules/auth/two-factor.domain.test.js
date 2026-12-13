import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { TOTP } from "otpauth";

import {
  AUTHENTICATOR,
  isCurrent,
  matchAuthenticatorCode,
  readSecondFactorCode,
  signInStatus,
} from "../../../src/modules/auth/domain/two-factor.js";
import { signInLockoutMs } from "../../../src/modules/auth/domain/lockout.js";
import { findRecoveryCode, hashRecoveryCode } from "../../../src/shared/utils/recovery-codes.js";

const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const NOW = 1_800_000_000_000;
const STEP = 30_000;
const totp = new TOTP({ ...AUTHENTICATOR, secret: SECRET });
const codeAt = (timestamp) => totp.generate({ timestamp });
const stepAt = (timestamp) => totp.counter({ timestamp });
const match = (code, lastUsedStep = null) => matchAuthenticatorCode({ secret: SECRET, code, now: NOW, lastUsedStep });

describe("authenticator codes", () => {
  test("the current code is accepted with its step", () => {
    assert.deepEqual(match(codeAt(NOW)), { outcome: "accepted", step: stepAt(NOW) });
  });

  test("one step of clock drift either way is accepted, two is not", () => {
    assert.deepEqual(match(codeAt(NOW - STEP)), { outcome: "accepted", step: stepAt(NOW) - 1 });
    assert.deepEqual(match(codeAt(NOW + STEP)), { outcome: "accepted", step: stepAt(NOW) + 1 });
    assert.deepEqual(match(codeAt(NOW - 2 * STEP)), { outcome: "invalid" });
    assert.deepEqual(match(codeAt(NOW + 2 * STEP)), { outcome: "invalid" });
  });

  test("a code from the step that last signed in, or an earlier one, is reused", () => {
    assert.deepEqual(match(codeAt(NOW), stepAt(NOW)), { outcome: "reused" });
    assert.deepEqual(match(codeAt(NOW - STEP), stepAt(NOW)), { outcome: "reused" });
    assert.deepEqual(match(codeAt(NOW + STEP), stepAt(NOW)), { outcome: "accepted", step: stepAt(NOW) + 1 });
  });

  test("a code that never matched stays invalid after a sign-in", () => {
    const wrong = String((Number(codeAt(NOW)) + 1) % 1_000_000).padStart(6, "0");
    assert.deepEqual(match(wrong, stepAt(NOW)), { outcome: "invalid" });
  });
});

describe("reading the code field", () => {
  test("six digits are an authenticator code, spaces allowed", () => {
    assert.deepEqual(readSecondFactorCode("123 456"), { kind: "authenticator", value: "123456" });
  });

  test("ten characters are a recovery code, with or without the dash, in any case", () => {
    assert.deepEqual(readSecondFactorCode("ABCDE-FGH23"), { kind: "recovery", value: "abcdefgh23" });
  });

  test("anything else is not a code", () => {
    for (const input of ["12345", "1234567", "abcde-fgh2", "abcde-fgh1o", ""]) {
      assert.equal(readSecondFactorCode(input), null, input);
    }
  });
});

describe("recovery code hashes", () => {
  test("a code finds its own hash and no other", async () => {
    const entries = [await hashRecoveryCode("abcdefgh23"), await hashRecoveryCode("zyxwvuts98")];
    assert.equal(await findRecoveryCode("zyxwvuts98", entries), entries[1]);
    assert.equal(await findRecoveryCode("abcdefgh24", entries), null);
    assert.doesNotMatch(JSON.stringify(entries), /abcdefgh23/);
  });
});

describe("cookie currency and sign-in status", () => {
  const current = { now: NOW, sessionEpoch: 2 };

  test("a cookie counts only before it expires and only in its epoch", () => {
    assert.equal(isCurrent({ expiresAt: NOW + 1, epoch: 2 }, current), true);
    assert.equal(isCurrent({ expiresAt: NOW, epoch: 2 }, current), false);
    assert.equal(isCurrent({ expiresAt: NOW + 1, epoch: 1 }, current), false);
    assert.equal(isCurrent({ expiresAt: NOW + 1 }, current), false);
    assert.equal(isCurrent(null, current), false);
  });

  test("status follows the stored credentials, then the cookies", () => {
    const valid = { expiresAt: NOW + 1, epoch: 0 };
    const status = (credentials, cookies) =>
      signInStatus({ sessionEpoch: 0, ...credentials }, { session: null, signIn: null, now: NOW, ...cookies });

    assert.equal(status({ hasPassword: false, enrolled: false }, { session: valid }), "setup-required");
    assert.equal(status({ hasPassword: true, enrolled: true }, { session: valid }), "signed-in");
    assert.equal(status({ hasPassword: true, enrolled: true }, { signIn: valid }), "code-required");
    assert.equal(status({ hasPassword: true, enrolled: false }, { signIn: valid }), "enrolment-required");
    assert.equal(status({ hasPassword: true, enrolled: false }, { session: valid }), "signed-out");
    assert.equal(status({ hasPassword: true, enrolled: true }, {}), "signed-out");
  });
});

describe("sign-in lockout", () => {
  test("four failures in a row cost nothing; the fifth locks for a minute, doubling to an hour", () => {
    assert.equal(signInLockoutMs(0), 0);
    assert.equal(signInLockoutMs(4), 0);
    assert.equal(signInLockoutMs(5), 60_000);
    assert.equal(signInLockoutMs(6), 120_000);
    assert.equal(signInLockoutMs(10), 1_920_000);
    assert.equal(signInLockoutMs(11), 3_600_000);
    assert.equal(signInLockoutMs(500), 3_600_000);
  });
});
