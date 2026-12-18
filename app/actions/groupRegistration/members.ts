"use server";

import { createId } from "@paralleldrive/cuid2";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { assertCanManageGroup } from "@/app/actions/groupRegistration/helpers";
import {
  member as memberTable,
  registrationInfo as registrationInfoTable,
  user as userTable,
} from "@/db/schema";
import { logAuditEvent } from "@/lib/auditLog";
import { getAuthorizedSession } from "@/lib/auth/auth";
import { isOrgManagerRole } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import {
  type ActionResult,
  parseGroupRegistrationMetadata,
} from "@/types/schemas/groupRegistrationOrg";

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
      columns: { id: true, email: true, name: true },
    }),
  ]);

  if (!(targetOrg && parseGroupRegistrationMetadata(targetOrg.metadata))) {
    return { success: false, error: "Group registration not found." };
  }
  if (!targetUser) {
    return {
      success: false,
      error: `No user account found with email "${normalizedEmail}". Ask them to sign in once first.`,
    };
  }

  await db.transaction(async (tx) => {
    const existingMember = await tx.query.member.findFirst({
      where: { organizationId, userId: targetUser.id },
      columns: { id: true, role: true },
    });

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
        metadata: { managerUserId: targetUser.id },
      },
      tx,
    );
  });

  revalidatePath("/admin/group-registrations");
  revalidatePath("/group-registrations");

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
    await tx.delete(memberTable).where(eq(memberTable.id, memberId));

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

  revalidatePath("/admin/group-registrations");
  revalidatePath("/group-registrations");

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
    await tx.delete(memberTable).where(eq(memberTable.id, memberId));

    let resetVisitorRegistration = false;
    if (metadata.registrationType === "visiting") {
      const existingReg = await tx.query.registrationInfo.findFirst({
        where: { userId: membership.userId },
        columns: { id: true, role: true },
      });
      if (existingReg?.role === "visitor") {
        await tx
          .delete(registrationInfoTable)
          .where(eq(registrationInfoTable.id, existingReg.id));
        await tx
          .update(userTable)
          .set({ isRegistered: false, role: "hacker" })
          .where(eq(userTable.id, membership.userId));
        resetVisitorRegistration = true;
      }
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

  revalidatePath("/admin/group-registrations");
  revalidatePath("/group-registrations");
  revalidatePath(`/register/group/${targetOrg.slug}`);
  revalidatePath("/register");

  return { success: true };
}
