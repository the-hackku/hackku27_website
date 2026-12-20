import { describe, expect, it } from "bun:test";
import {
  computeGroupProgressSteps,
  GROUP_REGISTRATION_METADATA_TYPE,
  generateGroupJoinCode,
  getGroupProgressStageFromEvaluation,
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

    it("rejects non-lockable personal identity, preference, and waiver fields inside prefilledQuestions", () => {
      for (const disallowed of [
        { firstName: "Locked" },
        { agreeHackKUCode: true },
        { tShirtSize: "M" },
        { dietaryRestrictions: "Vegan" },
        { specialAccommodations: "None" },
        { shareWithMLH: true },
        { receiveEmails: true },
        { shareEmailWithSponsors: true },
      ]) {
        const result = groupRegistrationMetadataSchema.safeParse({
          type: GROUP_REGISTRATION_METADATA_TYPE,
          registrationType: "participating",
          prefilledQuestions: disallowed,
        });
        expect(result.success).toBe(false);
      }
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

  describe("computeGroupProgressSteps", () => {
    it("always includes the Approval step and marks it completed when skipped", () => {
      const steps = computeGroupProgressSteps("join_group", {
        requireApproval: false,
      });
      expect(steps.map((s) => [s.id, s.state])).toEqual([
        ["sign_in", "completed"],
        ["approval", "completed"],
        ["join_group", "current"],
        ["registration", "upcoming"],
        ["complete", "upcoming"],
      ]);
    });

    it("tracks approval_pending, registration, and complete stages accurately", () => {
      expect(
        computeGroupProgressSteps("approval_pending", {
          requireApproval: true,
        }).map((s) => s.state),
      ).toEqual(["completed", "current", "upcoming", "upcoming", "upcoming"]);

      expect(
        computeGroupProgressSteps("registration", {
          requireApproval: false,
        }).map((s) => s.state),
      ).toEqual([
        "completed",
        "completed",
        "completed",
        "current",
        "upcoming",
      ]);

      expect(
        computeGroupProgressSteps("complete", {
          requireApproval: true,
        }).map((s) => s.state),
      ).toEqual([
        "completed",
        "completed",
        "completed",
        "completed",
        "completed",
      ]);
    });
    it("distinguishes blocked approval_rejected and blocked join_group based on requireApproval", () => {
      expect(
        computeGroupProgressSteps("approval_rejected", {
          requireApproval: true,
        }).map((s) => [s.id, s.state]),
      ).toEqual([
        ["sign_in", "completed"],
        ["approval", "blocked"],
        ["join_group", "upcoming"],
        ["registration", "upcoming"],
        ["complete", "upcoming"],
      ]);

      expect(
        computeGroupProgressSteps("blocked", {
          requireApproval: false,
        }).map((s) => [s.id, s.state]),
      ).toEqual([
        ["sign_in", "completed"],
        ["approval", "completed"],
        ["join_group", "blocked"],
        ["registration", "upcoming"],
        ["complete", "upcoming"],
      ]);

      expect(
        computeGroupProgressSteps("blocked", {
          requireApproval: true,
        }).map((s) => [s.id, s.state]),
      ).toEqual([
        ["sign_in", "completed"],
        ["approval", "upcoming"],
        ["join_group", "blocked"],
        ["registration", "upcoming"],
        ["complete", "upcoming"],
      ]);
    });

    it("maps GroupJoinEvaluation statuses to the expected progress stage", () => {
      expect(getGroupProgressStageFromEvaluation({ status: "not_found" })).toBe(
        null,
      );
      expect(
        getGroupProgressStageFromEvaluation({
          status: "approval_pending",
          groupName: "KU",
        }),
      ).toBe("approval_pending");
      expect(
        getGroupProgressStageFromEvaluation({
          status: "already_member",
          groupName: "KU",
          registrationType: "participating",
          isRegistered: false,
        }),
      ).toBe("registration");
      expect(
        getGroupProgressStageFromEvaluation({
          status: "already_member",
          groupName: "KU",
          registrationType: "participating",
          isRegistered: true,
        }),
      ).toBe("complete");
    });
  });
});
