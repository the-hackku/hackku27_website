import { auditLog as auditLogTable } from "@/db/schema";
import { db } from "@/lib/db";

export interface LogAuditEventInput {
  type: string;
  action: string;
  actorId?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  summary: string;
  metadata?: Record<string, unknown> | null;
}

export async function logAuditEvent(
  input: LogAuditEventInput,
  executor: Pick<typeof db, "insert"> = db,
): Promise<void> {
  await executor.insert(auditLogTable).values({
    type: input.type,
    action: input.action,
    actorId: input.actorId ?? null,
    targetType: input.targetType ?? null,
    targetId: input.targetId ?? null,
    summary: input.summary,
    metadata: input.metadata ?? null,
  });
}
