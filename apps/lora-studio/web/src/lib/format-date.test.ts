import { afterEach, describe, expect, it } from "vitest";

import { setLocale } from "@/i18n";

import { formatDateTime } from "./format-date";

/**
 * Times are built from local-time components rather than ISO strings with a `Z`, so the
 * suite asserts the same thing in every timezone — the formatter deliberately renders in
 * the runtime's own zone (see format-date.ts).
 */
function localIso(year: number, month: number, day: number, hour: number, minute: number): string {
  return new Date(year, month - 1, day, hour, minute).toISOString();
}

/** ICU puts a narrow no-break space before AM/PM; compare on plain spaces. */
const plain = (text: string) => text.replace(/\s/g, " ");

afterEach(() => setLocale("en"));

describe("formatDateTime", () => {
  it("always carries both the date and the time of day", () => {
    expect(plain(formatDateTime(localIso(2026, 7, 28, 9, 0)))).toBe("Jul 28, 2026, 9:00 AM");
    expect(plain(formatDateTime(localIso(2026, 7, 28, 23, 0)))).toBe("Jul 28, 2026, 11:00 PM");
  });

  it("distinguishes two entries on the same day", () => {
    expect(formatDateTime(localIso(2026, 7, 28, 9, 0))).not.toBe(formatDateTime(localIso(2026, 7, 28, 23, 0)));
  });

  it("stays absolute however recent the timestamp is — no \"3 hours ago\"", () => {
    const rendered = plain(formatDateTime(new Date().toISOString()));
    expect(rendered).toMatch(/^[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2} (AM|PM)$/);
  });

  it("pads the minute but not the hour", () => {
    expect(plain(formatDateTime(localIso(2026, 1, 5, 7, 5)))).toBe("Jan 5, 2026, 7:05 AM");
  });

  it("adds the seconds on request, to tell apart two entries in the same minute", () => {
    const first = new Date(2026, 11, 6, 14, 42, 0).toISOString();
    const second = new Date(2026, 11, 6, 14, 42, 2).toISOString();
    expect(formatDateTime(first)).toBe(formatDateTime(second));
    expect(plain(formatDateTime(first, { seconds: true }))).toBe("Dec 6, 2026, 2:42:00 PM");
    expect(plain(formatDateTime(second, { seconds: true }))).toBe("Dec 6, 2026, 2:42:02 PM");

    setLocale("cn");
    expect(formatDateTime(second, { seconds: true })).toBe("2026年12月6日 14:42:02");
  });

  it("follows the chosen language, switching without a reload", () => {
    const at = localIso(2026, 8, 14, 11, 55);
    expect(plain(formatDateTime(at))).toBe("Aug 14, 2026, 11:55 AM");

    setLocale("cn");
    expect(formatDateTime(at)).toBe("2026年8月14日 11:55");
  });
});
