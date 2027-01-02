import { describe, expect, mock, test } from "bun:test";
import { z } from "zod";
import { getStandaloneTranslator } from "@/lib/i18n";

mock.module("next-intl/server", () => ({
  getTranslations: (namespace?: string) =>
    getStandaloneTranslator(namespace as never),
}));

const { getValidationErrorMap } = await import("@/lib/i18n-validation");

describe("lib/i18n-validation", () => {
  test("maps too_small issues for strings, arrays, and numbers", async () => {
    const error = await getValidationErrorMap();

    const strResult = z.string().min(3).safeParse("ab", { error });
    expect(strResult.success).toBe(false);
    if (!strResult.success) {
      expect(strResult.error.issues[0]?.message).toContain("3");
    }

    const arrResult = z.array(z.string()).min(2).safeParse(["only"], { error });
    expect(arrResult.success).toBe(false);
    if (!arrResult.success) {
      expect(arrResult.error.issues[0]?.message).toContain("2");
    }

    const numResult = z.number().min(10).safeParse(4, { error });
    expect(numResult.success).toBe(false);
    if (!numResult.success) {
      expect(numResult.error.issues[0]?.message).toContain("10");
    }
  });

  test("maps too_big issues for strings, arrays, and numbers", async () => {
    const error = await getValidationErrorMap();

    const strResult = z.string().max(4).safeParse("abcdef", { error });
    expect(strResult.success).toBe(false);
    if (!strResult.success) {
      expect(strResult.error.issues[0]?.message).toContain("4");
    }

    const arrResult = z
      .array(z.string())
      .max(1)
      .safeParse(["a", "b"], { error });
    expect(arrResult.success).toBe(false);
    if (!arrResult.success) {
      expect(arrResult.error.issues[0]?.message).toContain("1");
    }

    const numResult = z.number().max(5).safeParse(9, { error });
    expect(numResult.success).toBe(false);
    if (!numResult.success) {
      expect(numResult.error.issues[0]?.message).toContain("5");
    }
  });

  test("maps invalid_format and invalid_type issues", async () => {
    const error = await getValidationErrorMap();

    const emailResult = z.email().safeParse("not-an-email", { error });
    expect(emailResult.success).toBe(false);
    if (!emailResult.success) {
      expect(emailResult.error.issues[0]?.message.length).toBeGreaterThan(0);
    }

    const typeResult = z.string().safeParse(123, { error });
    expect(typeResult.success).toBe(false);
    if (!typeResult.success) {
      expect(typeResult.error.issues[0]?.message.length).toBeGreaterThan(0);
    }
  });

  test("preserves custom refine messages for unmapped issue codes", async () => {
    const error = await getValidationErrorMap();
    const schema = z.string().refine((val) => val === "expected", {
      message: "Custom domain error",
    });

    const result = schema.safeParse("other", { error });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe("Custom domain error");
    }
  });
});
