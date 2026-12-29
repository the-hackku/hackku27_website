import { Suspense } from "react";
import { listAllGroupRegistrations } from "@/app/actions/groupRegistration/manage";
import { AdminGroupRegistrationsClient } from "@/components/group-registration/AdminGroupRegistrationsClient";
import { GroupDashboardSkeleton } from "@/components/group-registration/GroupSkeletons";
import { getAuthorizedSession } from "@/lib/auth/auth";
import { hasGlobalGroupPermission } from "@/lib/registration/groupPermissions";

async function AdminGroupRegistrationsContent() {
  const [session, groups] = await Promise.all([
    getAuthorizedSession(
      { skipCache: true },
      { group_registrations: ["view"] },
    ),
    listAllGroupRegistrations(),
  ]);

  const canCreate = hasGlobalGroupPermission(session.session.role, "create");
  const canManage = hasGlobalGroupPermission(session.session.role, "manage");

  return (
    <AdminGroupRegistrationsClient
      initialGroups={groups}
      canCreate={canCreate}
      canManage={canManage}
    />
  );
}

export default function AdminGroupRegistrationsPage() {
  return (
    <Suspense fallback={<GroupDashboardSkeleton variant="admin" />}>
      <AdminGroupRegistrationsContent />
    </Suspense>
  );
}
