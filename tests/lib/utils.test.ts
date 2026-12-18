import { describe, expect, test } from "bun:test";
import { cn, formatDecimal, formatPercent } from "@/lib/utils";

describe("lib/utils", () => {
  describe("cn", () => {
    test("merges class names and resolves Tailwind conflicts", () => {
      expect(cn("px-2", "py-1", "px-4")).toBe("py-1 px-4");
    });

    test("handles conditional and falsy class values", () => {
      expect(cn("base", false && "hidden", undefined, null, "active")).toBe(
        "base active",
      );
      expect(cn()).toBe("");
    });
  });

  describe("formatDecimal", () => {
    test("formats finite numbers with default and custom precision", () => {
      expect(formatDecimal(3.14159)).toBe("3.14");
      expect(formatDecimal(3.14159, 3)).toBe("3.142");
      expect(formatDecimal(0, 0)).toBe("0");
      expect(formatDecimal(-1.5, 2)).toBe("-1.50");
    });

    test("returns em dash for non-finite values", () => {
      expect(formatDecimal(Number.NaN)).toBe("—");
      expect(formatDecimal(Number.POSITIVE_INFINITY)).toBe("—");
      expect(formatDecimal(Number.NEGATIVE_INFINITY)).toBe("—");
    });
  });

  describe("formatPercent", () => {
    test("formats ratios as percentages with one decimal place", () => {
      expect(formatPercent(0)).toBe("0.0%");
      expect(formatPercent(0.755)).toBe("75.5%");
      expect(formatPercent(1)).toBe("100.0%");
    });

    test("returns em dash for non-finite values", () => {
      expect(formatPercent(Number.NaN)).toBe("—");
      expect(formatPercent(Number.POSITIVE_INFINITY)).toBe("—");
      expect(formatPercent(Number.NEGATIVE_INFINITY)).toBe("—");
    });
  });
});
