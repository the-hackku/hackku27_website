import { and, eq, sql } from "drizzle-orm";
import { forbidden } from "next/navigation";
import {
  member as memberTable,
  organization as organizationTable,
} from "@/db/schema";
import { isOrgManagerRole, roles } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import {
  GROUP_REGISTRATION_METADATA_TYPE,
  type GroupRegistrationMetadata,
  parseGroupRegistrationMetadata,
} from "@/types/schemas/groupRegistrationOrg";

type DbOrTx = Pick<typeof db, "select" | "query">;

export interface ActiveStudentGroup {
  organizationId: string;
  name: string;
  slug: string;
  memberId: string;
  metadata: GroupRegistrationMetadata;
}

export async function getUserActiveStudentGroup(
  userId: string,
  executor: DbOrTx = db,
): Promise<ActiveStudentGroup | null> {
  const rows = await executor
    .select({
      memberId: memberTable.id,
      memberRole: memberTable.role,
      organizationId: organizationTable.id,
      name: organizationTable.name,
      slug: organizationTable.slug,
      metadata: organizationTable.metadata,
    })
    .from(memberTable)
    .innerJoin(
      organizationTable,
      eq(memberTable.organizationId, organizationTable.id),
    )
    .where(
      and(
        eq(memberTable.userId, userId),
        sql`(${organizationTable.metadata}->>'type') = ${GROUP_REGISTRATION_METADATA_TYPE}`,
      ),
    );

  for (const row of rows) {
    if (isOrgManagerRole(row.memberRole)) {
      continue;
    }
    const parsedMeta = parseGroupRegistrationMetadata(row.metadata);
    if (parsedMeta) {
      return {
        organizationId: row.organizationId,
        name: row.name,
        slug: row.slug,
        memberId: row.memberId,
        metadata: parsedMeta,
      };
    }
  }

  return null;
}

export async function countGroupStudentMembers(
  organizationId: string,
  executor: Pick<typeof db, "select"> = db,
): Promise<number> {
  const rows = await executor
    .select({ role: memberTable.role })
    .from(memberTable)
    .where(eq(memberTable.organizationId, organizationId));

  let count = 0;
  for (const row of rows) {
    if (!isOrgManagerRole(row.role)) {
      count++;
    }
  }
  return count;
}

export async function findGroupByJoinCode(joinCode: string) {
  const trimmed = joinCode.trim().toLowerCase();
  if (!trimmed) {
    return null;
  }
  const org = await db.query.organization.findFirst({
    where: { slug: trimmed },
    columns: {
      id: true,
      name: true,
      slug: true,
      metadata: true,
      createdAt: true,
    },
  });
  if (!org) {
    return null;
  }
  const metadata = parseGroupRegistrationMetadata(org.metadata);
  if (!metadata) {
    return null;
  }
  return {
    id: org.id,
    name: org.name,
    slug: org.slug,
    createdAt: org.createdAt,
    metadata,
  };
}

export function hasGlobalGroupManagePermission(
  roleName: string | null | undefined,
): boolean {
  if (!(roleName && roleName in roles)) {
    return false;
  }
  return roles[roleName as keyof typeof roles].authorize({
    group_registrations: ["manage"],
  }).success;
}

export async function assertCanManageGroup(
  userId: string,
  userRole: string | null | undefined,
  organizationId: string,
): Promise<void> {
  if (hasGlobalGroupManagePermission(userRole)) {
    return;
  }
  const membership = await db.query.member.findFirst({
    where: {
      organizationId,
      userId,
    },
    columns: { role: true },
  });
  if (!(membership && isOrgManagerRole(membership.role))) {
    forbidden();
  }
}
