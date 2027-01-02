"use server";

import { and, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { getJudgingAuditLogType } from "@/app/actions/judging/admin/adminJudging";
import {
  formatPanelLabel,
  getErrorMessage,
  getPanelChallengeIds,
  getPanelTracks,
} from "@/app/actions/judging/judging";
import {
  challenge as challengeTable,
  judgeInfo as judgeInfoTable,
  project as projectTable,
  projectVisit as projectVisitTable,
} from "@/db/schema";
import { logAuditEvent } from "@/lib/auditLog";
import { getAuthorizedSession } from "@/lib/auth/auth";
import { db } from "@/lib/db";
import { getValidationErrorMap } from "@/lib/i18n-validation";
import {
  type BatchSetJudgePresenceInput,
  type BatchSetupJudgeInfoInput,
  batchSetJudgePresenceInputSchema,
  batchSetupJudgeInfoInputSchema,
  challengeRubricSchema,
  type JudgeInfoIdInput,
  judgeInfoIdInputSchema,
  type SetJudgePresenceInput,
  type SetupJudgeInfoInput,
  setJudgePresenceInputSchema,
  setupJudgeInfoInputSchema,
  type UpdateJudgeAssignmentInput,
  updateJudgeAssignmentInputSchema,
} from "@/types/schemas/judging";

export async function getJudgeJudgingDetails(input: JudgeInfoIdInput) {
  const [, t, validationErrorMap] = await Promise.all([
    getAuthorizedSession({ skipCache: true }, { judging: ["view"] }),
    getTranslations("admin.judging"),
    getValidationErrorMap(),
  ]);

  const parsed = judgeInfoIdInputSchema.safeParse(input, {
    error: validationErrorMap,
  });
  if (!parsed.success) {
    return {
      success: false as const,
      error: parsed.error.issues[0]?.message ?? t("judges.invalidId"),
    };
  }

  const { judgeInfoId } = parsed.data;
  const [judgeRow, visits, podiums, challenges, allPanels] = await Promise.all([
    db.query.judgeInfo.findFirst({
      where: { id: judgeInfoId },
      columns: { userId: true },
    }),
    db.query.projectVisit.findMany({
      where: { judgeId: judgeInfoId },
      orderBy: { createdAt: "desc" },
      with: {
        currentProject: {
          columns: {
            id: true,
            name: true,
            location: true,
            track: true,
          },
        },
        previousProject: {
          columns: {
            id: true,
            name: true,
            location: true,
          },
        },
      },
    }),
    db.query.judgePodium.findMany({
      where: { judgeId: judgeInfoId },
      orderBy: { rank: "asc" },
      with: {
        project: {
          columns: {
            id: true,
            name: true,
            location: true,
          },
        },
      },
    }),
    db
      .select({
        id: challengeTable.id,
        name: challengeTable.name,
      })
      .from(challengeTable),
    db.query.judgeInfo.findMany({
      where: { isPanel: true },
      columns: {
        id: true,
        panelType: true,
        panelChallengeId: true,
        panelTracks: true,
        panelChallengeIds: true,
        panelUserIds: true,
      },
    }),
  ]);

  const challengeNameById = new Map(challenges.map((c) => [c.id, c.name]));
  const judgeUserId = judgeRow?.userId ?? null;
  const memberPanels = judgeUserId
    ? allPanels
        .filter((panel) => panel.panelUserIds.includes(judgeUserId))
        .map((panel) => ({
          id: panel.id,
          label: formatPanelLabel(
            getPanelTracks(panel),
            getPanelChallengeIds(panel),
            challengeNameById,
          ),
        }))
    : [];

  return {
    success: true as const,
    data: {
      panels: memberPanels,
      visits: visits.map((visit) => {
        const rawRatings =
          visit.challengeRatings &&
          typeof visit.challengeRatings === "object" &&
          !Array.isArray(visit.challengeRatings)
            ? (visit.challengeRatings as Record<string, unknown>)
            : null;
        const challengeScores: Array<{
          challengeId: string;
          challengeName: string;
          integration: number;
          execution: number;
        }> = [];
        if (rawRatings) {
          for (const [challengeId, value] of Object.entries(rawRatings)) {
            const rubric = challengeRubricSchema.safeParse(value);
            if (rubric.success) {
              challengeScores.push({
                challengeId,
                challengeName:
                  challengeNameById.get(challengeId) ?? challengeId,
                integration: rubric.data.integration,
                execution: rubric.data.execution,
              });
            }
          }
        }

        return {
          id: visit.id,
          type: visit.type,
          status: visit.status,
          rating: visit.rating,
          comment: visit.comment,
          createdAt: visit.createdAt,
          currentProject: visit.currentProject,
          previousProject: visit.previousProject,
          challengeScores,
        };
      }),
      podium: podiums.map((entry) => ({
        rank: entry.rank,
        projectId: entry.project.id,
        projectName: entry.project.name,
        location: entry.project.location,
      })),
    },
  };
}

export async function adminSetJudgePresence(
  input: SetJudgePresenceInput,
): Promise<{ success: true } | { success: false; error: string }> {
  const [session, t, validationErrorMap] = await Promise.all([
    getAuthorizedSession({ skipCache: true }, { judging: ["manage"] }),
    getTranslations("admin.judging"),
    getValidationErrorMap(),
  ]);

  const parsed = setJudgePresenceInputSchema.safeParse(input, {
    error: validationErrorMap,
  });
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? t("common.invalidInput"),
    };
  }

  try {
    const { judgeInfoId, isPresent } = parsed.data;
    const judge = await db.query.judgeInfo.findFirst({
      where: { id: judgeInfoId, isPanel: false },
      columns: { id: true },
    });
    if (!judge) {
      return { success: false, error: t("judges.profileNotFound") };
    }

    await db.transaction(async (tx) => {
      await tx
        .update(judgeInfoTable)
        .set({ isPresent })
        .where(eq(judgeInfoTable.id, judgeInfoId));

      if (!isPresent) {
        await tx
          .update(projectTable)
          .set({ currentJudgeId: null, judgeLockExpiresAt: null })
          .where(eq(projectTable.currentJudgeId, judgeInfoId));

        await tx
          .delete(projectVisitTable)
          .where(
            and(
              eq(projectVisitTable.judgeId, judgeInfoId),
              eq(projectVisitTable.status, "BUSY"),
            ),
          );
      }
    });

    await logAuditEvent({
      type: await getJudgingAuditLogType(),
      action: isPresent ? "CHECK_IN_JUDGE" : "CHECK_OUT_JUDGE",
      actorId: session.session.userId,
      targetType: "judge",
      targetId: judgeInfoId,
      summary: isPresent
        ? "Manually checked in judge"
        : "Manually checked out judge",
    });

    revalidatePath("/admin/judging");
    revalidatePath("/judging");
    revalidatePath("/judging/checkin");
    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: getErrorMessage(err, t("judges.updatePresenceFailed")),
    };
  }
}

export async function adminSetupJudgeInfo(
  input: SetupJudgeInfoInput,
): Promise<
  { success: true; judgeInfoId: string } | { success: false; error: string }
> {
  const [session, t, validationErrorMap] = await Promise.all([
    getAuthorizedSession({ skipCache: true }, { judging: ["manage"] }),
    getTranslations("admin.judging"),
    getValidationErrorMap(),
  ]);

  const parsed = setupJudgeInfoInputSchema.safeParse(input, {
    error: validationErrorMap,
  });
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? t("judges.invalidSetupInput"),
    };
  }

  try {
    const { userId, track, sponsorAssignmentId, isPresent } = parsed.data;

    const [targetUser, existingJudge] = await Promise.all([
      db.query.user.findFirst({
        where: { id: userId },
        columns: { id: true },
      }),
      db.query.judgeInfo.findFirst({
        where: { userId },
        columns: { id: true },
      }),
    ]);

    if (!targetUser) {
      return { success: false, error: t("common.userNotFound") };
    }
    if (existingJudge) {
      return {
        success: false,
        error: t("judges.profileAlreadyExists"),
      };
    }

    if (sponsorAssignmentId) {
      const challenge = await db.query.challenge.findFirst({
        where: { id: sponsorAssignmentId },
        columns: { id: true, isSponsor: true },
      });
      if (!challenge) {
        return { success: false, error: t("judges.sponsorChallengeNotFound") };
      }
      if (!challenge.isSponsor) {
        return {
          success: false,
          error: t("judges.notSponsorChallenge"),
        };
      }
    }

    const [created] = await db
      .insert(judgeInfoTable)
      .values({
        userId,
        track: track ?? null,
        sponsorAssignmentId: sponsorAssignmentId ?? null,
        isPresent: isPresent ?? false,
        isPanel: false,
      })
      .returning({ id: judgeInfoTable.id });

    await logAuditEvent({
      type: await getJudgingAuditLogType(),
      action: "SETUP_JUDGE_PROFILE",
      actorId: session.session.userId,
      targetType: "judge",
      targetId: created.id,
      summary: `Created judge profile (${track ?? "Sponsor"}${isPresent ? ", checked in" : ""})`,
      metadata: {
        userId,
        track,
        sponsorAssignmentId,
        isPresent: isPresent ?? false,
      },
    });

    revalidatePath("/admin/judging");
    revalidatePath("/judging");
    revalidatePath("/judging/checkin");
    return { success: true, judgeInfoId: created.id };
  } catch (err) {
    return {
      success: false,
      error: getErrorMessage(err, t("judges.setupFailed")),
    };
  }
}

export async function batchSetJudgePresence(
  input: BatchSetJudgePresenceInput,
): Promise<
  { success: true; count: number } | { success: false; error: string }
> {
  const [session, t, validationErrorMap] = await Promise.all([
    getAuthorizedSession({ skipCache: true }, { judging: ["manage"] }),
    getTranslations("admin.judging"),
    getValidationErrorMap(),
  ]);

  const parsed = batchSetJudgePresenceInputSchema.safeParse(input, {
    error: validationErrorMap,
  });
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? t("common.invalidInput"),
    };
  }

  try {
    const { judgeInfoIds, isPresent } = parsed.data;
    const logType = await getJudgingAuditLogType();
    const updated = await db.transaction(async (tx) => {
      const rows = await tx
        .update(judgeInfoTable)
        .set({ isPresent })
        .where(
          and(
            inArray(judgeInfoTable.id, judgeInfoIds),
            eq(judgeInfoTable.isPanel, false),
          ),
        )
        .returning({ id: judgeInfoTable.id });

      if (!isPresent && rows.length > 0) {
        const updatedIds = rows.map((r) => r.id);
        await tx
          .update(projectTable)
          .set({ currentJudgeId: null, judgeLockExpiresAt: null })
          .where(inArray(projectTable.currentJudgeId, updatedIds));

        await tx
          .delete(projectVisitTable)
          .where(
            and(
              inArray(projectVisitTable.judgeId, updatedIds),
              eq(projectVisitTable.status, "BUSY"),
            ),
          );
      }

      await logAuditEvent(
        {
          type: logType,
          action: isPresent
            ? "BATCH_CHECK_IN_JUDGES"
            : "BATCH_CHECK_OUT_JUDGES",
          actorId: session.session.userId,
          targetType: "judge",
          summary: `${isPresent ? "Batch checked in" : "Batch checked out"} ${rows.length} judge${rows.length === 1 ? "" : "s"}`,
          metadata: { count: rows.length, judgeInfoIds },
        },
        tx,
      );

      return rows;
    });

    revalidatePath("/admin/judging");
    revalidatePath("/judging");
    revalidatePath("/judging/checkin");
    return { success: true, count: updated.length };
  } catch (err) {
    return {
      success: false,
      error: getErrorMessage(err, t("judges.batchPresenceFailed")),
    };
  }
}

export async function batchSetupJudgeInfo(
  input: BatchSetupJudgeInfoInput,
): Promise<
  { success: true; count: number } | { success: false; error: string }
> {
  const [session, t, validationErrorMap] = await Promise.all([
    getAuthorizedSession({ skipCache: true }, { judging: ["manage"] }),
    getTranslations("admin.judging"),
    getValidationErrorMap(),
  ]);

  const parsed = batchSetupJudgeInfoInputSchema.safeParse(input, {
    error: validationErrorMap,
  });
  if (!parsed.success) {
    return {
      success: false,
      error:
        parsed.error.issues[0]?.message ?? t("judges.invalidBatchSetupInput"),
    };
  }

  try {
    const { userIds, track, sponsorAssignmentId, isPresent } = parsed.data;

    if (sponsorAssignmentId) {
      const challenge = await db.query.challenge.findFirst({
        where: { id: sponsorAssignmentId },
        columns: { id: true, isSponsor: true },
      });
      if (!challenge?.isSponsor) {
        return { success: false, error: t("common.invalidSponsorChallenge") };
      }
    }

    const existingJudges = await db
      .select({ userId: judgeInfoTable.userId })
      .from(judgeInfoTable)
      .where(inArray(judgeInfoTable.userId, userIds));
    const existingUserIds = new Set(
      existingJudges
        .map((j) => j.userId)
        .filter((id): id is string => id !== null),
    );
    const missingUserIds = userIds.filter((id) => !existingUserIds.has(id));

    if (missingUserIds.length === 0) {
      return {
        success: false,
        error: t("judges.allHaveProfiles"),
      };
    }

    const logType = await getJudgingAuditLogType();
    await db.transaction(async (tx) => {
      await tx.insert(judgeInfoTable).values(
        missingUserIds.map((userId) => ({
          userId,
          track: track ?? null,
          sponsorAssignmentId: sponsorAssignmentId ?? null,
          isPresent: isPresent ?? false,
          isPanel: false,
        })),
      );

      await logAuditEvent(
        {
          type: logType,
          action: "BATCH_SETUP_JUDGES",
          actorId: session.session.userId,
          targetType: "judge",
          summary: `Created judge profiles for ${missingUserIds.length} user${missingUserIds.length === 1 ? "" : "s"} (${track ?? "Sponsor"})`,
          metadata: {
            count: missingUserIds.length,
            track,
            sponsorAssignmentId,
            isPresent: isPresent ?? false,
          },
        },
        tx,
      );
    });

    revalidatePath("/admin/judging");
    revalidatePath("/judging");
    revalidatePath("/judging/checkin");
    return { success: true, count: missingUserIds.length };
  } catch (err) {
    return {
      success: false,
      error: getErrorMessage(err, t("judges.batchSetupFailed")),
    };
  }
}

export async function adminUpdateJudgeAssignment(
  input: UpdateJudgeAssignmentInput,
): Promise<{ success: true } | { success: false; error: string }> {
  const [session, t, validationErrorMap] = await Promise.all([
    getAuthorizedSession({ skipCache: true }, { judging: ["manage"] }),
    getTranslations("admin.judging"),
    getValidationErrorMap(),
  ]);

  const parsed = updateJudgeAssignmentInputSchema.safeParse(input, {
    error: validationErrorMap,
  });
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? t("judges.invalidAssignment"),
    };
  }

  try {
    const { judgeInfoId, track, sponsorAssignmentId } = parsed.data;
    if (sponsorAssignmentId) {
      const challenge = await db.query.challenge.findFirst({
        where: { id: sponsorAssignmentId },
        columns: { id: true, isSponsor: true },
      });
      if (!challenge?.isSponsor) {
        return { success: false, error: t("common.invalidSponsorChallenge") };
      }
    }

    const [updated] = await db
      .update(judgeInfoTable)
      .set({
        track: track ?? null,
        sponsorAssignmentId: sponsorAssignmentId ?? null,
      })
      .where(
        and(
          eq(judgeInfoTable.id, judgeInfoId),
          eq(judgeInfoTable.isPanel, false),
        ),
      )
      .returning({ id: judgeInfoTable.id });

    if (!updated) {
      return { success: false, error: t("judges.profileNotFound") };
    }

    await logAuditEvent({
      type: await getJudgingAuditLogType(),
      action: "UPDATE_JUDGE_ASSIGNMENT",
      actorId: session?.session.userId,
      targetType: "judge",
      targetId: judgeInfoId,
      summary: `Updated judge assignment to ${track ?? "Sponsor"}`,
      metadata: { track, sponsorAssignmentId },
    });

    revalidatePath("/admin/judging");
    revalidatePath("/judging");
    revalidatePath("/judging/checkin");
    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: getErrorMessage(err, t("judges.updateAssignmentFailed")),
    };
  }
}
