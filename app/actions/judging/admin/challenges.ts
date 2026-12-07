"use server";

import { createId } from "@paralleldrive/cuid2";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import {
  getErrorMessage,
  getJudgingAuditLogType,
} from "@/app/actions/judging/admin/analysis";
import {
  type ChallengeSelect,
  challenge as challengeTable,
  project as projectTable,
} from "@/db/schema";
import { logAuditEvent } from "@/lib/auditLog";
import { auth, hasPermissions } from "@/lib/auth/auth";
import { db } from "@/lib/db";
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
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["manage"] });

  try {
    const parsed = createChallengeInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message ?? "Invalid challenge details",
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
      error: getErrorMessage(error, "Failed to create challenge"),
    };
  }
}

export async function updateJudgingChallenge(
  input: UpdateChallengeInput,
): Promise<AdminActionResult<{ challenge: ChallengeSelect }>> {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["manage"] });

  try {
    const parsed = updateChallengeInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message ?? "Invalid challenge details",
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
      return { success: false, error: "Challenge not found" };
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
      error: getErrorMessage(error, "Failed to update challenge"),
    };
  }
}

export async function deleteJudgingChallenge(
  input: DeleteChallengeInput,
): Promise<AdminActionResult<{ deletedId: string }>> {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["manage"] });

  try {
    const parsed = deleteChallengeInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message ?? "Invalid challenge ID",
      };
    }

    const [deleted] = await db
      .delete(challengeTable)
      .where(eq(challengeTable.id, parsed.data.challengeId))
      .returning({ id: challengeTable.id });

    if (!deleted) {
      return { success: false, error: "Challenge not found" };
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
      error: getErrorMessage(error, "Failed to delete challenge"),
    };
  }
}

export async function removeProjectFromChallenge(
  input: RemoveProjectFromChallengeInput,
): Promise<{ success: true } | { success: false; error: string }> {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["manage"] });

  const parsed = removeProjectFromChallengeInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid input",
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
      return { success: false, error: "Project not found" };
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
      error:
        err instanceof Error
          ? err.message
          : "Failed to remove project from challenge",
    };
  }
}
