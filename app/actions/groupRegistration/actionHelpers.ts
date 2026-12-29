import { revalidatePath } from "next/cache";
import { forbidden } from "next/navigation";
import { canUserManageGroup } from "@/lib/registration/groupPermissions";

export async function assertCanManageGroup(
  userId: string,
  userRole: string | null | undefined,
  organizationId: string,
): Promise<void> {
  const allowed = await canUserManageGroup(userId, userRole, organizationId);
  if (!allowed) {
    forbidden();
  }
}

export function revalidateGroupRegistrationPaths(options?: {
  slug?: string;
  includeRegister?: boolean;
}): void {
  revalidatePath("/admin/group-registrations");
  revalidatePath("/group-registrations");
  if (options?.slug) {
    revalidatePath(`/register/group/${options.slug}`);
  }
  if (options?.includeRegister) {
    revalidatePath("/register");
  }
}
