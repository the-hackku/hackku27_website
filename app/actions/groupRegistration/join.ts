"use server";

import { createId } from "@paralleldrive/cuid2";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { revalidateGroupRegistrationPaths } from "@/app/actions/groupRegistration/actionHelpers";
import {
  invitation as invitationTable,
  member as memberTable,
} from "@/db/schema";
import { logAuditEvent } from "@/lib/auditLog";
import { getAuthorizedSession } from "@/lib/auth/auth";
import { isOrgManagerRole } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import {
  checkUserSatisfiesRequiredProvider,
  countGroupStudentMembers,
  findGroupByJoinCode,
  findLatestGroupInvitation,
  getUserActiveStudentGroup,
  isEmailBlockedForGroup,
} from "@/lib/registration/groupQueries";
import {
  isEligibleGroupStudentRole,
  validateUserEligibleForGroupJoin,
} from "@/lib/registration/groupValidation";
import { acquireGroupAndUserLocks } from "@/lib/registration/locks";
import { applyPrefilledQuestionsToUserRegistration } from "@/lib/registration/prefilledQuestions";
import { TURNSTILE_ACTIONS, verifyTurnstileToken } from "@/lib/turnstile";
import {
  GROUP_JOIN_CODE_COOKIE,
  GROUP_NEW_USER_COOKIE,
} from "@/types/client-constants";
import {
  type ActionResult,
  type GroupJoinDetails,
  type GroupJoinEvaluation,
  isGroupCutoffPassed,
  matchesAllowedEmailDomain,
  type OverwriteFieldPreview,
  PREFILLED_QUESTION_LABELS,
  type PrefilledQuestionKey,
  type PrefilledQuestions,
  type PublicGroupInfo,
} from "@/types/schemas/groupRegistrationOrg";

const APPROVAL_EXPIRY_MS = 30 * 24 * 60 * 60 * 1000;

async function hasVerifiedNewGroupUserCookie(
  userId: string,
  groupSlug: string,
): Promise<boolean> {
  try {
    const cookieStore = await cookies();
    const newUserCookie = cookieStore.get(GROUP_NEW_USER_COOKIE)?.value;
    return newUserCookie === `${userId}:${groupSlug}`;
  } catch {
    return false;
  }
}

function formatPreviewValue(value: unknown): string {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  if (typeof value === "boolean") {
    return value ? "Yes" : "No";
  }
  if (Array.isArray(value)) {
    return value.length > 0 ? value.join(", ") : "—";
  }
  return String(value);
}

function buildOverwriteFieldList(
  prefilled: PrefilledQuestions | undefined,
  existingReg: {
    roleInfo: Record<string, unknown>;
  },
): OverwriteFieldPreview[] {
  if (!prefilled) {
    return [];
  }
  const list: OverwriteFieldPreview[] = [];
  for (const [rawKey, newVal] of Object.entries(prefilled)) {
    if (newVal === undefined) {
      continue;
    }
    const key = rawKey as PrefilledQuestionKey;
    list.push({
      field: key,
      label: PREFILLED_QUESTION_LABELS[key] ?? key,
      currentValue: formatPreviewValue(existingReg.roleInfo[key]),
      newValue: formatPreviewValue(newVal),
    });
  }
  return list;
}

async function clearGroupJoinCookies() {
  try {
    const cookieStore = await cookies();
    cookieStore.delete(GROUP_JOIN_CODE_COOKIE);
    cookieStore.delete(GROUP_NEW_USER_COOKIE);
  } catch {
    // Ignore outside mutable cookie context (e.g., unit tests or RSC render)
  }
}

/**
 * Minimal public metadata for unauthenticated visitors to `/register/group/[joinCode]`
 * and `/signin?joinCode=[joinCode]`.
 * Never exposes `allowedEmailDomain` (except when email-only sign-in is required),
 * `prefilledQuestions`, or member lists.
 */
export async function getPublicGroupInfo(
  joinCode: string,
): Promise<PublicGroupInfo> {
  const group = await findGroupByJoinCode(joinCode);
  if (!group) {
    return { exists: false };
  }

  let isFull = false;
  if (group.metadata.headCount !== undefined) {
    const studentCount = await countGroupStudentMembers(group.id);
    isFull = studentCount >= group.metadata.headCount;
  }

  return {
    exists: true,
    name: group.name,
    requiredSignInProvider: group.metadata.requiredSignInProvider,
    ...(group.metadata.requiredSignInProvider === "email" &&
    group.metadata.allowedEmailDomain
      ? { allowedEmailDomain: group.metadata.allowedEmailDomain }
      : {}),
    isClosed: isGroupCutoffPassed(group.metadata.visitStartTime),
    isFull,
  };
}

/**
 * Evaluates the authenticated user's eligibility and exact UI state for joining a group.
 * Implicit auto-join requires the server-set `httpOnly` `GROUP_NEW_USER_COOKIE`.
 */
export async function evaluateGroupJoin(
  joinCode: string,
): Promise<GroupJoinEvaluation> {
  const session = await getAuthorizedSession({ skipCache: true });
  const { userId } = session.session;

  const group = await findGroupByJoinCode(joinCode);
  if (!group) {
    return { status: "not_found" };
  }

  const [
    existingMembership,
    activeStudentGroup,
    existingReg,
    userRecord,
    memberCount,
  ] = await Promise.all([
    db.query.member.findFirst({
      where: { organizationId: group.id, userId },
      columns: { id: true, role: true },
    }),
    getUserActiveStudentGroup(userId),
    db.query.registrationInfo.findFirst({
      where: { userId },
      columns: {
        id: true,
        role: true,
        tShirtSize: true,
        dietaryRestrictions: true,
        specialAccommodations: true,
        roleInfo: true,
      },
    }),
    db.query.user.findFirst({
      where: { id: userId },
      columns: { id: true, email: true, emailVerified: true, role: true },
    }),
    group.metadata.headCount !== undefined
      ? countGroupStudentMembers(group.id)
      : Promise.resolve(0),
  ]);

  const groupDetails: GroupJoinDetails = {
    ...(group.metadata.headCount !== undefined
      ? { headCount: group.metadata.headCount }
      : {}),
    memberCount,
    ...(group.metadata.visitStartTime
      ? { visitStartTime: group.metadata.visitStartTime }
      : {}),
    requireApproval: Boolean(group.metadata.requireApproval),
  };

  // Managers visiting their own group's join link should not be treated as students.
  if (existingMembership && isOrgManagerRole(existingMembership.role)) {
    return {
      status: "already_manager",
      groupName: group.name,
      groupDetails,
    };
  }

  // Existing student members of this group bypass cutoff and head count so they can continue to registration.
  if (existingMembership) {
    return {
      status: "already_member",
      groupName: group.name,
      registrationType: group.metadata.registrationType,
      isRegistered: Boolean(existingReg),
      groupDetails,
    };
  }

  if (isGroupCutoffPassed(group.metadata.visitStartTime)) {
    return { status: "closed", groupName: group.name, groupDetails };
  }

  if (
    group.metadata.headCount !== undefined &&
    memberCount >= group.metadata.headCount
  ) {
    return { status: "full", groupName: group.name, groupDetails };
  }

  const userRole = userRecord?.role ?? session.session.role;
  if (!isEligibleGroupStudentRole(userRole)) {
    return {
      status: "conflict_incompatible_role",
      groupName: group.name,
      currentRole: userRole,
      groupDetails,
    };
  }

  const userEmail = userRecord?.email ?? "";
  const emailVerified = Boolean(userRecord?.emailVerified);

  if (group.metadata.requiredSignInProvider) {
    const providerOk = await checkUserSatisfiesRequiredProvider(
      userId,
      emailVerified,
      group.metadata.requiredSignInProvider,
    );
    if (!providerOk) {
      return {
        status: "wrong_provider",
        groupName: group.name,
        requiredSignInProvider: group.metadata.requiredSignInProvider,
        groupDetails,
      };
    }
  }

  if (
    group.metadata.allowedEmailDomain &&
    !matchesAllowedEmailDomain(userEmail, group.metadata.allowedEmailDomain)
  ) {
    return {
      status: "wrong_domain",
      groupName: group.name,
      allowedEmailDomain: group.metadata.allowedEmailDomain,
      userEmail,
      groupDetails,
    };
  }

  if (
    existingReg?.role === "visitor" &&
    group.metadata.registrationType === "participating"
  ) {
    return {
      status: "conflict_visitor_to_participating",
      groupName: group.name,
      ...(activeStudentGroup
        ? { currentGroupName: activeStudentGroup.name }
        : {}),
      groupDetails,
    };
  }

  if (activeStudentGroup && activeStudentGroup.organizationId !== group.id) {
    return {
      status: "in_other_group",
      groupName: group.name,
      currentGroupName: activeStudentGroup.name,
      groupDetails,
    };
  }

  // Check manager blocklist before approval/join states.
  if (await isEmailBlockedForGroup(group.id, userEmail)) {
    return {
      status: "approval_blocked",
      groupName: group.name,
      groupDetails,
    };
  }

  // If the group requires manager approval, check Better Auth's invitation table before allowing join/registration.
  if (group.metadata.requireApproval) {
    const latestInvitation = await findLatestGroupInvitation(
      group.id,
      userEmail,
    );
    const isApproved =
      latestInvitation?.status === "pending" &&
      latestInvitation.expiresAt > new Date();

    if (!isApproved) {
      if (latestInvitation?.status === "approval_requested") {
        return {
          status: "approval_pending",
          groupName: group.name,
          groupDetails,
        };
      }
      if (latestInvitation?.status === "rejected") {
        return {
          status: "approval_rejected",
          groupName: group.name,
          groupDetails,
        };
      }
      return {
        status: "approval_required",
        groupName: group.name,
        registrationType: group.metadata.registrationType,
        groupDetails,
      };
    }
  }

  if (existingReg) {
    if (
      existingReg.role === "hacker" &&
      group.metadata.registrationType === "visiting"
    ) {
      return {
        status: "conflict_hacker_to_visiting",
        groupName: group.name,
        groupDetails,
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
        status: "conflict_incompatible_role",
        groupName: group.name,
        currentRole: existingReg.role,
        groupDetails,
      };
    }

    const overwrittenFields = buildOverwriteFieldList(
      group.metadata.prefilledQuestions,
      {
        roleInfo: existingReg.roleInfo as Record<string, unknown>,
      },
    );
    return {
      status: "ready_consent_overwrite",
      groupName: group.name,
      registrationType: group.metadata.registrationType,
      overwrittenFields,
      groupDetails,
    };
  }

  const isNewAccountViaCookie = await hasVerifiedNewGroupUserCookie(
    userId,
    group.slug,
  );
  if (isNewAccountViaCookie) {
    return {
      status: "ready_implicit_join",
      groupName: group.name,
      registrationType: group.metadata.registrationType,
      groupDetails,
    };
  }

  return {
    status: "ready_consent_new",
    groupName: group.name,
    registrationType: group.metadata.registrationType,
    groupDetails,
  };
}

/**
 * Adds the authenticated user to a group registration after full server-side validation.
 * Implicit join is ONLY permitted when the server-set `httpOnly` `GROUP_NEW_USER_COOKIE`
 * matches `${userId}:${group.slug}` — never trusted from client parameters alone.
 */
export async function joinGroupRegistration(
  joinCode: string,
  options?: {
    acceptedConsent?: boolean;
    implicit?: boolean;
    turnstileToken?: string;
  },
): Promise<ActionResult<{ redirectTo: string }>> {
  const session = await getAuthorizedSession({ skipCache: true });
  const { userId } = session.session;

  const group = await findGroupByJoinCode(joinCode);
  if (!group) {
    return { success: false, error: "Group registration not found." };
  }

  let verifiedImplicit = false;
  if (options?.implicit) {
    verifiedImplicit = await hasVerifiedNewGroupUserCookie(userId, group.slug);
    if (!verifiedImplicit) {
      return {
        success: false,
        error:
          "You must confirm consent before joining this group registration.",
      };
    }
  }

  if (!(options?.acceptedConsent || verifiedImplicit)) {
    return {
      success: false,
      error: "You must confirm consent before joining this group registration.",
    };
  }

  if (!verifiedImplicit) {
    const turnstileResult = await verifyTurnstileToken({
      token: options?.turnstileToken,
      expectedAction: TURNSTILE_ACTIONS.groupJoin,
    });
    if (!turnstileResult.success) {
      return { success: false, error: turnstileResult.error };
    }
  }

  const userRecord = await db.query.user.findFirst({
    where: { id: userId },
    columns: { id: true, email: true, emailVerified: true, role: true },
  });
  const userEmail = userRecord?.email ?? "";
  const emailVerified = Boolean(userRecord?.emailVerified);
  const userRole = userRecord?.role ?? session.session.role;

  const txResult = await db.transaction(async (tx) => {
    await acquireGroupAndUserLocks(tx, {
      organizationIds: [group.id],
      userIds: [userId],
    });

    const eligibility = await validateUserEligibleForGroupJoin({
      group,
      userId,
      userEmail,
      emailVerified,
      userRole,
      executor: tx,
    });
    if (!eligibility.eligible) {
      return { ok: false as const, error: eligibility.error };
    }

    const { existingMembership, existingReg } = eligibility;

    if (
      !existingMembership &&
      (await isEmailBlockedForGroup(group.id, userEmail, tx))
    ) {
      return {
        ok: false as const,
        error: "You have been blocked from joining this group registration.",
      };
    }

    let approvedInvitationId: string | null = null;
    if (!existingMembership && group.metadata.requireApproval) {
      const latestInvitation = await findLatestGroupInvitation(
        group.id,
        userEmail,
        tx,
      );
      if (
        latestInvitation?.status !== "pending" ||
        latestInvitation.expiresAt <= new Date()
      ) {
        return {
          ok: false as const,
          error:
            "This group requires approval from a group leader before you can join.",
        };
      }
      approvedInvitationId = latestInvitation.id;
    }

    if (!existingMembership) {
      await tx.insert(memberTable).values({
        id: createId(),
        organizationId: group.id,
        userId,
        role: "org_member",
        createdAt: new Date(),
      });
    }

    if (approvedInvitationId) {
      await tx
        .update(invitationTable)
        .set({ status: "accepted" })
        .where(eq(invitationTable.id, approvedInvitationId));
    }

    if (
      existingReg &&
      existingReg.role === "hacker" &&
      group.metadata.registrationType === "participating" &&
      group.metadata.prefilledQuestions
    ) {
      await applyPrefilledQuestionsToUserRegistration(
        tx,
        userId,
        group.metadata.prefilledQuestions,
        group.name,
      );
    }

    await logAuditEvent(
      {
        type: "group_registration",
        action: "member_joined",
        actorId: userId,
        targetType: "organization",
        targetId: group.id,
        summary: `User joined group registration "${group.name}"`,
        metadata: {
          implicit: verifiedImplicit,
          overwroteExistingRegistration: Boolean(existingReg),
        },
      },
      tx,
    );

    return { ok: true as const, redirectTo: "/register" };
  });

  if (!txResult.ok) {
    return { success: false, error: txResult.error };
  }

  await clearGroupJoinCookies();
  revalidatePath("/register");
  revalidatePath(`/register/group/${group.slug}`);

  return { success: true, data: { redirectTo: txResult.redirectTo } };
}

/**
 * Submits a join approval request for an approval-gated group registration
 * using Better Auth's organization `invitation` table (no email sent).
 */
export async function requestGroupApproval(
  joinCode: string,
  turnstileToken?: string,
): Promise<ActionResult> {
  const session = await getAuthorizedSession({ skipCache: true });
  const { userId } = session.session;

  const turnstileResult = await verifyTurnstileToken({
    token: turnstileToken,
    expectedAction: TURNSTILE_ACTIONS.groupApprovalRequest,
  });
  if (!turnstileResult.success) {
    return { success: false, error: turnstileResult.error };
  }

  const group = await findGroupByJoinCode(joinCode);
  if (!group) {
    return { success: false, error: "Group registration not found." };
  }
  if (!group.metadata.requireApproval) {
    return {
      success: false,
      error: "This group registration does not require approval.",
    };
  }
  if (isGroupCutoffPassed(group.metadata.visitStartTime)) {
    return {
      success: false,
      error:
        "This group registration is closed and no longer accepting requests.",
    };
  }

  const userRecord = await db.query.user.findFirst({
    where: { id: userId },
    columns: { id: true, email: true, emailVerified: true, role: true },
  });
  const userEmail = (userRecord?.email ?? "").trim().toLowerCase();
  if (!userEmail) {
    return { success: false, error: "Account email address is required." };
  }

  const userRole = userRecord?.role ?? session.session.role;
  if (!isEligibleGroupStudentRole(userRole)) {
    return {
      success: false,
      error: `Accounts with role "${userRole}" cannot join a group registration.`,
    };
  }

  if (group.metadata.requiredSignInProvider) {
    const providerOk = await checkUserSatisfiesRequiredProvider(
      userId,
      Boolean(userRecord?.emailVerified),
      group.metadata.requiredSignInProvider,
    );
    if (!providerOk) {
      return {
        success: false,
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
      success: false,
      error: "Your email domain is not allowed for this group registration.",
    };
  }

  if (await isEmailBlockedForGroup(group.id, userEmail)) {
    return {
      success: false,
      error: "You have been blocked from joining this group registration.",
    };
  }

  const existingInvitation = await findLatestGroupInvitation(
    group.id,
    userEmail,
  );
  if (existingInvitation?.status === "approval_requested") {
    return {
      success: false,
      error: "You already have a pending approval request for this group.",
    };
  }
  if (
    existingInvitation?.status === "pending" &&
    existingInvitation.expiresAt > new Date()
  ) {
    return {
      success: false,
      error:
        "Your approval request has already been approved. Refresh the page to join.",
    };
  }

  await db.transaction(async (tx) => {
    await acquireGroupAndUserLocks(tx, {
      organizationIds: [group.id],
      userIds: [userId],
    });

    const invitationId = createId();
    await tx.insert(invitationTable).values({
      id: invitationId,
      organizationId: group.id,
      email: userEmail,
      role: "org_member",
      status: "approval_requested",
      blocked: false,
      expiresAt: new Date(Date.now() + APPROVAL_EXPIRY_MS),
      inviterId: userId,
    });

    await logAuditEvent(
      {
        type: "group_registration",
        action: "approval_requested",
        actorId: userId,
        targetType: "organization",
        targetId: group.id,
        summary: `User ${userEmail} requested approval to join "${group.name}"`,
        metadata: { invitationId, email: userEmail },
      },
      tx,
    );
  });

  revalidateGroupRegistrationPaths({ slug: group.slug });

  return { success: true };
}
