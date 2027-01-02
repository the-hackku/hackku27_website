"use server";

import { createId } from "@paralleldrive/cuid2";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { getJudgingAuditLogType } from "@/app/actions/judging/admin/adminJudging";
import { getErrorMessage } from "@/app/actions/judging/judging";
import {
  type ChallengeSelect,
  challenge as challengeTable,
  project as projectTable,
} from "@/db/schema";
import { logAuditEvent } from "@/lib/auditLog";
import { getAuthorizedSession } from "@/lib/auth/auth";
import { db } from "@/lib/db";
import { getValidationErrorMap } from "@/lib/i18n-validation";
import type { AdminActionResult } from "@/types/actions";
import {
  type CreateChallengeInput,
  createChallengeInputSchema,
  type DeleteChallengeInput,
  deleteChallengeInputSchema,
  type RemoveProjectFromChallengeInput,
  removeProjectFromChallengeInputSchema,
  type UpdateChallengeInput,
  updateChallengeInputSchema,
} from "@/types/schemas/judging";

export async function createJudgingChallenge(
  input: CreateChallengeInput,
): Promise<AdminActionResult<{ challenge: ChallengeSelect }>> {
  const [session, t, validationErrorMap] = await Promise.all([
    getAuthorizedSession({ skipCache: true }, { judging: ["manage"] }),
    getTranslations("admin.judging"),
    getValidationErrorMap(),
  ]);

  try {
    const parsed = createChallengeInputSchema.safeParse(input, {
      error: validationErrorMap,
    });
    if (!parsed.success) {
      return {
        success: false,
        error:
          parsed.error.issues[0]?.message ?? t("challenges.invalidDetails"),
      };
    }

    const { name, description, isSponsor } = parsed.data;
    const [created] = await db
      .insert(challengeTable)
      .values({
        id: createId(),
        name,
        description: description && description.length > 0 ? description : null,
        isSponsor,
      })
      .returning();

    await logAuditEvent({
      type: await getJudgingAuditLogType(),
      action: "CREATE_CHALLENGE",
      actorId: session?.session.userId,
      targetType: "challenge",
      targetId: created.id,
      summary: `Created ${isSponsor ? "sponsor" : "hackathon"} challenge "${created.name}"`,
    });

    revalidatePath("/admin/judging");
    return { success: true, challenge: created };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, t("challenges.createFailed")),
    };
  }
}

export async function updateJudgingChallenge(
  input: UpdateChallengeInput,
): Promise<AdminActionResult<{ challenge: ChallengeSelect }>> {
  const [session, t, validationErrorMap] = await Promise.all([
    getAuthorizedSession({ skipCache: true }, { judging: ["manage"] }),
    getTranslations("admin.judging"),
    getValidationErrorMap(),
  ]);

  try {
    const parsed = updateChallengeInputSchema.safeParse(input, {
      error: validationErrorMap,
    });
    if (!parsed.success) {
      return {
        success: false,
        error:
          parsed.error.issues[0]?.message ?? t("challenges.invalidDetails"),
      };
    }

    const { challengeId, name, description, isSponsor } = parsed.data;
    const [updated] = await db
      .update(challengeTable)
      .set({
        name,
        description: description && description.length > 0 ? description : null,
        isSponsor,
      })
      .where(eq(challengeTable.id, challengeId))
      .returning();

    if (!updated) {
      return { success: false, error: t("challenges.notFound") };
    }

    await logAuditEvent({
      type: await getJudgingAuditLogType(),
      action: "UPDATE_CHALLENGE",
      actorId: session?.session.userId,
      targetType: "challenge",
      targetId: updated.id,
      summary: `Updated challenge "${updated.name}"`,
    });

    revalidatePath("/admin/judging");
    return { success: true, challenge: updated };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, t("challenges.updateFailed")),
    };
  }
}

export async function deleteJudgingChallenge(
  input: DeleteChallengeInput,
): Promise<AdminActionResult<{ deletedId: string }>> {
  const [session, t, validationErrorMap] = await Promise.all([
    getAuthorizedSession({ skipCache: true }, { judging: ["manage"] }),
    getTranslations("admin.judging"),
    getValidationErrorMap(),
  ]);

  try {
    const parsed = deleteChallengeInputSchema.safeParse(input, {
      error: validationErrorMap,
    });
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message ?? t("challenges.invalidId"),
      };
    }

    const [deleted] = await db
      .delete(challengeTable)
      .where(eq(challengeTable.id, parsed.data.challengeId))
      .returning({ id: challengeTable.id });

    if (!deleted) {
      return { success: false, error: t("challenges.notFound") };
    }

    await logAuditEvent({
      type: await getJudgingAuditLogType(),
      action: "DELETE_CHALLENGE",
      actorId: session?.session.userId,
      targetType: "challenge",
      targetId: deleted.id,
      summary: "Deleted challenge",
    });

    revalidatePath("/admin/judging");
    return { success: true, deletedId: deleted.id };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, t("challenges.deleteFailed")),
    };
  }
}

export async function removeProjectFromChallenge(
  input: RemoveProjectFromChallengeInput,
): Promise<{ success: true } | { success: false; error: string }> {
  const [session, t, validationErrorMap] = await Promise.all([
    getAuthorizedSession({ skipCache: true }, { judging: ["manage"] }),
    getTranslations("admin.judging"),
    getValidationErrorMap(),
  ]);

  const parsed = removeProjectFromChallengeInputSchema.safeParse(input, {
    error: validationErrorMap,
  });
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? t("common.invalidInput"),
    };
  }

  try {
    const { projectId, challengeId } = parsed.data;
    const project = await db.query.project.findFirst({
      where: { id: projectId },
      columns: {
        id: true,
        challengeIds: true,
      },
    });
    if (!project) {
      return { success: false, error: t("common.projectNotFound") };
    }

    const nextChallengeIds = (project.challengeIds ?? []).filter(
      (id) => id !== challengeId,
    );

    await db
      .update(projectTable)
      .set({
        challengeIds: nextChallengeIds,
        updatedAt: new Date(),
      })
      .where(eq(projectTable.id, projectId));

    await logAuditEvent({
      type: await getJudgingAuditLogType(),
      action: "REMOVE_PROJECT_FROM_CHALLENGE",
      actorId: session?.session.userId,
      targetType: "project",
      targetId: projectId,
      summary: "Removed project from challenge",
      metadata: { projectId, challengeId },
    });

    revalidatePath("/admin/judging");
    revalidatePath("/judging");
    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: getErrorMessage(err, t("challenges.removeProjectFailed")),
    };
  }
}
