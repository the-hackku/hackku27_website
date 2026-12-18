import { listManagedGroupRegistrations } from "@/app/actions/groupRegistration/manage";
import { GroupManagerWorkspace } from "@/components/group-registration/GroupManagerWorkspace";

export default async function GroupRegistrationsDashboardPage() {
  const groups = await listManagedGroupRegistrations();

  return (
    <div className="container mx-auto max-w-5xl px-4 py-8 flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-bold">Group Registration Manager</h1>
        <p className="text-sm text-muted-foreground">
          Manage your assigned group registrations, share invite links and QR
          codes, configure locked questions, and oversee student members.
        </p>
      </div>
      <GroupManagerWorkspace initialGroups={groups} />
    </div>
  );
}
