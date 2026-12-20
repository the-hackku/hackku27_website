"use server";

import { createId } from "@paralleldrive/cuid2";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  assertCanManageGroup,
  hasGlobalGroupManagePermission,
} from "@/app/actions/groupRegistration/helpers";
import {
  invitation as invitationTable,
  member as memberTable,
  organization as organizationTable,
  registrationInfo as registrationInfoTable,
  user as userTable,
} from "@/db/schema";
import { logAuditEvent } from "@/lib/auditLog";
import { getAuthorizedSession } from "@/lib/auth/auth";
import { isOrgManagerRole } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import {
  type ActionResult,
  type CreateGroupRegistrationInput,
  createGroupRegistrationInputSchema,
  GROUP_REGISTRATION_METADATA_TYPE,
  type GroupMemberSummary,
  type GroupRegistrationMetadata,
  type GroupRegistrationSummary,
  generateGroupJoinCode,
  groupRegistrationMetadataSchema,
  type PendingApprovalRequest,
  type PrefilledQuestions,
  parseGroupRegistrationMetadata,
  splitPrefilledQuestions,
  type UpdateGroupRegistrationInput,
  updateGroupRegistrationInputSchema,
} from "@/types/schemas/groupRegistrationOrg";
import type { RegistrationRoleInfo } from "@/types/schemas/participantForm";

const MAX_SLUG_ATTEMPTS = 8;

async function generateUniqueGroupSlug(name: string): Promise<string> {
  for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt++) {
    const candidate = generateGroupJoinCode(name);
    const existing = await db.query.organization.findFirst({
      where: { slug: candidate },
      columns: { id: true },
    });
    if (!existing) {
      return candidate;
    }
  }
  return `${generateGroupJoinCode(name)}-${createId().slice(0, 4).toLowerCase()}`;
}

async function propagatePrefilledQuestionsToMembers(
  tx: Pick<typeof db, "select" | "update">,
  organizationId: string,
  prefilled: PrefilledQuestions,
): Promise<number> {
  const entries = Object.entries(prefilled).filter(
    ([, value]) => value !== undefined,
  );
  if (entries.length === 0) {
    return 0;
  }

  const orgMembers = await tx
    .select({
      userId: memberTable.userId,
      role: memberTable.role,
    })
    .from(memberTable)
    .where(eq(memberTable.organizationId, organizationId));

  const studentUserIds = orgMembers
    .filter((m) => !isOrgManagerRole(m.role))
    .map((m) => m.userId);

  if (studentUserIds.length === 0) {
    return 0;
  }

  const registrations = await tx
    .select({
      id: registrationInfoTable.id,
      roleInfo: registrationInfoTable.roleInfo,
    })
    .from(registrationInfoTable)
    .where(
      and(
        inArray(registrationInfoTable.userId, studentUserIds),
        eq(registrationInfoTable.role, "hacker"),
      ),
    );

  const { sharedColumns, roleInfoPatch } = splitPrefilledQuestions(prefilled);

  await Promise.all(
    registrations.map((reg) => {
      const mergedRoleInfo = {
        ...(reg.roleInfo as Record<string, unknown>),
        ...roleInfoPatch,
      } as RegistrationRoleInfo;

      return tx
        .update(registrationInfoTable)
        .set({
          ...sharedColumns,
          roleInfo: mergedRoleInfo,
        })
        .where(eq(registrationInfoTable.id, reg.id));
    }),
  );

  return registrations.length;
}

async function hydrateGroupSummaries(
  orgs: {
    id: string;
    name: string;
    slug: string;
    metadata: unknown;
    createdAt: Date;
  }[],
): Promise<GroupRegistrationSummary[]> {
  if (orgs.length === 0) {
    return [];
  }

  const orgIds = orgs.map((o) => o.id);
  const [memberRows, requestRows] = await Promise.all([
    db
      .select({
        memberId: memberTable.id,
        organizationId: memberTable.organizationId,
        userId: memberTable.userId,
        orgRole: memberTable.role,
        joinedAt: memberTable.createdAt,
        userName: userTable.name,
        userEmail: userTable.email,
        globalRole: userTable.role,
        isRegistered: userTable.isRegistered,
      })
      .from(memberTable)
      .innerJoin(userTable, eq(memberTable.userId, userTable.id))
      .where(inArray(memberTable.organizationId, orgIds))
      .orderBy(desc(memberTable.createdAt)),
    db
      .select({
        invitationId: invitationTable.id,
        organizationId: invitationTable.organizationId,
        email: invitationTable.email,
        requestedAt: invitationTable.createdAt,
        userId: userTable.id,
        userName: userTable.name,
      })
      .from(invitationTable)
      .leftJoin(userTable, eq(invitationTable.email, userTable.email))
      .where(
        and(
          inArray(invitationTable.organizationId, orgIds),
          eq(invitationTable.status, "approval_requested"),
        ),
      )
      .orderBy(desc(invitationTable.createdAt)),
  ]);

  const membersByOrg = new Map<
    string,
    { members: GroupMemberSummary[]; managers: GroupMemberSummary[] }
  >();
  for (const row of memberRows) {
    const bucket = membersByOrg.get(row.organizationId) ?? {
      members: [],
      managers: [],
    };
    const item: GroupMemberSummary = {
      memberId: row.memberId,
      userId: row.userId,
      name: row.userName,
      email: row.userEmail,
      orgRole: row.orgRole,
      globalRole: row.globalRole,
      isRegistered: row.isRegistered,
      joinedAt: row.joinedAt.toISOString(),
    };
    if (isOrgManagerRole(row.orgRole)) {
      bucket.managers.push(item);
    } else {
      bucket.members.push(item);
    }
    membersByOrg.set(row.organizationId, bucket);
  }

  const requestsByOrg = new Map<string, PendingApprovalRequest[]>();
  for (const row of requestRows) {
    const list = requestsByOrg.get(row.organizationId) ?? [];
    list.push({
      invitationId: row.invitationId,
      userId: row.userId ?? null,
      name: row.userName ?? "",
      email: row.email,
      requestedAt: row.requestedAt.toISOString(),
    });
    requestsByOrg.set(row.organizationId, list);
  }

  const summaries: GroupRegistrationSummary[] = [];
  for (const org of orgs) {
    const metadata = parseGroupRegistrationMetadata(org.metadata);
    if (!metadata) {
      continue;
    }
    const bucket = membersByOrg.get(org.id) ?? { members: [], managers: [] };
    summaries.push({
      id: org.id,
      name: org.name,
      slug: org.slug,
      metadata,
      createdAt: org.createdAt.toISOString(),
      members: bucket.members,
      managers: bucket.managers,
      pendingRequests: requestsByOrg.get(org.id) ?? [],
    });
  }
  return summaries;
}

export interface GroupProjectorStats {
  joinedCount: number;
  headCount?: number;
  completedCount: number;
  pendingApprovalCount: number;
  requireApproval: boolean;
}

export async function getGroupProjectorStats(
  organizationId: string,
): Promise<ActionResult<GroupProjectorStats>> {
  const session = await getAuthorizedSession({ skipCache: true });
  await assertCanManageGroup(
    session.session.userId,
    session.session.role,
    organizationId,
  );

  const [org, memberRows, requestRows] = await Promise.all([
    db.query.organization.findFirst({
      where: { id: organizationId },
      columns: { id: true, metadata: true },
    }),
    db
      .select({
        orgRole: memberTable.role,
        isRegistered: userTable.isRegistered,
      })
      .from(memberTable)
      .innerJoin(userTable, eq(memberTable.userId, userTable.id))
      .where(eq(memberTable.organizationId, organizationId)),
    db
      .select({ id: invitationTable.id })
      .from(invitationTable)
      .where(
        and(
          eq(invitationTable.organizationId, organizationId),
          eq(invitationTable.status, "approval_requested"),
        ),
      ),
  ]);

  const metadata = parseGroupRegistrationMetadata(org?.metadata);
  if (!(org && metadata)) {
    return { success: false, error: "Group registration not found." };
  }

  let joinedCount = 0;
  let completedCount = 0;
  for (const row of memberRows) {
    if (isOrgManagerRole(row.orgRole)) {
      continue;
    }
    joinedCount++;
    if (row.isRegistered) {
      completedCount++;
    }
  }

  return {
    success: true,
    data: {
      joinedCount,
      ...(metadata.headCount !== undefined
        ? { headCount: metadata.headCount }
        : {}),
      completedCount,
      pendingApprovalCount: requestRows.length,
      requireApproval: Boolean(metadata.requireApproval),
    },
  };
}

export async function listAllGroupRegistrations(): Promise<
  GroupRegistrationSummary[]
> {
  await getAuthorizedSession(
    { skipCache: true },
    { group_registrations: ["view"] },
  );

  const orgs = await db
    .select({
      id: organizationTable.id,
      name: organizationTable.name,
      slug: organizationTable.slug,
      metadata: organizationTable.metadata,
      createdAt: organizationTable.createdAt,
    })
    .from(organizationTable)
    .where(
      sql`(${organizationTable.metadata}->>'type') = ${GROUP_REGISTRATION_METADATA_TYPE}`,
    )
    .orderBy(desc(organizationTable.createdAt));

  return hydrateGroupSummaries(orgs);
}

export async function listManagedGroupRegistrations(): Promise<
  GroupRegistrationSummary[]
> {
  const session = await getAuthorizedSession({ skipCache: true });

  if (hasGlobalGroupManagePermission(session.session.role)) {
    const orgs = await db
      .select({
        id: organizationTable.id,
        name: organizationTable.name,
        slug: organizationTable.slug,
        metadata: organizationTable.metadata,
        createdAt: organizationTable.createdAt,
      })
      .from(organizationTable)
      .where(
        sql`(${organizationTable.metadata}->>'type') = ${GROUP_REGISTRATION_METADATA_TYPE}`,
      )
      .orderBy(desc(organizationTable.createdAt));
    return hydrateGroupSummaries(orgs);
  }

  const memberships = await db
    .select({
      organizationId: memberTable.organizationId,
      role: memberTable.role,
    })
    .from(memberTable)
    .where(eq(memberTable.userId, session.session.userId));

  const managedOrgIds = memberships
    .filter((m) => isOrgManagerRole(m.role))
    .map((m) => m.organizationId);

  if (managedOrgIds.length === 0) {
    return [];
  }

  const orgs = await db
    .select({
      id: organizationTable.id,
      name: organizationTable.name,
      slug: organizationTable.slug,
      metadata: organizationTable.metadata,
      createdAt: organizationTable.createdAt,
    })
    .from(organizationTable)
    .where(
      and(
        inArray(organizationTable.id, managedOrgIds),
        sql`(${organizationTable.metadata}->>'type') = ${GROUP_REGISTRATION_METADATA_TYPE}`,
      ),
    )
    .orderBy(desc(organizationTable.createdAt));

  return hydrateGroupSummaries(orgs);
}

export async function createGroupRegistration(
  input: CreateGroupRegistrationInput,
): Promise<ActionResult<{ id: string; slug: string }>> {
  const session = await getAuthorizedSession(
    { skipCache: true },
    { group_registrations: ["create"] },
  );

  const parsed = createGroupRegistrationInputSchema.safeParse(input);
  if (!parsed.success) {
    const flattened = z.flattenError(parsed.error);
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid group registration.",
      fieldErrors: flattened.fieldErrors,
    };
  }

  const {
    name,
    registrationType,
    requiredSignInProvider,
    allowedEmailDomain,
    prefilledQuestions,
    visitStartTime,
    headCount,
    requireApproval,
  } = parsed.data;

  const metadata: GroupRegistrationMetadata = {
    type: GROUP_REGISTRATION_METADATA_TYPE,
    registrationType,
    ...(requiredSignInProvider ? { requiredSignInProvider } : {}),
    ...(allowedEmailDomain ? { allowedEmailDomain } : {}),
    ...(registrationType === "participating" &&
    prefilledQuestions &&
    Object.keys(prefilledQuestions).length > 0
      ? { prefilledQuestions }
      : {}),
    ...(visitStartTime ? { visitStartTime } : {}),
    ...(headCount !== undefined ? { headCount } : {}),
    ...(requireApproval ? { requireApproval: true } : {}),
  };

  const validatedMeta = groupRegistrationMetadataSchema.parse(metadata);
  const slug = await generateUniqueGroupSlug(name);
  const orgId = createId();

  await db.transaction(async (tx) => {
    await tx.insert(organizationTable).values({
      id: orgId,
      name,
      slug,
      metadata: validatedMeta,
      creatorId: session.session.userId,
      createdAt: new Date(),
    });

    await logAuditEvent(
      {
        type: "group_registration",
        action: "created",
        actorId: session.session.userId,
        targetType: "organization",
        targetId: orgId,
        summary: `Created group registration "${name}" (${registrationType})`,
        metadata: { slug, registrationType, headCount: headCount ?? null },
      },
      tx,
    );
  });

  revalidatePath("/admin/group-registrations");
  revalidatePath("/group-registrations");

  return { success: true, data: { id: orgId, slug } };
}

export async function updateGroupRegistration(
  organizationId: string,
  input: UpdateGroupRegistrationInput,
): Promise<ActionResult<{ propagatedCount: number }>> {
  const session = await getAuthorizedSession({ skipCache: true });
  await assertCanManageGroup(
    session.session.userId,
    session.session.role,
    organizationId,
  );

  const parsed = updateGroupRegistrationInputSchema.safeParse(input);
  if (!parsed.success) {
    const flattened = z.flattenError(parsed.error);
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid group settings.",
      fieldErrors: flattened.fieldErrors,
    };
  }

  const existingOrg = await db.query.organization.findFirst({
    where: { id: organizationId },
    columns: { id: true, name: true, slug: true, metadata: true },
  });
  if (!existingOrg) {
    return { success: false, error: "Group registration not found." };
  }
  const existingMeta = parseGroupRegistrationMetadata(existingOrg.metadata);
  if (!existingMeta) {
    return {
      success: false,
      error: "Target organization is not a group registration.",
    };
  }

  const {
    name,
    registrationType,
    requiredSignInProvider,
    allowedEmailDomain,
    prefilledQuestions,
    visitStartTime,
    headCount,
    requireApproval,
  } = parsed.data;

  if (registrationType !== existingMeta.registrationType) {
    const orgMembers = await db
      .select({ role: memberTable.role })
      .from(memberTable)
      .where(eq(memberTable.organizationId, organizationId));
    const hasStudentMembers = orgMembers.some((m) => !isOrgManagerRole(m.role));
    if (hasStudentMembers) {
      return {
        success: false,
        error:
          "Cannot change registration type while student members belong to this group.",
      };
    }
  }

  const cleanedPrefilled =
    registrationType === "participating" && prefilledQuestions
      ? (Object.fromEntries(
          Object.entries(prefilledQuestions).filter(
            ([, value]) =>
              value !== undefined &&
              value !== "" &&
              !(Array.isArray(value) && value.length === 0),
          ),
        ) as PrefilledQuestions)
      : undefined;

  const nextMetadata: GroupRegistrationMetadata = {
    type: GROUP_REGISTRATION_METADATA_TYPE,
    registrationType,
    ...(requiredSignInProvider ? { requiredSignInProvider } : {}),
    ...(allowedEmailDomain ? { allowedEmailDomain } : {}),
    ...(cleanedPrefilled && Object.keys(cleanedPrefilled).length > 0
      ? { prefilledQuestions: cleanedPrefilled }
      : {}),
    ...(visitStartTime ? { visitStartTime } : {}),
    ...(headCount !== null && headCount !== undefined ? { headCount } : {}),
    ...(requireApproval ? { requireApproval: true } : {}),
  };

  const validatedMeta = groupRegistrationMetadataSchema.parse(nextMetadata);

  const propagatedCount = await db.transaction(async (tx) => {
    await tx
      .update(organizationTable)
      .set({
        name: name ?? existingOrg.name,
        metadata: validatedMeta,
      })
      .where(eq(organizationTable.id, organizationId));

    let updatedMembers = 0;
    if (
      validatedMeta.registrationType === "participating" &&
      validatedMeta.prefilledQuestions &&
      Object.keys(validatedMeta.prefilledQuestions).length > 0
    ) {
      updatedMembers = await propagatePrefilledQuestionsToMembers(
        tx,
        organizationId,
        validatedMeta.prefilledQuestions,
      );
    }

    await logAuditEvent(
      {
        type: "group_registration",
        action: "updated",
        actorId: session.session.userId,
        targetType: "organization",
        targetId: organizationId,
        summary: `Updated group registration "${name ?? existingOrg.name}"`,
        metadata: {
          propagatedCount: updatedMembers,
          headCount: validatedMeta.headCount ?? null,
        },
      },
      tx,
    );

    return updatedMembers;
  });

  revalidatePath("/admin/group-registrations");
  revalidatePath("/group-registrations");
  revalidatePath(`/register/group/${existingOrg.slug}`);
  revalidatePath("/register");

  return { success: true, data: { propagatedCount } };
}

export async function regenerateGroupJoinCode(
  organizationId: string,
): Promise<ActionResult<{ slug: string }>> {
  const session = await getAuthorizedSession({ skipCache: true });
  await assertCanManageGroup(
    session.session.userId,
    session.session.role,
    organizationId,
  );

  const existingOrg = await db.query.organization.findFirst({
    where: { id: organizationId },
    columns: { id: true, name: true, slug: true, metadata: true },
  });
  if (!(existingOrg && parseGroupRegistrationMetadata(existingOrg.metadata))) {
    return { success: false, error: "Group registration not found." };
  }

  const newSlug = await generateUniqueGroupSlug(existingOrg.name);

  await db.transaction(async (tx) => {
    await tx
      .update(organizationTable)
      .set({ slug: newSlug })
      .where(eq(organizationTable.id, organizationId));

    await logAuditEvent(
      {
        type: "group_registration",
        action: "join_code_regenerated",
        actorId: session.session.userId,
        targetType: "organization",
        targetId: organizationId,
        summary: `Regenerated join code for "${existingOrg.name}"`,
        metadata: { oldSlug: existingOrg.slug, newSlug },
      },
      tx,
    );
  });

  revalidatePath("/admin/group-registrations");
  revalidatePath("/group-registrations");
  revalidatePath(`/register/group/${existingOrg.slug}`);

  return { success: true, data: { slug: newSlug } };
}

export async function deleteGroupRegistration(
  organizationId: string,
): Promise<ActionResult> {
  const session = await getAuthorizedSession(
    { skipCache: true },
    { group_registrations: ["manage"] },
  );

  const existingOrg = await db.query.organization.findFirst({
    where: { id: organizationId },
    columns: { id: true, name: true, slug: true, metadata: true },
  });
  const metadata = parseGroupRegistrationMetadata(existingOrg?.metadata);
  if (!(existingOrg && metadata)) {
    return { success: false, error: "Group registration not found." };
  }

  await db.transaction(async (tx) => {
    if (metadata.registrationType === "visiting") {
      const orgMembers = await tx
        .select({ userId: memberTable.userId, role: memberTable.role })
        .from(memberTable)
        .where(eq(memberTable.organizationId, organizationId));

      const studentUserIds = orgMembers
        .filter((m) => !isOrgManagerRole(m.role))
        .map((m) => m.userId);

      if (studentUserIds.length > 0) {
        await tx
          .delete(registrationInfoTable)
          .where(
            and(
              inArray(registrationInfoTable.userId, studentUserIds),
              eq(registrationInfoTable.role, "visitor"),
            ),
          );
        await tx
          .update(userTable)
          .set({ isRegistered: false, role: "hacker" })
          .where(
            and(
              inArray(userTable.id, studentUserIds),
              eq(userTable.role, "visitor"),
            ),
          );
      }
    }

    await tx
      .delete(organizationTable)
      .where(eq(organizationTable.id, organizationId));

    await logAuditEvent(
      {
        type: "group_registration",
        action: "deleted",
        actorId: session.session.userId,
        targetType: "organization",
        targetId: organizationId,
        summary: `Deleted group registration "${existingOrg.name}"`,
        metadata: {
          slug: existingOrg.slug,
          registrationType: metadata.registrationType,
        },
      },
      tx,
    );
  });

  revalidatePath("/admin/group-registrations");
  revalidatePath("/group-registrations");
  revalidatePath(`/register/group/${existingOrg.slug}`);
  revalidatePath("/register");

  return { success: true };
}
