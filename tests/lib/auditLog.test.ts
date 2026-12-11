import { describe, expect, mock, test } from "bun:test";
import { auditLog as auditLogTable } from "@/db/schema";
import { logAuditEvent } from "@/lib/auditLog";

function createMockExecutor() {
  const values = mock(async () => []);
  const insert = mock(() => ({ values }));
  return {
    executor: { insert } as unknown as Parameters<typeof logAuditEvent>[1],
    insert,
    values,
  };
}

describe("lib/auditLog", () => {
  test("inserts audit event with all fields provided", async () => {
    const { executor, insert, values } = createMockExecutor();

    await logAuditEvent(
      {
        type: "judging",
        action: "PHASE_CHANGED",
        actorId: "user-123",
        targetType: "judgingConfig",
        targetId: "singleton",
        summary: "Advanced phase to MAIN_EXPO",
        metadata: { from: "CHECK_IN", to: "MAIN_EXPO" },
      },
      executor,
    );

    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledWith(auditLogTable);
    expect(values).toHaveBeenCalledTimes(1);
    expect(values).toHaveBeenCalledWith({
      type: "judging",
      action: "PHASE_CHANGED",
      actorId: "user-123",
      targetType: "judgingConfig",
      targetId: "singleton",
      summary: "Advanced phase to MAIN_EXPO",
      metadata: { from: "CHECK_IN", to: "MAIN_EXPO" },
    });
  });

  test("normalizes omitted optional fields to null", async () => {
    const { executor, values } = createMockExecutor();

    await logAuditEvent(
      {
        type: "judging_rehearsal",
        action: "REHEARSAL_STARTED",
        summary: "Started rehearsal mode",
      },
      executor,
    );

    expect(values).toHaveBeenCalledWith({
      type: "judging_rehearsal",
      action: "REHEARSAL_STARTED",
      actorId: null,
      targetType: null,
      targetId: null,
      summary: "Started rehearsal mode",
      metadata: null,
    });
  });

  test("propagates errors from the database executor", async () => {
    const values = mock(async () => {
      throw new Error("db write failed");
    });
    const insert = mock(() => ({ values }));
    const executor = { insert } as unknown as Parameters<
      typeof logAuditEvent
    >[1];

    await expect(
      logAuditEvent(
        {
          type: "judging",
          action: "FLAG_CREATED",
          summary: "Flagged project",
        },
        executor,
      ),
    ).rejects.toThrow("db write failed");
  });
});
