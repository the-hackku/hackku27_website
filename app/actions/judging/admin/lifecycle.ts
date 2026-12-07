"use server";

import { and, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import {
  getErrorMessage,
  getOrCreateJudgingConfig,
} from "@/app/actions/judging/admin/analysis";
import {
  type JudgingConfigSelect,
  judgingConfig as judgingConfigTable,
  judgingResult as judgingResultTable,
  project as projectTable,
  projectVisit as projectVisitTable,
} from "@/db/schema";
import { logAuditEvent } from "@/lib/auditLog";
import { auth, hasPermissions } from "@/lib/auth/auth";
import { db } from "@/lib/db";
import type { AdminActionResult } from "@/types/actions";
import {
  type TransitionJudgingPhaseInput,
  transitionJudgingPhaseInputSchema,
} from "@/types/schemas/judging";

export async function pauseJudging(): Promise<
  AdminActionResult<{ config: JudgingConfigSelect }>
> {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["manage"] });

  try {
    const current = await getOrCreateJudgingConfig();

    if (current.phase === "NOT_STARTED" || current.phase === "ENDED") {
      return {
        success: false,
        error: `Cannot pause judging while in phase ${current.phase}`,
      };
    }
    if (current.isPaused) {
      return { success: false, error: "Judging is already paused" };
    }

    const [updated] = await db
      .update(judgingConfigTable)
      .set({ isPaused: true })
      .where(eq(judgingConfigTable.id, "singleton"))
      .returning();

    await logAuditEvent({
      type: current.isRehearsal ? "judging_rehearsal" : "judging",
      action: "PAUSE_JUDGING",
      actorId: session?.session.userId,
      targetType: "config",
      targetId: "singleton",
      summary: "Paused judging",
    });

    revalidatePath("/admin/judging");
    revalidatePath("/judging");
    return { success: true, config: updated };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Failed to pause judging"),
    };
  }
}

export async function resumeJudging(): Promise<
  AdminActionResult<{ config: JudgingConfigSelect }>
> {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["manage"] });

  try {
    const current = await getOrCreateJudgingConfig();

    if (current.phase === "NOT_STARTED" || current.phase === "ENDED") {
      return {
        success: false,
        error: `Cannot resume judging while in phase ${current.phase}`,
      };
    }
    if (!current.isPaused) {
      return { success: false, error: "Judging is not paused" };
    }

    const [updated] = await db
      .update(judgingConfigTable)
      .set({ isPaused: false })
      .where(eq(judgingConfigTable.id, "singleton"))
      .returning();

    await logAuditEvent({
      type: current.isRehearsal ? "judging_rehearsal" : "judging",
      action: "RESUME_JUDGING",
      actorId: session?.session.userId,
      targetType: "config",
      targetId: "singleton",
      summary: "Resumed judging",
    });

    revalidatePath("/admin/judging");
    revalidatePath("/judging");
    return { success: true, config: updated };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Failed to resume judging"),
    };
  }
}

export async function transitionJudgingPhase(
  input: TransitionJudgingPhaseInput,
): Promise<AdminActionResult<{ config: JudgingConfigSelect }>> {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["manage"] });

  try {
    const parsed = transitionJudgingPhaseInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message ?? "Invalid judging phase",
      };
    }
    const { phase } = parsed.data;
    const current = await getOrCreateJudgingConfig();

    if (current.phase === phase) {
      return {
        success: false,
        error: `Judging is already in phase ${phase}`,
      };
    }
    if (current.phase === "ENDED" && phase !== "FINALS") {
      return {
        success: false,
        error: "Judging has ended and can only return to Finals",
      };
    }
    if (
      current.phase === "NOT_STARTED" &&
      phase !== "CHECK_IN" &&
      phase !== "MAIN_EXPO"
    ) {
      return {
        success: false,
        error:
          "Open Check-In or start Main Expo before moving to a later phase",
      };
    }

    const now = new Date();
    const isStarting = current.phase === "NOT_STARTED";
    const isFinals = phase === "FINALS";
    const isEnding = phase === "ENDED";

    const updated = await db.transaction(async (tx) => {
      const [configRow] = await tx
        .insert(judgingConfigTable)
        .values({
          id: "singleton",
          phase,
          isPaused:
            isStarting || isFinals || isEnding ? false : current.isPaused,
          startedAt: isStarting ? now : (current.startedAt ?? now),
          phaseStartedAt: now,
          endedAt: isEnding ? now : null,
        })
        .onConflictDoUpdate({
          target: judgingConfigTable.id,
          set: {
            phase,
            phaseStartedAt: now,
            ...(isStarting
              ? { isPaused: false, startedAt: now, endedAt: null }
              : {}),
            ...(isFinals ? { isPaused: false, endedAt: null } : {}),
            ...(isEnding ? { isPaused: false, endedAt: now } : {}),
          },
        })
        .returning();

      // Clear active project locks when entering Finals or Ending judging.
      if (isFinals || isEnding) {
        await tx
          .update(projectTable)
          .set({
            currentJudgeId: null,
            judgeLockExpiresAt: null,
          })
          .where(eq(projectTable.isDemo, current.isRehearsal));
      }

      // Leaving Finals for an earlier phase invalidates Finals visits and Track/Challenge results so finalists can be recalculated.
      if (current.phase === "FINALS" && !isEnding) {
        const scopedProjects = await tx
          .select({ id: projectTable.id })
          .from(projectTable)
          .where(eq(projectTable.isDemo, current.isRehearsal));
        const scopedProjectIds = scopedProjects.map((p) => p.id);

        if (scopedProjectIds.length > 0) {
          await tx
            .delete(projectVisitTable)
            .where(
              and(
                eq(projectVisitTable.type, "FINALS"),
                inArray(projectVisitTable.currentProjectId, scopedProjectIds),
              ),
            );
          await tx
            .update(projectTable)
            .set({
              currentJudgeId: null,
              judgeLockExpiresAt: null,
            })
            .where(inArray(projectTable.id, scopedProjectIds));
        }

        await tx
          .delete(judgingResultTable)
          .where(
            and(
              eq(judgingResultTable.isDemo, current.isRehearsal),
              inArray(judgingResultTable.type, ["TRACK", "CHALLENGE"]),
            ),
          );
      }

      return configRow;
    });

    await logAuditEvent({
      type: current.isRehearsal ? "judging_rehearsal" : "judging",
      action: "TRANSITION_PHASE",
      actorId: session?.session.userId,
      targetType: "config",
      targetId: "singleton",
      summary: `Transitioned judging phase from ${current.phase} to ${phase}`,
      metadata: { from: current.phase, to: phase },
    });

    revalidatePath("/admin/judging");
    revalidatePath("/judging");
    revalidatePath("/judging/checkin");
    return { success: true, config: updated };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Failed to transition judging phase"),
    };
  }
}
