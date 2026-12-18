import { describe, expect, it } from "bun:test";
import {
  GROUP_REGISTRATION_METADATA_TYPE,
  generateGroupJoinCode,
  groupRegistrationMetadataSchema,
  isGroupCutoffPassed,
  matchesAllowedEmailDomain,
  parseGroupRegistrationMetadata,
} from "@/types/schemas/groupRegistrationOrg";

describe("types/schemas/groupRegistrationOrg", () => {
  describe("groupRegistrationMetadataSchema constraints", () => {
    it("rejects prefilledQuestions on a visiting group", () => {
      const result = groupRegistrationMetadataSchema.safeParse({
        type: GROUP_REGISTRATION_METADATA_TYPE,
        registrationType: "visiting",
        prefilledQuestions: {
          currentSchool: "University of Kansas",
        },
      });
      expect(result.success).toBe(false);
    });

    it("rejects personal identity and waiver fields inside prefilledQuestions", () => {
      const result = groupRegistrationMetadataSchema.safeParse({
        type: GROUP_REGISTRATION_METADATA_TYPE,
        registrationType: "participating",
        prefilledQuestions: {
          firstName: "Locked",
          agreeHackKUCode: true,
        },
      });
      expect(result.success).toBe(false);
    });

    it("rejects zero, negative, or non-integer headCount values", () => {
      expect(
        groupRegistrationMetadataSchema.safeParse({
          type: GROUP_REGISTRATION_METADATA_TYPE,
          registrationType: "participating",
          headCount: 0,
        }).success,
      ).toBe(false);
      expect(
        groupRegistrationMetadataSchema.safeParse({
          type: GROUP_REGISTRATION_METADATA_TYPE,
          registrationType: "participating",
          headCount: -5,
        }).success,
      ).toBe(false);
      expect(
        groupRegistrationMetadataSchema.safeParse({
          type: GROUP_REGISTRATION_METADATA_TYPE,
          registrationType: "participating",
          headCount: 12.5,
        }).success,
      ).toBe(false);
      expect(
        groupRegistrationMetadataSchema.safeParse({
          type: GROUP_REGISTRATION_METADATA_TYPE,
          registrationType: "participating",
          headCount: 25,
        }).success,
      ).toBe(true);
    });
  });

  describe("matchesAllowedEmailDomain", () => {
    it("matches exact domain case-insensitively and blocks suffix/subdomain spoofing", () => {
      expect(matchesAllowedEmailDomain("Alice@KU.EDU", "ku.edu")).toBe(true);
      expect(matchesAllowedEmailDomain("alice@evil-ku.edu", "ku.edu")).toBe(
        false,
      );
      expect(matchesAllowedEmailDomain("alice@home.ku.edu", "ku.edu")).toBe(
        false,
      );
      expect(
        matchesAllowedEmailDomain("alice@home.ku.edu", "home.ku.edu"),
      ).toBe(true);
    });
  });

  describe("cutoff, join code, and metadata parsing helpers", () => {
    it("evaluates visitStartTime cutoff accurately", () => {
      const now = new Date("2027-04-10T15:00:00Z");
      expect(isGroupCutoffPassed("2027-04-10T14:00:00Z", now)).toBe(true);
      expect(isGroupCutoffPassed("2027-04-10T16:00:00Z", now)).toBe(false);
      expect(isGroupCutoffPassed(undefined, now)).toBe(false);
    });

    it("generates lowercase alphanumeric join codes with suffix", () => {
      const code = generateGroupJoinCode("University of Kansas!");
      expect(code).toMatch(/^university-of-kansas-[a-z0-9]{6}$/);
    });

    it("parses JSON-stringified metadata as well as object metadata", () => {
      const parsed = parseGroupRegistrationMetadata(
        JSON.stringify({
          type: GROUP_REGISTRATION_METADATA_TYPE,
          registrationType: "participating",
        }),
      );
      expect(parsed?.registrationType).toBe("participating");
    });
  });
});
