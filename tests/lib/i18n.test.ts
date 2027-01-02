import { beforeEach, describe, expect, mock, test } from "bun:test";
import { i18n } from "@/constants";

let mockCookieValue: string | undefined;
let shouldThrowOnCookies = false;

mock.module("next/headers", () => ({
  cookies: async () => {
    if (shouldThrowOnCookies) {
      throw new Error("Outside request context");
    }
    return {
      get: (name: string) =>
        name === i18n.cookieName && mockCookieValue !== undefined
          ? { name, value: mockCookieValue }
          : undefined,
    };
  },
}));

const {
  getStandaloneFormatter,
  getStandaloneTranslator,
  isSupportedLocale,
  resolveRequestLocale,
} = await import("@/lib/i18n");

describe("lib/i18n", () => {
  beforeEach(() => {
    mockCookieValue = undefined;
    shouldThrowOnCookies = false;
  });

  describe("isSupportedLocale", () => {
    test("returns true for supported locales", () => {
      for (const locale of i18n.supportedLocales) {
        expect(isSupportedLocale(locale)).toBe(true);
      }
    });

    test("returns false for unsupported or missing values", () => {
      expect(isSupportedLocale("zz-INVALID")).toBe(false);
      expect(isSupportedLocale("")).toBe(false);
      expect(isSupportedLocale(null)).toBe(false);
      expect(isSupportedLocale(undefined)).toBe(false);
    });
  });

  describe("resolveRequestLocale", () => {
    test("prefers a valid explicit locale over the cookie", async () => {
      mockCookieValue = "zz-INVALID";
      const resolved = await resolveRequestLocale(i18n.defaultLocale);
      expect(resolved).toBe(i18n.defaultLocale);
    });

    test("reads a valid locale from the locale cookie when explicit locale is omitted", async () => {
      mockCookieValue = i18n.defaultLocale;
      const resolved = await resolveRequestLocale();
      expect(resolved).toBe(i18n.defaultLocale);
    });

    test("falls back to defaultLocale when both explicit and cookie locales are invalid", async () => {
      mockCookieValue = "zz-INVALID";
      const resolved = await resolveRequestLocale("xx-UNKNOWN");
      expect(resolved).toBe(i18n.defaultLocale);
    });

    test("falls back to defaultLocale when called outside a request lifecycle", async () => {
      shouldThrowOnCookies = true;
      const resolved = await resolveRequestLocale();
      expect(resolved).toBe(i18n.defaultLocale);
    });
  });

  describe("getStandaloneTranslator", () => {
    test("returns a working translator that interpolates ICU arguments", async () => {
      const t = await getStandaloneTranslator("uploads", i18n.defaultLocale);
      const formatted = t("errors.fileTooLarge", { maxSizeMb: 15 });
      expect(typeof formatted).toBe("string");
      expect(formatted).toContain("15");
    });
  });

  describe("getStandaloneFormatter", () => {
    test("formats numbers using configured named formats", async () => {
      const format = await getStandaloneFormatter(i18n.defaultLocale);
      expect(format.number(1234.567, "integer")).toBe("1,235");
      expect(format.number(1234.567, "decimal")).toBe("1,234.57");
      expect(format.number(42, "currency")).toBe("$42.00");
      expect(format.number(0.875, "percent")).toBe("87.5%");
    });

    test("formats dates deterministically in the configured default timeZone", async () => {
      const format = await getStandaloneFormatter(i18n.defaultLocale);
      // 2027-04-09T22:00:00.000Z is 5:00 PM CDT (America/Chicago) on Apr 9, 2027
      const date = new Date("2027-04-09T22:00:00.000Z");
      expect(format.dateTime(date, "short")).toContain("2027");
      expect(format.dateTime(date, "timeOnly")).toContain("5:00");
    });

    test("formats lists using configured named formats", async () => {
      const format = await getStandaloneFormatter(i18n.defaultLocale);
      expect(format.list(["A", "B", "C"], "enumeration")).toBe("A, B, and C");
      expect(format.list(["A", "B"], "disjunction")).toBe("A or B");
    });
  });
});
