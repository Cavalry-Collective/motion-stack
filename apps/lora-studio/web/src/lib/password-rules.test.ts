import { describe, expect, it } from "vitest";

import { MIN_PASSWORD_LENGTH, newPasswordErrors, passwordMismatch, passwordTooShort } from "./password-rules";

describe("passwordMismatch", () => {
  it("treats an empty confirmation as not matching a typed password", () => {
    expect(passwordMismatch("newpass1", "")).toBe(true);
  });

  it("is true once the two disagree", () => {
    expect(passwordMismatch("newpass1", "newpass2")).toBe(true);
  });

  it("is false once they match", () => {
    expect(passwordMismatch("newpass1", "newpass1")).toBe(false);
  });
});

describe("newPasswordErrors", () => {
  it("asks for both fields when nothing is typed", () => {
    expect(newPasswordErrors("", "")).toEqual({ next: "required", confirm: "required" });
  });

  it("asks for the confirmation when only the new password is typed", () => {
    expect(newPasswordErrors("newpass1", "")).toEqual({ next: null, confirm: "required" });
  });

  it("names a short password and a confirmation that differs", () => {
    expect(newPasswordErrors("short", "other")).toEqual({ next: "too-short", confirm: "mismatch" });
  });

  it("passes a long enough password typed twice", () => {
    expect(newPasswordErrors("newpass1", "newpass1")).toEqual({ next: null, confirm: null });
  });
});

describe("passwordTooShort", () => {
  it("is false until something is typed", () => {
    expect(passwordTooShort("")).toBe(false);
  });

  it("holds a new password to the backend's minimum length", () => {
    expect(passwordTooShort("a".repeat(MIN_PASSWORD_LENGTH - 1))).toBe(true);
    expect(passwordTooShort("a".repeat(MIN_PASSWORD_LENGTH))).toBe(false);
  });
});
