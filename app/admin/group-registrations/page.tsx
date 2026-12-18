import { listAllGroupRegistrations } from "@/app/actions/groupRegistration/manage";
import { AdminGroupRegistrationsClient } from "@/components/group-registration/AdminGroupRegistrationsClient";
import { getAuthorizedSession } from "@/lib/auth/auth";
import { roles } from "@/lib/auth/permissions";

export default async function AdminGroupRegistrationsPage() {
  const [session, groups] = await Promise.all([
    getAuthorizedSession(
      { skipCache: true },
      { group_registrations: ["view"] },
    ),
    listAllGroupRegistrations(),
  ]);

  const roleObj = roles[session.session.role as keyof typeof roles];
  const canCreate = Boolean(
    roleObj?.authorize({ group_registrations: ["create"] }).success,
  );
  const canManage = Boolean(
    roleObj?.authorize({ group_registrations: ["manage"] }).success,
  );

  return (
    <AdminGroupRegistrationsClient
      initialGroups={groups}
      canCreate={canCreate}
      canManage={canManage}
    />
  );
}
