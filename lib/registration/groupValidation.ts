import { event } from "@/constants";
import { isOrgManagerRole } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import {
  checkUserSatisfiesRequiredProvider,
  countGroupStudentMembers,
  getUserActiveStudentGroup,
} from "@/lib/registration/groupQueries";
import {
  type GroupRegistrationMetadata,
  isGroupCutoffPassed,
  matchesAllowedEmailDomain,
} from "@/types/schemas/groupRegistrationOrg";

type DbOrTx = Pick<typeof db, "select" | "query">;

export const ELIGIBLE_GROUP_STUDENT_ROLES = new Set(["hacker", "visitor"]);

export type GroupEligibilityResult =
  | {
      eligible: true;
      existingMembership: { id: string; role: string } | null;
      existingReg: { id: string; role: string } | null;
    }
  | {
      eligible: false;
      code: "FORBIDDEN" | "BAD_REQUEST" | "CONFLICT";
      error: string;
    };

export function isRegistrationClosed(now: Date = new Date()): boolean {
  return now > new Date(event.endDate);
}

export function isEligibleGroupStudentRole(
  role: string | null | undefined,
): boolean {
  return Boolean(role && ELIGIBLE_GROUP_STUDENT_ROLES.has(role.toLowerCase()));
}

/**
 * Single source of truth for verifying whether a user may join a group registration
 * as a student member. Shared by `joinGroupRegistration` and Better Auth's
 * `organizationHooks` (`beforeAcceptInvitation`, `beforeAddMember`, `member.create.before`).
 */
export async function validateUserEligibleForGroupJoin(params: {
  group: { id: string; name: string; metadata: GroupRegistrationMetadata };
  userId: string;
  userEmail: string;
  emailVerified: boolean;
  userRole: string | null | undefined;
  executor?: DbOrTx;
}): Promise<GroupEligibilityResult> {
  const {
    group,
    userId,
    userEmail,
    emailVerified,
    userRole,
    executor = db,
  } = params;

  const existingMembership = await executor.query.member.findFirst({
    where: { organizationId: group.id, userId },
    columns: { id: true, role: true },
  });

  if (existingMembership && isOrgManagerRole(existingMembership.role)) {
    return {
      eligible: false,
      code: "CONFLICT",
      error:
        "You are already a manager of this group registration and cannot join as a student member.",
    };
  }

  if (
    !existingMembership &&
    isGroupCutoffPassed(group.metadata.visitStartTime)
  ) {
    return {
      eligible: false,
      code: "BAD_REQUEST",
      error:
        "This group registration is closed and no longer accepting members.",
    };
  }

  if (!isEligibleGroupStudentRole(userRole)) {
    return {
      eligible: false,
      code: "FORBIDDEN",
      error: `Accounts with role "${userRole ?? "unknown"}" cannot join a group registration.`,
    };
  }

  if (group.metadata.requiredSignInProvider) {
    const providerOk = await checkUserSatisfiesRequiredProvider(
      userId,
      emailVerified,
      group.metadata.requiredSignInProvider,
      executor,
    );
    if (!providerOk) {
      return {
        eligible: false,
        code: "FORBIDDEN",
        error:
          "Your account does not use the sign-in provider required by this group.",
      };
    }
  }

  if (
    group.metadata.allowedEmailDomain &&
    !matchesAllowedEmailDomain(userEmail, group.metadata.allowedEmailDomain)
  ) {
    return {
      eligible: false,
      code: "FORBIDDEN",
      error: "Your email domain is not allowed for this group registration.",
    };
  }

  if (!existingMembership && group.metadata.headCount !== undefined) {
    const currentStudentCount = await countGroupStudentMembers(
      group.id,
      executor,
    );
    if (currentStudentCount >= group.metadata.headCount) {
      return {
        eligible: false,
        code: "CONFLICT",
        error:
          "This group registration has reached its maximum head count and is no longer accepting new members.",
      };
    }
  }

  const activeStudentGroup = await getUserActiveStudentGroup(userId, executor);
  if (activeStudentGroup && activeStudentGroup.organizationId !== group.id) {
    return {
      eligible: false,
      code: "CONFLICT",
      error:
        "You are already a member of another group registration. Contact your current group leader to be removed first.",
    };
  }

  const existingReg = await executor.query.registrationInfo.findFirst({
    where: { userId },
    columns: { id: true, role: true },
  });

  if (existingReg) {
    if (
      existingReg.role === "hacker" &&
      group.metadata.registrationType === "visiting"
    ) {
      return {
        eligible: false,
        code: "CONFLICT",
        error:
          "You are already registered as a participating hacker and cannot join a visiting group.",
      };
    }
    if (
      existingReg.role === "visitor" &&
      group.metadata.registrationType === "participating"
    ) {
      return {
        eligible: false,
        code: "CONFLICT",
        error:
          "You are already registered as a visitor. Contact your group leader to be removed first.",
      };
    }
    if (
      existingReg.role !== "hacker" &&
      !(
        existingReg.role === "visitor" &&
        group.metadata.registrationType === "visiting"
      )
    ) {
      return {
        eligible: false,
        code: "CONFLICT",
        error: `Your current registration role ("${existingReg.role}") is not compatible with this group.`,
      };
    }
  }

  return {
    eligible: true,
    existingMembership: existingMembership ?? null,
    existingReg: existingReg ?? null,
  };
}
