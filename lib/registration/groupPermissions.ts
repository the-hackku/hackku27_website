import { type ac, isOrgManagerRole, roles } from "@/lib/auth/permissions";
import { db } from "@/lib/db";

type GroupRegistrationAction =
  (typeof ac.statements.group_registrations)[number];

export function hasGlobalGroupPermission(
  roleName: string | null | undefined,
  action: GroupRegistrationAction,
): boolean {
  if (!(roleName && roleName in roles)) {
    return false;
  }
  return roles[roleName as keyof typeof roles].authorize({
    group_registrations: [action],
  }).success;
}

export async function canUserManageGroup(
  userId: string,
  userRole: string | null | undefined,
  organizationId: string,
): Promise<boolean> {
  if (hasGlobalGroupPermission(userRole, "manage")) {
    return true;
  }
  const membership = await db.query.member.findFirst({
    where: {
      organizationId,
      userId,
    },
    columns: { role: true },
  });
  return Boolean(membership && isOrgManagerRole(membership.role));
}
