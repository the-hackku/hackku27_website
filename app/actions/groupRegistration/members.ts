"use server";

import { createId } from "@paralleldrive/cuid2";
import { and, eq, inArray } from "drizzle-orm";
import {
  assertCanManageGroup,
  revalidateGroupRegistrationPaths,
} from "@/app/actions/groupRegistration/actionHelpers";
import {
  invitation as invitationTable,
  member as memberTable,
} from "@/db/schema";
import { logAuditEvent } from "@/lib/auditLog";
import { getAuthorizedSession } from "@/lib/auth/auth";
import { isOrgManagerRole } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { getUserActiveStudentGroup } from "@/lib/registration/groupQueries";
import { acquireGroupAndUserLocks } from "@/lib/registration/locks";
import { resetVisitorRegistrationForUsers } from "@/lib/registration/visitorCleanup";
import {
  type ActionResult,
  parseGroupRegistrationMetadata,
} from "@/types/schemas/groupRegistrationOrg";

const APPROVED_INVITATION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export async function assignGroupManager(
  organizationId: string,
  email: string,
): Promise<ActionResult> {
  const session = await getAuthorizedSession(
    { skipCache: true },
    { group_registrations: ["manage"] },
  );

  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail) {
    return { success: false, error: "Please enter a valid email address." };
  }

  const [targetOrg, targetUser] = await Promise.all([
    db.query.organization.findFirst({
      where: { id: organizationId },
      columns: { id: true, name: true, metadata: true },
    }),
    db.query.user.findFirst({
      where: { email: normalizedEmail },
      columns: { id: true, email: true, name: true, role: true },
    }),
  ]);

  const targetMeta = parseGroupRegistrationMetadata(targetOrg?.metadata);
  if (!(targetOrg && targetMeta)) {
    return { success: false, error: "Group registration not found." };
  }
  if (!targetUser) {
    return {
      success: false,
      error: `No user account found with email "${normalizedEmail}". Ask them to sign in once first.`,
    };
  }

  await db.transaction(async (tx) => {
    await acquireGroupAndUserLocks(tx, {
      organizationIds: [organizationId],
      userIds: [targetUser.id],
    });

    const existingMember = await tx.query.member.findFirst({
      where: { organizationId, userId: targetUser.id },
      columns: { id: true, role: true },
    });

    let resetVisitorRegistration = false;
    if (
      targetMeta.registrationType === "visiting" &&
      existingMember &&
      !isOrgManagerRole(existingMember.role)
    ) {
      resetVisitorRegistration = await resetVisitorRegistrationForUsers(tx, [
        targetUser.id,
      ]);
    }

    if (existingMember) {
      await tx
        .update(memberTable)
        .set({ role: "org_manager" })
        .where(eq(memberTable.id, existingMember.id));
    } else {
      await tx.insert(memberTable).values({
        id: createId(),
        organizationId,
        userId: targetUser.id,
        role: "org_manager",
        createdAt: new Date(),
      });
    }

    await logAuditEvent(
      {
        type: "group_registration",
        action: "manager_assigned",
        actorId: session.session.userId,
        targetType: "organization",
        targetId: organizationId,
        summary: `Assigned ${targetUser.email} as manager of "${targetOrg.name}"`,
        metadata: {
          managerUserId: targetUser.id,
          resetVisitorRegistration,
        },
      },
      tx,
    );
  });

  revalidateGroupRegistrationPaths();

  return { success: true };
}

export async function removeGroupManager(
  organizationId: string,
  memberId: string,
): Promise<ActionResult> {
  const session = await getAuthorizedSession(
    { skipCache: true },
    { group_registrations: ["manage"] },
  );

  const membership = await db.query.member.findFirst({
    where: { id: memberId, organizationId },
    columns: { id: true, userId: true, role: true },
  });
  if (!(membership && isOrgManagerRole(membership.role))) {
    return { success: false, error: "Manager membership not found." };
  }

  await db.transaction(async (tx) => {
    await acquireGroupAndUserLocks(tx, {
      organizationIds: [organizationId],
      userIds: [membership.userId],
    });

    await tx.delete(memberTable).where(eq(memberTable.id, memberId));

    // Safety guard: ensure removing a manager never leaves an orphaned visitor record.
    const activeStudentGroup = await getUserActiveStudentGroup(
      membership.userId,
      tx,
    );
    if (activeStudentGroup?.metadata.registrationType !== "visiting") {
      await resetVisitorRegistrationForUsers(tx, [membership.userId]);
    }

    await logAuditEvent(
      {
        type: "group_registration",
        action: "manager_removed",
        actorId: session.session.userId,
        targetType: "organization",
        targetId: organizationId,
        summary: "Removed manager from group registration",
        metadata: { removedUserId: membership.userId },
      },
      tx,
    );
  });

  revalidateGroupRegistrationPaths();

  return { success: true };
}

export async function removeGroupMember(
  organizationId: string,
  memberId: string,
): Promise<ActionResult> {
  const session = await getAuthorizedSession({ skipCache: true });
  await assertCanManageGroup(
    session.session.userId,
    session.session.role,
    organizationId,
  );

  const [targetOrg, membership] = await Promise.all([
    db.query.organization.findFirst({
      where: { id: organizationId },
      columns: { id: true, name: true, slug: true, metadata: true },
    }),
    db.query.member.findFirst({
      where: { id: memberId, organizationId },
      columns: { id: true, userId: true, role: true },
    }),
  ]);

  const metadata = parseGroupRegistrationMetadata(targetOrg?.metadata);
  if (!(targetOrg && metadata)) {
    return { success: false, error: "Group registration not found." };
  }
  if (!membership || isOrgManagerRole(membership.role)) {
    return { success: false, error: "Student member not found in this group." };
  }

  await db.transaction(async (tx) => {
    await acquireGroupAndUserLocks(tx, {
      organizationIds: [organizationId],
      userIds: [membership.userId],
    });

    await tx.delete(memberTable).where(eq(memberTable.id, memberId));

    let resetVisitorRegistration = false;
    if (metadata.registrationType === "visiting") {
      resetVisitorRegistration = await resetVisitorRegistrationForUsers(tx, [
        membership.userId,
      ]);
    }

    await logAuditEvent(
      {
        type: "group_registration",
        action: "member_removed",
        actorId: session.session.userId,
        targetType: "organization",
        targetId: organizationId,
        summary: `Removed member from group registration "${targetOrg.name}"`,
        metadata: {
          removedUserId: membership.userId,
          resetVisitorRegistration,
        },
      },
      tx,
    );
  });

  revalidateGroupRegistrationPaths({
    slug: targetOrg.slug,
    includeRegister: true,
  });

  return { success: true };
}

export async function approveGroupJoinRequest(
  organizationId: string,
  invitationId: string,
): Promise<ActionResult> {
  const session = await getAuthorizedSession({ skipCache: true });
  await assertCanManageGroup(
    session.session.userId,
    session.session.role,
    organizationId,
  );

  const [targetOrg, inv] = await Promise.all([
    db.query.organization.findFirst({
      where: { id: organizationId },
      columns: { id: true, name: true, slug: true, metadata: true },
    }),
    db.query.invitation.findFirst({
      where: { id: invitationId, organizationId },
      columns: { id: true, email: true, status: true },
    }),
  ]);

  if (!(targetOrg && parseGroupRegistrationMetadata(targetOrg.metadata))) {
    return { success: false, error: "Group registration not found." };
  }
  if (inv?.status !== "approval_requested") {
    return { success: false, error: "Pending approval request not found." };
  }

  await db.transaction(async (tx) => {
    await acquireGroupAndUserLocks(tx, { organizationIds: [organizationId] });

    await tx
      .update(invitationTable)
      .set({
        status: "pending",
        blocked: false,
        inviterId: session.session.userId,
        expiresAt: new Date(Date.now() + APPROVED_INVITATION_TTL_MS),
      })
      .where(eq(invitationTable.id, invitationId));

    await logAuditEvent(
      {
        type: "group_registration",
        action: "approval_granted",
        actorId: session.session.userId,
        targetType: "organization",
        targetId: organizationId,
        summary: `Approved ${inv.email} to join "${targetOrg.name}"`,
        metadata: { invitationId, email: inv.email },
      },
      tx,
    );
  });

  revalidateGroupRegistrationPaths({ slug: targetOrg.slug });

  return { success: true };
}

export async function rejectGroupJoinRequest(
  organizationId: string,
  invitationId: string,
  options?: { block?: boolean },
): Promise<ActionResult> {
  const session = await getAuthorizedSession({ skipCache: true });
  await assertCanManageGroup(
    session.session.userId,
    session.session.role,
    organizationId,
  );

  const [targetOrg, inv] = await Promise.all([
    db.query.organization.findFirst({
      where: { id: organizationId },
      columns: { id: true, name: true, slug: true, metadata: true },
    }),
    db.query.invitation.findFirst({
      where: { id: invitationId, organizationId },
      columns: { id: true, email: true, status: true },
    }),
  ]);

  if (!(targetOrg && parseGroupRegistrationMetadata(targetOrg.metadata))) {
    return { success: false, error: "Group registration not found." };
  }
  if (inv?.status !== "approval_requested") {
    return { success: false, error: "Pending approval request not found." };
  }

  const shouldBlock = Boolean(options?.block);

  await db.transaction(async (tx) => {
    await acquireGroupAndUserLocks(tx, { organizationIds: [organizationId] });

    await tx
      .update(invitationTable)
      .set({ status: "rejected", blocked: shouldBlock })
      .where(eq(invitationTable.id, invitationId));

    await logAuditEvent(
      {
        type: "group_registration",
        action: shouldBlock
          ? "approval_rejected_and_blocked"
          : "approval_rejected",
        actorId: session.session.userId,
        targetType: "organization",
        targetId: organizationId,
        summary: shouldBlock
          ? `Rejected and blocked join request from ${inv.email} for "${targetOrg.name}"`
          : `Rejected join request from ${inv.email} for "${targetOrg.name}"`,
        metadata: { invitationId, email: inv.email, blocked: shouldBlock },
      },
      tx,
    );
  });

  revalidateGroupRegistrationPaths({ slug: targetOrg.slug });

  return { success: true };
}

export async function unblockGroupUser(
  organizationId: string,
  invitationId: string,
): Promise<ActionResult> {
  const session = await getAuthorizedSession({ skipCache: true });
  await assertCanManageGroup(
    session.session.userId,
    session.session.role,
    organizationId,
  );

  const [targetOrg, inv] = await Promise.all([
    db.query.organization.findFirst({
      where: { id: organizationId },
      columns: { id: true, name: true, slug: true, metadata: true },
    }),
    db.query.invitation.findFirst({
      where: { id: invitationId, organizationId },
      columns: { id: true, email: true, blocked: true },
    }),
  ]);

  if (!(targetOrg && parseGroupRegistrationMetadata(targetOrg.metadata))) {
    return { success: false, error: "Group registration not found." };
  }
  if (!inv?.blocked) {
    return { success: false, error: "Blocked user record not found." };
  }

  await db.transaction(async (tx) => {
    await acquireGroupAndUserLocks(tx, { organizationIds: [organizationId] });

    await tx
      .update(invitationTable)
      .set({ blocked: false })
      .where(
        and(
          eq(invitationTable.organizationId, organizationId),
          eq(invitationTable.email, inv.email),
          eq(invitationTable.blocked, true),
        ),
      );

    await logAuditEvent(
      {
        type: "group_registration",
        action: "user_unblocked",
        actorId: session.session.userId,
        targetType: "organization",
        targetId: organizationId,
        summary: `Unblocked ${inv.email} for "${targetOrg.name}"`,
        metadata: { invitationId, email: inv.email },
      },
      tx,
    );
  });

  revalidateGroupRegistrationPaths({ slug: targetOrg.slug });

  return { success: true };
}

export async function bulkApproveGroupJoinRequests(
  organizationId: string,
  invitationIds: string[],
): Promise<ActionResult<{ count: number }>> {
  const session = await getAuthorizedSession({ skipCache: true });
  await assertCanManageGroup(
    session.session.userId,
    session.session.role,
    organizationId,
  );

  const uniqueIds = Array.from(new Set(invitationIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    return { success: false, error: "No approval requests selected." };
  }

  const targetOrg = await db.query.organization.findFirst({
    where: { id: organizationId },
    columns: { id: true, name: true, slug: true, metadata: true },
  });
  if (!(targetOrg && parseGroupRegistrationMetadata(targetOrg.metadata))) {
    return { success: false, error: "Group registration not found." };
  }

  const matchingInvitations = await db
    .select({
      id: invitationTable.id,
      email: invitationTable.email,
      status: invitationTable.status,
    })
    .from(invitationTable)
    .where(
      and(
        eq(invitationTable.organizationId, organizationId),
        inArray(invitationTable.id, uniqueIds),
        eq(invitationTable.status, "approval_requested"),
      ),
    );

  if (matchingInvitations.length === 0) {
    return {
      success: false,
      error: "No matching pending approval requests found.",
    };
  }

  const idsToApprove = matchingInvitations.map((inv) => inv.id);

  await db.transaction(async (tx) => {
    await acquireGroupAndUserLocks(tx, { organizationIds: [organizationId] });

    await tx
      .update(invitationTable)
      .set({
        status: "pending",
        blocked: false,
        inviterId: session.session.userId,
        expiresAt: new Date(Date.now() + APPROVED_INVITATION_TTL_MS),
      })
      .where(inArray(invitationTable.id, idsToApprove));

    await logAuditEvent(
      {
        type: "group_registration",
        action: "approval_granted_bulk",
        actorId: session.session.userId,
        targetType: "organization",
        targetId: organizationId,
        summary: `Approved ${idsToApprove.length} join request${idsToApprove.length === 1 ? "" : "s"} for "${targetOrg.name}"`,
        metadata: {
          invitationIds: idsToApprove,
          emails: matchingInvitations.map((inv) => inv.email),
        },
      },
      tx,
    );
  });

  revalidateGroupRegistrationPaths({ slug: targetOrg.slug });

  return { success: true, data: { count: idsToApprove.length } };
}

export async function bulkRejectGroupJoinRequests(
  organizationId: string,
  invitationIds: string[],
  options?: { block?: boolean },
): Promise<ActionResult<{ count: number }>> {
  const session = await getAuthorizedSession({ skipCache: true });
  await assertCanManageGroup(
    session.session.userId,
    session.session.role,
    organizationId,
  );

  const uniqueIds = Array.from(new Set(invitationIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    return { success: false, error: "No approval requests selected." };
  }

  const targetOrg = await db.query.organization.findFirst({
    where: { id: organizationId },
    columns: { id: true, name: true, slug: true, metadata: true },
  });
  if (!(targetOrg && parseGroupRegistrationMetadata(targetOrg.metadata))) {
    return { success: false, error: "Group registration not found." };
  }

  const matchingInvitations = await db
    .select({
      id: invitationTable.id,
      email: invitationTable.email,
    })
    .from(invitationTable)
    .where(
      and(
        eq(invitationTable.organizationId, organizationId),
        inArray(invitationTable.id, uniqueIds),
        eq(invitationTable.status, "approval_requested"),
      ),
    );

  if (matchingInvitations.length === 0) {
    return {
      success: false,
      error: "No matching pending approval requests found.",
    };
  }

  const idsToReject = matchingInvitations.map((inv) => inv.id);
  const shouldBlock = Boolean(options?.block);

  await db.transaction(async (tx) => {
    await acquireGroupAndUserLocks(tx, { organizationIds: [organizationId] });

    await tx
      .update(invitationTable)
      .set({ status: "rejected", blocked: shouldBlock })
      .where(inArray(invitationTable.id, idsToReject));

    await logAuditEvent(
      {
        type: "group_registration",
        action: shouldBlock
          ? "approval_rejected_and_blocked_bulk"
          : "approval_rejected_bulk",
        actorId: session.session.userId,
        targetType: "organization",
        targetId: organizationId,
        summary: shouldBlock
          ? `Rejected and blocked ${idsToReject.length} join request${idsToReject.length === 1 ? "" : "s"} for "${targetOrg.name}"`
          : `Rejected ${idsToReject.length} join request${idsToReject.length === 1 ? "" : "s"} for "${targetOrg.name}"`,
        metadata: {
          invitationIds: idsToReject,
          emails: matchingInvitations.map((inv) => inv.email),
          blocked: shouldBlock,
        },
      },
      tx,
    );
  });

  revalidateGroupRegistrationPaths({ slug: targetOrg.slug });

  return { success: true, data: { count: idsToReject.length } };
}

export async function bulkRemoveGroupMembers(
  organizationId: string,
  memberIds: string[],
): Promise<ActionResult<{ count: number }>> {
  const session = await getAuthorizedSession({ skipCache: true });
  await assertCanManageGroup(
    session.session.userId,
    session.session.role,
    organizationId,
  );

  const uniqueIds = Array.from(new Set(memberIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    return { success: false, error: "No members selected." };
  }

  const targetOrg = await db.query.organization.findFirst({
    where: { id: organizationId },
    columns: { id: true, name: true, slug: true, metadata: true },
  });
  const metadata = parseGroupRegistrationMetadata(targetOrg?.metadata);
  if (!(targetOrg && metadata)) {
    return { success: false, error: "Group registration not found." };
  }

  const matchingMembers = await db
    .select({
      id: memberTable.id,
      userId: memberTable.userId,
      role: memberTable.role,
    })
    .from(memberTable)
    .where(
      and(
        eq(memberTable.organizationId, organizationId),
        inArray(memberTable.id, uniqueIds),
      ),
    );

  const studentMembers = matchingMembers.filter(
    (m) => !isOrgManagerRole(m.role),
  );
  if (studentMembers.length === 0) {
    return {
      success: false,
      error: "No matching student members found in this group.",
    };
  }

  const memberIdsToDelete = studentMembers.map((m) => m.id);
  const studentUserIds = studentMembers.map((m) => m.userId);

  await db.transaction(async (tx) => {
    await acquireGroupAndUserLocks(tx, {
      organizationIds: [organizationId],
      userIds: studentUserIds,
    });

    await tx
      .delete(memberTable)
      .where(inArray(memberTable.id, memberIdsToDelete));

    if (metadata.registrationType === "visiting") {
      await resetVisitorRegistrationForUsers(tx, studentUserIds);
    }

    await logAuditEvent(
      {
        type: "group_registration",
        action: "member_removed_bulk",
        actorId: session.session.userId,
        targetType: "organization",
        targetId: organizationId,
        summary: `Removed ${studentMembers.length} member${studentMembers.length === 1 ? "" : "s"} from group registration "${targetOrg.name}"`,
        metadata: {
          removedUserIds: studentUserIds,
          resetVisitorRegistration: metadata.registrationType === "visiting",
        },
      },
      tx,
    );
  });

  revalidateGroupRegistrationPaths({
    slug: targetOrg.slug,
    includeRegister: true,
  });

  return { success: true, data: { count: studentMembers.length } };
}
