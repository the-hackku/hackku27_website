import { and, desc, eq, sql } from "drizzle-orm";
import {
  account as accountTable,
  invitation as invitationTable,
  member as memberTable,
  organization as organizationTable,
} from "@/db/schema";
import { isOrgManagerRole } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import {
  GROUP_REGISTRATION_METADATA_TYPE,
  type GroupRegistrationMetadata,
  parseGroupRegistrationMetadata,
  type SupportedSignInProvider,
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
        sql`(NULLIF(${organizationTable.metadata}::text, '')::jsonb->>'type') = ${GROUP_REGISTRATION_METADATA_TYPE}`,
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

export async function hasGroupStudentMembers(
  organizationId: string,
  executor: Pick<typeof db, "select"> = db,
): Promise<boolean> {
  return (await countGroupStudentMembers(organizationId, executor)) > 0;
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

export async function checkUserSatisfiesRequiredProvider(
  userId: string,
  emailVerified: boolean,
  requiredProvider: SupportedSignInProvider,
  executor: Pick<typeof db, "select"> = db,
): Promise<boolean> {
  const accounts = await executor
    .select({ providerId: accountTable.providerId })
    .from(accountTable)
    .where(eq(accountTable.userId, userId));

  if (requiredProvider === "email") {
    const hasEmailAccount = accounts.some(
      (acc) =>
        acc.providerId === "email" ||
        acc.providerId === "email-otp" ||
        acc.providerId === "credential",
    );
    return hasEmailAccount || emailVerified;
  }

  return accounts.some((acc) => acc.providerId === requiredProvider);
}

export async function findLatestGroupInvitation(
  organizationId: string,
  email: string,
  executor: Pick<typeof db, "select"> = db,
) {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail) {
    return null;
  }
  const rows = await executor
    .select({
      id: invitationTable.id,
      status: invitationTable.status,
      blocked: invitationTable.blocked,
      expiresAt: invitationTable.expiresAt,
    })
    .from(invitationTable)
    .where(
      and(
        eq(invitationTable.organizationId, organizationId),
        eq(invitationTable.email, normalizedEmail),
      ),
    )
    .orderBy(desc(invitationTable.createdAt))
    .limit(1);
  return rows[0] ?? null;
}

export async function isEmailBlockedForGroup(
  organizationId: string,
  email: string,
  executor: Pick<typeof db, "select"> = db,
): Promise<boolean> {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail) {
    return false;
  }
  const rows = await executor
    .select({ id: invitationTable.id })
    .from(invitationTable)
    .where(
      and(
        eq(invitationTable.organizationId, organizationId),
        eq(invitationTable.email, normalizedEmail),
        eq(invitationTable.blocked, true),
      ),
    )
    .limit(1);
  return rows.length > 0;
}
