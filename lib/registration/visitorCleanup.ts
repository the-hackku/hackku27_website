import { and, eq, inArray } from "drizzle-orm";
import {
  registrationInfo as registrationInfoTable,
  user as userTable,
} from "@/db/schema";
import type { db } from "@/lib/db";

type TxExecutor = Pick<typeof db, "select" | "update" | "delete">;

/**
 * Resets visitor registrations for the given user IDs (deletes their `visitor`
 * `registrationInfo` rows and resets `user.isRegistered = false`, `user.role = "hacker"`).
 * Returns `true` if at least one visitor registration was reset.
 */
export async function resetVisitorRegistrationForUsers(
  tx: TxExecutor,
  userIds: string[],
): Promise<boolean> {
  const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    return false;
  }

  const visitorRegs = await tx
    .select({
      id: registrationInfoTable.id,
      userId: registrationInfoTable.userId,
    })
    .from(registrationInfoTable)
    .where(
      and(
        inArray(registrationInfoTable.userId, uniqueIds),
        eq(registrationInfoTable.role, "visitor"),
      ),
    );

  if (visitorRegs.length > 0) {
    await tx.delete(registrationInfoTable).where(
      inArray(
        registrationInfoTable.id,
        visitorRegs.map((r) => r.id),
      ),
    );
  }

  await tx
    .update(userTable)
    .set({ isRegistered: false, role: "hacker" })
    .where(
      and(inArray(userTable.id, uniqueIds), eq(userTable.role, "visitor")),
    );

  return visitorRegs.length > 0;
}
