"use server";

import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { getJudgingAuditLogType } from "@/app/actions/judging/admin/adminJudging";
import {
  getErrorMessage,
  getOrCreateJudgingConfig,
} from "@/app/actions/judging/judging";
import {
  type ProjectSelect,
  projectFlag as projectFlagTable,
  project as projectTable,
  projectVisit as projectVisitTable,
} from "@/db/schema";
import { logAuditEvent } from "@/lib/auditLog";
import { getAuthorizedSession } from "@/lib/auth/auth";
import { db } from "@/lib/db";
import { getValidationErrorMap } from "@/lib/i18n-validation";
import type { AdminActionResult } from "@/types/actions";
import {
  type BatchDisqualifyProjectsInput,
  type BatchProjectIdsInput,
  batchDisqualifyProjectsInputSchema,
  batchProjectIdsInputSchema,
  type ClearProjectFlagInput,
  clearProjectFlagInputSchema,
  type DisqualifyProjectInput,
  disqualifyProjectInputSchema,
  type ProjectIdInput,
  projectIdInputSchema,
  type SetProjectPriorityInput,
  setProjectPriorityInputSchema,
  type UpdateProjectLocationInput,
  updateProjectLocationInputSchema,
} from "@/types/schemas/judging";

export async function disqualifyProject(
  input: DisqualifyProjectInput,
): Promise<AdminActionResult<{ project: ProjectSelect }>> {
  const [session, t, validationErrorMap] = await Promise.all([
    getAuthorizedSession({ skipCache: true }, { projects: ["disqualify"] }),
    getTranslations("admin.judging"),
    getValidationErrorMap(),
  ]);

  try {
    const parsed = disqualifyProjectInputSchema.safeParse(input, {
      error: validationErrorMap,
    });
    if (!parsed.success) {
      return {
        success: false,
        error:
          parsed.error.issues[0]?.message ??
          t("projects.invalidDisqualificationInput"),
      };
    }
    const { projectId, reason } = parsed.data;

    const updated = await db.transaction(async (tx) => {
      const [projectRow] = await tx
        .update(projectTable)
        .set({
          isDisqualified: true,
          disqualificationReason: reason ?? null,
          currentJudgeId: null,
          judgeLockExpiresAt: null,
        })
        .where(eq(projectTable.id, projectId))
        .returning();

      if (!projectRow) {
        return null;
      }

      // Clear unfinished BUSY visits so locked judges are free and not stuck on a disqualified table.
      await tx
        .delete(projectVisitTable)
        .where(
          and(
            eq(projectVisitTable.currentProjectId, projectId),
            eq(projectVisitTable.status, "BUSY"),
          ),
        );

      return projectRow;
    });

    if (!updated) {
      return { success: false, error: t("common.projectNotFound") };
    }

    await logAuditEvent({
      type: await getJudgingAuditLogType(),
      action: "DISQUALIFY_PROJECT",
      actorId: session?.session.userId,
      targetType: "project",
      targetId: updated.id,
      summary: `Disqualified "${updated.name}"${reason ? ` (${reason})` : ""}`,
    });

    revalidatePath("/admin/judging");
    revalidatePath("/judging");
    return { success: true, project: updated };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, t("projects.disqualifyFailed")),
    };
  }
}

export async function requalifyProject(
  input: ProjectIdInput,
): Promise<AdminActionResult<{ project: ProjectSelect }>> {
  const [session, t, validationErrorMap] = await Promise.all([
    getAuthorizedSession({ skipCache: true }, { projects: ["disqualify"] }),
    getTranslations("admin.judging"),
    getValidationErrorMap(),
  ]);

  try {
    const parsed = projectIdInputSchema.safeParse(input, {
      error: validationErrorMap,
    });
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message ?? t("common.invalidProjectId"),
      };
    }
    const { projectId } = parsed.data;

    const [updated] = await db
      .update(projectTable)
      .set({
        isDisqualified: false,
        disqualificationReason: null,
      })
      .where(eq(projectTable.id, projectId))
      .returning();

    if (!updated) {
      return { success: false, error: t("common.projectNotFound") };
    }

    await logAuditEvent({
      type: await getJudgingAuditLogType(),
      action: "REQUALIFY_PROJECT",
      actorId: session?.session.userId,
      targetType: "project",
      targetId: updated.id,
      summary: `Restored "${updated.name}"`,
    });

    revalidatePath("/admin/judging");
    revalidatePath("/judging");
    return { success: true, project: updated };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, t("projects.requalifyFailed")),
    };
  }
}

export async function adminUnlockProject(input: ProjectIdInput): Promise<
  AdminActionResult<{
    project: ProjectSelect;
    unlockedJudgeId: string | null;
  }>
> {
  const [session, t, validationErrorMap] = await Promise.all([
    getAuthorizedSession({ skipCache: true }, { judging: ["manage"] }),
    getTranslations("admin.judging"),
    getValidationErrorMap(),
  ]);

  try {
    const parsed = projectIdInputSchema.safeParse(input, {
      error: validationErrorMap,
    });
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message ?? t("common.invalidProjectId"),
      };
    }
    const { projectId } = parsed.data;

    const result = await db.transaction(async (tx) => {
      const existing = await tx.query.project.findFirst({
        where: {
          id: projectId,
        },
      });
      if (!existing) {
        return null;
      }

      const unlockedJudgeId = existing.currentJudgeId;

      const [updated] = await tx
        .update(projectTable)
        .set({
          currentJudgeId: null,
          judgeLockExpiresAt: null,
        })
        .where(eq(projectTable.id, projectId))
        .returning();

      // Remove the BUSY visit so the judge isn't blocked by the unique (judgeId, currentProjectId) key.
      await tx
        .delete(projectVisitTable)
        .where(
          and(
            eq(projectVisitTable.currentProjectId, projectId),
            eq(projectVisitTable.status, "BUSY"),
          ),
        );

      return { project: updated, unlockedJudgeId };
    });

    if (!result) {
      return { success: false, error: t("common.projectNotFound") };
    }

    await logAuditEvent({
      type: await getJudgingAuditLogType(),
      action: "UNLOCK_PROJECT",
      actorId: session?.session.userId,
      targetType: "project",
      targetId: result.project.id,
      summary: `Released table lock for "${result.project.name}"`,
    });

    revalidatePath("/admin/judging");
    revalidatePath("/judging");
    return { success: true, ...result };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, t("projects.unlockFailed")),
    };
  }
}

// Organizer override from docs/judging.md ("Absent Teams") when an absent team returns to their table.
export async function clearProjectAbsent(
  input: ProjectIdInput,
): Promise<AdminActionResult<{ project: ProjectSelect }>> {
  const [session, t, validationErrorMap] = await Promise.all([
    getAuthorizedSession({ skipCache: true }, { judging: ["manage"] }),
    getTranslations("admin.judging"),
    getValidationErrorMap(),
  ]);

  try {
    const parsed = projectIdInputSchema.safeParse(input, {
      error: validationErrorMap,
    });
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message ?? t("common.invalidProjectId"),
      };
    }
    const { projectId } = parsed.data;

    const [updated] = await db
      .update(projectTable)
      .set({ isAbsent: false })
      .where(eq(projectTable.id, projectId))
      .returning();

    if (!updated) {
      return { success: false, error: t("common.projectNotFound") };
    }

    await logAuditEvent({
      type: await getJudgingAuditLogType(),
      action: "CLEAR_PROJECT_ABSENT",
      actorId: session?.session.userId,
      targetType: "project",
      targetId: updated.id,
      summary: `Marked "${updated.name}" as present`,
    });

    revalidatePath("/admin/judging");
    revalidatePath("/judging");
    return { success: true, project: updated };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, t("projects.clearAbsentFailed")),
    };
  }
}

export async function clearProjectFlag(
  input: ClearProjectFlagInput,
): Promise<{ success: true } | { success: false; error: string }> {
  const [session, t, validationErrorMap] = await Promise.all([
    getAuthorizedSession({ skipCache: true }, { judging: ["manage"] }),
    getTranslations("admin.judging"),
    getValidationErrorMap(),
  ]);

  const parsed = clearProjectFlagInputSchema.safeParse(input, {
    error: validationErrorMap,
  });
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? t("projects.invalidFlagId"),
    };
  }

  try {
    await db
      .delete(projectFlagTable)
      .where(eq(projectFlagTable.id, parsed.data.flagId));

    await logAuditEvent({
      type: await getJudgingAuditLogType(),
      action: "CLEAR_PROJECT_FLAG",
      actorId: session?.session.userId,
      targetType: "projectFlag",
      targetId: parsed.data.flagId,
      summary: "Cleared a judge flag",
    });

    revalidatePath("/admin/judging");
    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: getErrorMessage(err, t("projects.clearFlagFailed")),
    };
  }
}

export async function clearAllProjectFlags(
  input: ProjectIdInput,
): Promise<{ success: true } | { success: false; error: string }> {
  const [session, t, validationErrorMap] = await Promise.all([
    getAuthorizedSession({ skipCache: true }, { judging: ["manage"] }),
    getTranslations("admin.judging"),
    getValidationErrorMap(),
  ]);

  const parsed = projectIdInputSchema.safeParse(input, {
    error: validationErrorMap,
  });
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? t("common.invalidProjectId"),
    };
  }

  try {
    await db
      .delete(projectFlagTable)
      .where(eq(projectFlagTable.projectId, parsed.data.projectId));

    await logAuditEvent({
      type: await getJudgingAuditLogType(),
      action: "CLEAR_ALL_PROJECT_FLAGS",
      actorId: session?.session.userId,
      targetType: "project",
      targetId: parsed.data.projectId,
      summary: "Cleared all judge flags on project",
    });

    revalidatePath("/admin/judging");
    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: getErrorMessage(err, t("projects.clearFlagsFailed")),
    };
  }
}

export async function setProjectPriority(
  input: SetProjectPriorityInput,
): Promise<AdminActionResult<{ project: ProjectSelect }>> {
  const [session, t, validationErrorMap] = await Promise.all([
    getAuthorizedSession({ skipCache: true }, { judging: ["manage"] }),
    getTranslations("admin.judging"),
    getValidationErrorMap(),
  ]);

  try {
    const parsed = setProjectPriorityInputSchema.safeParse(input, {
      error: validationErrorMap,
    });
    if (!parsed.success) {
      return {
        success: false,
        error:
          parsed.error.issues[0]?.message ?? t("projects.invalidPriorityInput"),
      };
    }
    const { projectId, mode, visitLimit } = parsed.data;

    const isPrioritized = mode !== "NONE";
    const priorityVisitsRemaining =
      mode === "LIMITED" ? (visitLimit ?? 1) : null;

    const [updated] = await db
      .update(projectTable)
      .set({
        isPrioritized,
        priorityVisitsRemaining,
      })
      .where(eq(projectTable.id, projectId))
      .returning();

    if (!updated) {
      return { success: false, error: t("common.projectNotFound") };
    }

    await logAuditEvent({
      type: await getJudgingAuditLogType(),
      action: "SET_PROJECT_PRIORITY",
      actorId: session?.session.userId,
      targetType: "project",
      targetId: updated.id,
      summary:
        mode === "NONE"
          ? `Removed priority from "${updated.name}"`
          : mode === "PERMANENT"
            ? `Permanently prioritized "${updated.name}"`
            : `Prioritized "${updated.name}" for ${priorityVisitsRemaining} visits`,
      metadata: { mode, priorityVisitsRemaining },
    });

    revalidatePath("/admin/judging");
    return { success: true, project: updated };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, t("projects.updatePriorityFailed")),
    };
  }
}

export async function updateProjectLocation(
  input: UpdateProjectLocationInput,
): Promise<AdminActionResult<{ project: ProjectSelect }>> {
  const [session, t, validationErrorMap] = await Promise.all([
    getAuthorizedSession({ skipCache: true }, { judging: ["manage"] }),
    getTranslations("admin.judging"),
    getValidationErrorMap(),
  ]);

  try {
    const parsed = updateProjectLocationInputSchema.safeParse(input, {
      error: validationErrorMap,
    });
    if (!parsed.success) {
      return {
        success: false,
        error:
          parsed.error.issues[0]?.message ?? t("projects.invalidTableLocation"),
      };
    }
    const { projectId } = parsed.data;
    const normalizedLocation =
      parsed.data.location && parsed.data.location.length > 0
        ? parsed.data.location
        : null;

    const config = await getOrCreateJudgingConfig();
    if (normalizedLocation) {
      const [collision] = await db
        .select({ id: projectTable.id, name: projectTable.name })
        .from(projectTable)
        .where(
          and(
            eq(projectTable.isDemo, config.isRehearsal),
            eq(projectTable.location, normalizedLocation),
            ne(projectTable.id, projectId),
          ),
        )
        .limit(1);
      if (collision) {
        return {
          success: false,
          error: t("projects.tableAlreadyAssigned", {
            location: normalizedLocation,
            projectName: collision.name,
          }),
        };
      }
    }

    const [updated] = await db
      .update(projectTable)
      .set({ location: normalizedLocation })
      .where(eq(projectTable.id, projectId))
      .returning();

    if (!updated) {
      return { success: false, error: t("common.projectNotFound") };
    }

    await logAuditEvent({
      type: await getJudgingAuditLogType(),
      action: "UPDATE_PROJECT_LOCATION",
      actorId: session?.session.userId,
      targetType: "project",
      targetId: updated.id,
      summary: `Set table for "${updated.name}" to ${normalizedLocation ?? "Unassigned"}`,
    });

    revalidatePath("/admin/judging");
    revalidatePath("/judging");
    return { success: true, project: updated };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, t("projects.updateLocationFailed")),
    };
  }
}

export async function autoAssignProjectTables(): Promise<
  { success: true; count: number } | { success: false; error: string }
> {
  const [session, t] = await Promise.all([
    getAuthorizedSession({ skipCache: true }, { judging: ["manage"] }),
    getTranslations("admin.judging"),
  ]);

  try {
    const config = await getOrCreateJudgingConfig();
    const logType = config.isRehearsal ? "judging_rehearsal" : "judging";
    const allProjects = await db
      .select({
        id: projectTable.id,
        track: projectTable.track,
        name: projectTable.name,
      })
      .from(projectTable)
      .where(eq(projectTable.isDemo, config.isRehearsal))
      .orderBy(asc(projectTable.track), asc(projectTable.name));

    let generalNum = 1;
    let themeNum = 1;
    let unassignedNum = 1;

    await db.transaction(async (tx) => {
      for (const proj of allProjects) {
        let nextLocation: string;
        if (proj.track === "GENERAL") {
          nextLocation = `G-${generalNum++}`;
        } else if (proj.track === "THEME") {
          nextLocation = `T-${themeNum++}`;
        } else {
          nextLocation = `U-${unassignedNum++}`;
        }

        await tx
          .update(projectTable)
          .set({ location: nextLocation })
          .where(eq(projectTable.id, proj.id));
      }

      await logAuditEvent(
        {
          type: logType,
          action: "AUTO_ASSIGN_TABLES",
          actorId: session?.session.userId,
          targetType: "project",
          summary: `Auto-assigned table locations for ${allProjects.length} projects`,
          metadata: { count: allProjects.length },
        },
        tx,
      );
    });

    revalidatePath("/admin/judging");
    revalidatePath("/judging");
    return { success: true, count: allProjects.length };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, t("projects.autoAssignTablesFailed")),
    };
  }
}

export async function batchDisqualifyProjects(
  input: BatchDisqualifyProjectsInput,
): Promise<
  { success: true; count: number } | { success: false; error: string }
> {
  const [session, t, validationErrorMap] = await Promise.all([
    getAuthorizedSession({ skipCache: true }, { projects: ["disqualify"] }),
    getTranslations("admin.judging"),
    getValidationErrorMap(),
  ]);

  const parsed = batchDisqualifyProjectsInputSchema.safeParse(input, {
    error: validationErrorMap,
  });
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? t("common.invalidInput"),
    };
  }

  try {
    const { projectIds, reason } = parsed.data;
    const trimmedReason = reason?.trim() || null;

    const logType = await getJudgingAuditLogType();
    const updated = await db.transaction(async (tx) => {
      const rows = await tx
        .update(projectTable)
        .set({
          isDisqualified: true,
          disqualificationReason: trimmedReason,
          currentJudgeId: null,
          judgeLockExpiresAt: null,
        })
        .where(inArray(projectTable.id, projectIds))
        .returning({ id: projectTable.id });

      await tx
        .delete(projectVisitTable)
        .where(
          and(
            inArray(projectVisitTable.currentProjectId, projectIds),
            eq(projectVisitTable.status, "BUSY"),
          ),
        );

      await logAuditEvent(
        {
          type: logType,
          action: "BATCH_DISQUALIFY_PROJECTS",
          actorId: session?.session.userId,
          targetType: "project",
          summary: `Batch disqualified ${rows.length} project${rows.length === 1 ? "" : "s"}${trimmedReason ? ` (${trimmedReason})` : ""}`,
          metadata: { projectIds, count: rows.length, reason: trimmedReason },
        },
        tx,
      );

      return rows;
    });

    revalidatePath("/admin/judging");
    revalidatePath("/judging");
    return { success: true, count: updated.length };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, t("projects.batchDisqualifyFailed")),
    };
  }
}

export async function batchClearProjectFlags(
  input: BatchProjectIdsInput,
): Promise<
  { success: true; count: number } | { success: false; error: string }
> {
  const [session, t, validationErrorMap] = await Promise.all([
    getAuthorizedSession({ skipCache: true }, { judging: ["manage"] }),
    getTranslations("admin.judging"),
    getValidationErrorMap(),
  ]);

  const parsed = batchProjectIdsInputSchema.safeParse(input, {
    error: validationErrorMap,
  });
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? t("common.invalidInput"),
    };
  }

  try {
    const { projectIds } = parsed.data;
    const deleted = await db
      .delete(projectFlagTable)
      .where(inArray(projectFlagTable.projectId, projectIds))
      .returning({ id: projectFlagTable.id });

    await logAuditEvent({
      type: await getJudgingAuditLogType(),
      action: "BATCH_CLEAR_FLAGS",
      actorId: session?.session.userId,
      targetType: "project",
      summary: `Cleared ${deleted.length} flag${deleted.length === 1 ? "" : "s"} across ${projectIds.length} project${projectIds.length === 1 ? "" : "s"}`,
      metadata: { projectIds, clearedFlags: deleted.length },
    });

    revalidatePath("/admin/judging");
    return { success: true, count: deleted.length };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, t("projects.clearFlagsFailed")),
    };
  }
}
