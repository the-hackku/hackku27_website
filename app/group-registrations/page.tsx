import { Suspense } from "react";
import { hasGlobalGroupManagePermission } from "@/app/actions/groupRegistration/helpers";
import { listManagedGroupRegistrations } from "@/app/actions/groupRegistration/manage";
import { GroupManagerWorkspace } from "@/components/group-registration/GroupManagerWorkspace";
import { GroupDashboardSkeleton } from "@/components/group-registration/GroupSkeletons";
import { getAuthorizedSession } from "@/lib/auth/auth";

async function ManagedGroupsContent() {
  const [session, groups] = await Promise.all([
    getAuthorizedSession({ skipCache: true }),
    listManagedGroupRegistrations(),
  ]);
  const canManageManagers = hasGlobalGroupManagePermission(
    session.session.role,
  );
  return (
    <GroupManagerWorkspace
      initialGroups={groups}
      canManageManagers={canManageManagers}
    />
  );
}

export default function GroupRegistrationsDashboardPage() {
  return (
    <div className="container mx-auto flex max-w-5xl flex-col gap-6 px-4 py-8">
      <div>
        <h1 className="text-2xl font-bold">Group Registration Manager</h1>
        <p className="text-sm text-muted-foreground">
          Manage your assigned group registrations, share invite links and QR
          codes, configure locked questions, and oversee student members.
        </p>
      </div>
      <Suspense fallback={<GroupDashboardSkeleton variant="manager" />}>
        <ManagedGroupsContent />
      </Suspense>
    </div>
  );
}
