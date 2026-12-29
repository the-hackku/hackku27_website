import { sql } from "drizzle-orm";
import type { db } from "@/lib/db";

/**
 * Deterministic transaction-scoped advisory lock ordering across all registration
 * and group-registration mutations:
 *   1. Organization IDs (sorted lexicographically)
 *   2. User IDs (sorted lexicographically)
 * This prevents both TOCTOU races and cross-transaction deadlocks.
 */
export async function acquireGroupAndUserLocks(
  tx: Pick<typeof db, "execute">,
  options: { organizationIds?: string[]; userIds?: string[] },
): Promise<void> {
  const sortedOrgIds = Array.from(
    new Set((options.organizationIds ?? []).filter(Boolean)),
  ).sort((a, b) => a.localeCompare(b));
  const sortedUserIds = Array.from(
    new Set((options.userIds ?? []).filter(Boolean)),
  ).sort((a, b) => a.localeCompare(b));

  for (const orgId of sortedOrgIds) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${orgId}))`);
  }
  for (const userId of sortedUserIds) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${userId}))`);
  }
}
