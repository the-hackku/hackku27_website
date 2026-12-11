import { describe, expect, test } from "bun:test";
import {
  isSeedEmail,
  SEED_EMAIL_DOMAIN,
} from "@/lib/auth/dev-seed-login-client";

describe("lib/auth/dev-seed-login-client", () => {
  test("exports the expected seed email domain", () => {
    expect(SEED_EMAIL_DOMAIN).toBe("@seed.hackku.org");
  });

  describe("isSeedEmail", () => {
    test("accepts valid @seed.hackku.org addresses regardless of case or whitespace", () => {
      expect(isSeedEmail("judge1@seed.hackku.org")).toBe(true);
      expect(isSeedEmail("  ADMIN@SEED.HACKKU.ORG  ")).toBe(true);
      expect(isSeedEmail("hacker+1@seed.hackku.org")).toBe(true);
    });

    test("rejects non-seed domains and lookalikes", () => {
      expect(isSeedEmail("user@hackku.org")).toBe(false);
      expect(isSeedEmail("user@notseed.hackku.org")).toBe(false);
      expect(isSeedEmail("user@seed.hackku.org.evil.com")).toBe(false);
      expect(isSeedEmail("")).toBe(false);
    });
  });
});
