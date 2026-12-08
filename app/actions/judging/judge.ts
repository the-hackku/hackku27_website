"use server";

import { and, desc, eq, isNull, lte, or } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { forbidden, unauthorized } from "next/navigation";
import { judging } from "@/constants";
import {
  judgeInfo as judgeInfoTable,
  projectFlag as projectFlagTable,
  project as projectTable,
  projectVisit as projectVisitTable,
} from "@/db/schema";
import { logAuditEvent } from "@/lib/auditLog";
import { auth } from "@/lib/auth/auth";
import { db } from "@/lib/db";
import {
  type ChallengeRubricInput,
  challengeRubricSchema,
  type FlagProjectInput,
  flagProjectInputSchema,
  type HandleExpiredLockVisitInput,
  handleExpiredLockVisitInputSchema,
  type JudgeProjectInput,
  judgeProjectInputSchema,
  type ProjectIdInput,
  projectIdInputSchema,
} from "@/types/schemas/judging";

export async function getAuthenticatedJudge() {
  // Always bypass the session cookie cache on state-changing judging actions.
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  if (!session) {
    unauthorized();
  }

  const [permResult, judgeInfo, judgingConfig] = await Promise.all([
    auth.api.userHasPermission({
      body: {
        userId: session.session.userId,
        permissions: { judging: ["participate"] },
      },
    }),
    db.query.judgeInfo.findFirst({
      where: {
        userId: session.session.userId,
      },
      with: {
        currentlyJudgingProject: true,
        sponsorAssignment: true,
      },
    }),
    db.query.judgingConfig.findFirst({
      where: { id: "singleton" },
      columns: { isRehearsal: true },
    }),
  ]);

  const isRehearsalDemoJudge =
    Boolean(judgingConfig?.isRehearsal) && Boolean(judgeInfo?.isDemo);

  if (!(permResult.success || isRehearsalDemoJudge)) {
    forbidden();
  }
  if (
    permResult.success &&
    session.session.role === "admin" &&
    !session.session.twoFactorEnabled
  ) {
    throw new Error("Two-factor authentication is required for admin users");
  }
  if (!judgeInfo) {
    throw new Error("Judge info not found");
  }
  return judgeInfo;
}

export async function checkInJudge(): Promise<
  { success: true; isPresent: true } | { success: false; error: string }
> {
  const judgeInfo = await getAuthenticatedJudge();

  try {
    const judgingConfig = await db.query.judgingConfig.findFirst({
      where: {
        id: "singleton",
      },
    });
    if (!judgingConfig || judgingConfig.phase === "NOT_STARTED") {
      return {
        success: false,
        error:
          "Check-in has not opened yet. Please wait for organizers to start Check-In.",
      };
    }

    if (!judgingConfig.isRehearsal) {
      const requestHeaders = await headers();
      const country =
        requestHeaders.get("x-vercel-ip-country")?.trim().toUpperCase() ?? null;
      const isOutsideUS =
        process.env.NODE_ENV === "development"
          ? country !== null && country !== "US"
          : country !== "US";
      if (isOutsideUS) {
        return {
          success: false,
          error:
            "Self check-in is only available in the United States. Please speak with an organizer to be manually checked in.",
        };
      }
    }
    if (judgingConfig.phase === "ENDED") {
      return {
        success: false,
        error: "Judging has already ended.",
      };
    }
    if (judgingConfig.phase !== "CHECK_IN") {
      return {
        success: false,
        error:
          "Judging has already begun, so self check-in is closed. Please speak with an organizer to get checked in.",
      };
    }

    await db
      .update(judgeInfoTable)
      .set({ isPresent: true })
      .where(eq(judgeInfoTable.id, judgeInfo.id));

    revalidatePath("/judging");
    revalidatePath("/judging/checkin");
    return { success: true, isPresent: true };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to check in.",
    };
  }
}

export async function completeSponsorVisit(
  input: ProjectIdInput,
): Promise<{ success: true } | { success: false; error: string }> {
  const judgeInfo = await getAuthenticatedJudge();
  const parsed = projectIdInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid project ID",
    };
  }

  if (!judgeInfo.sponsorAssignmentId) {
    return {
      success: false,
      error: "Judge does not have a sponsor challenge assigned.",
    };
  }

  try {
    const judgingConfig = await db.query.judgingConfig.findFirst({
      where: {
        id: "singleton",
      },
    });
    if (!judgingConfig) {
      return {
        success: false,
        error: "Judging configuration not found, please contact a volunteer.",
      };
    }
    if (judgingConfig.isPaused) {
      return {
        success: false,
        error: "Judging is currently paused.",
      };
    }

    await db.transaction(async (tx) => {
      const [completedVisit] = await tx
        .update(projectVisitTable)
        .set({ status: "COMPLETED" })
        .where(
          and(
            eq(projectVisitTable.currentProjectId, parsed.data.projectId),
            eq(projectVisitTable.judgeId, judgeInfo.id),
            eq(projectVisitTable.status, "BUSY"),
            eq(projectVisitTable.type, "SPONSOR"),
          ),
        )
        .returning({ id: projectVisitTable.id });

      if (!completedVisit) {
        throw new Error("Active sponsor visit not found for this project");
      }

      await tx
        .update(projectTable)
        .set({
          currentJudgeId: null,
          judgeLockExpiresAt: null,
        })
        .where(
          and(
            eq(projectTable.id, parsed.data.projectId),
            eq(projectTable.currentJudgeId, judgeInfo.id),
          ),
        );
    });

    revalidatePath("/judging");
    return { success: true };
  } catch (err) {
    return {
      success: false,
      error:
        err instanceof Error
          ? err.message
          : "Failed to complete sponsor visit.",
    };
  }
}

export async function renewProjectLock(
  input: ProjectIdInput,
): Promise<
  | { success: true; judgeLockExpiresAt: Date | null }
  | { success: false; error: string }
> {
  // Keep full server-side session + permission check with cookie cache bypass.
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  if (!session) {
    unauthorized();
  }

  const parsed = projectIdInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid project ID",
    };
  }
  const { projectId } = parsed.data;

  try {
    const [permResult, judgeInfo, judgingConfig] = await Promise.all([
      auth.api.userHasPermission({
        body: {
          userId: session.session.userId,
          permissions: { judging: ["participate"] },
        },
      }),
      db.query.judgeInfo.findFirst({
        where: { userId: session.session.userId },
        columns: { id: true, isDemo: true },
      }),
      db.query.judgingConfig.findFirst({
        where: {
          id: "singleton",
        },
      }),
    ]);
    const isRehearsalDemoJudge =
      Boolean(judgingConfig?.isRehearsal) && Boolean(judgeInfo?.isDemo);
    if (!(permResult.success || isRehearsalDemoJudge)) {
      forbidden();
    }
    if (!judgeInfo) {
      throw new Error("Judge info not found");
    }
    if (!judgingConfig) {
      return {
        success: false,
        error: "Judging configuration not found, please contact a volunteer",
      };
    }
    if (judgingConfig.isPaused) {
      return { success: false, error: "Judging is currently paused" };
    }
    if (judgingConfig.phase !== "MAIN_EXPO") {
      return {
        success: false,
        error:
          "Judging is not currently in the main expo phase, please contact a volunteer if you believe this is a mistake",
      };
    }

    const judgeLockExpiresAt = await db.transaction(async (tx) => {
      const activeVisit = await tx.query.projectVisit.findFirst({
        where: {
          currentProjectId: projectId,
          judgeId: judgeInfo.id,
          status: "BUSY",
        },
      });
      if (!activeVisit) {
        throw new Error("Active project visit not found");
      }

      const now = new Date();
      const nextExpiry = new Date(now.getTime() + judging.lockDuration);
      const [renewed] = await tx
        .update(projectTable)
        .set({
          currentJudgeId: judgeInfo.id,
          judgeLockExpiresAt: nextExpiry,
        })
        .where(
          and(
            eq(projectTable.id, projectId),
            eq(projectTable.isAbsent, false),
            eq(projectTable.isDisqualified, false),
            or(
              eq(projectTable.currentJudgeId, judgeInfo.id),
              isNull(projectTable.currentJudgeId),
              lte(projectTable.judgeLockExpiresAt, now),
            ),
          ),
        )
        .returning({ judgeLockExpiresAt: projectTable.judgeLockExpiresAt });

      if (!renewed) {
        throw new Error(
          "Could not extend lock: another judge has already been assigned to this table or the project is unavailable.",
        );
      }
      return renewed.judgeLockExpiresAt;
    });

    return { success: true, judgeLockExpiresAt };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to renew lock.",
    };
  }
}

export async function handleExpiredLockVisit(
  input: HandleExpiredLockVisitInput,
): Promise<{ success: true } | { success: false; error: string }> {
  const judgeInfo = await getAuthenticatedJudge();
  const parsed = handleExpiredLockVisitInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid expired visit payload",
    };
  }
  const { projectId, challengeRatings } = parsed.data;

  try {
    const judgingConfig = await db.query.judgingConfig.findFirst({
      where: { id: "singleton" },
    });
    const isRehearsal = judgingConfig?.isRehearsal ?? false;

    await db.transaction(async (tx) => {
      const activeVisit = await tx.query.projectVisit.findFirst({
        where: {
          currentProjectId: projectId,
          judgeId: judgeInfo.id,
          status: "BUSY",
        },
        with: {
          currentProject: {
            columns: {
              id: true,
              name: true,
              challengeIds: true,
              isDemo: true,
            },
          },
        },
      });

      if (!activeVisit) {
        // Visit was already closed/handled; ensure lock isn't stuck on this judge.
        await tx
          .update(projectTable)
          .set({ currentJudgeId: null, judgeLockExpiresAt: null })
          .where(
            and(
              eq(projectTable.id, projectId),
              eq(projectTable.currentJudgeId, judgeInfo.id),
            ),
          );
        return;
      }

      if (activeVisit.type === "SPONSOR") {
        // Sponsor visits don't record comparisons or challenge rubrics.
        await tx
          .update(projectVisitTable)
          .set({ status: "LOCK_EXPIRED" })
          .where(eq(projectVisitTable.id, activeVisit.id));
      } else {
        // Derive previousProjectId from the judge's most recent COMPLETED visit so we know whether this was their first project.
        const [lastCompleted] = await tx
          .select({ currentProjectId: projectVisitTable.currentProjectId })
          .from(projectVisitTable)
          .where(
            and(
              eq(projectVisitTable.judgeId, judgeInfo.id),
              eq(projectVisitTable.type, "TRACK"),
              eq(projectVisitTable.status, "COMPLETED"),
            ),
          )
          .orderBy(desc(projectVisitTable.createdAt))
          .limit(1);

        // Preserve any valid challenge rubrics the judge already filled out, scoped to this project's challenges.
        const allowedChallengeIds = new Set(
          activeVisit.currentProject?.challengeIds ?? [],
        );
        let preservedRubrics: Record<string, ChallengeRubricInput> | null =
          null;
        if (challengeRatings && typeof challengeRatings === "object") {
          const validEntries: Record<string, ChallengeRubricInput> = {};
          let count = 0;
          for (const [cid, val] of Object.entries(challengeRatings)) {
            if (!allowedChallengeIds.has(cid)) {
              continue;
            }
            const res = challengeRubricSchema.safeParse(val);
            if (res.success) {
              validEntries[cid] = res.data;
              count++;
            }
          }
          if (count > 0) {
            preservedRubrics = validEntries;
          }
        }

        await tx
          .update(projectVisitTable)
          .set({
            status: "LOCK_EXPIRED",
            rating: null,
            previousProjectId: lastCompleted?.currentProjectId ?? null,
            challengeRatings: preservedRubrics,
          })
          .where(eq(projectVisitTable.id, activeVisit.id));
      }

      // Only release lock if this judge still holds it so we never evict another judge.
      await tx
        .update(projectTable)
        .set({ currentJudgeId: null, judgeLockExpiresAt: null })
        .where(
          and(
            eq(projectTable.id, projectId),
            eq(projectTable.currentJudgeId, judgeInfo.id),
          ),
        );

      await logAuditEvent(
        {
          type: isRehearsal ? "judging_rehearsal" : "judging",
          action: "LOCK_EXPIRED_VISIT",
          actorId: judgeInfo.userId,
          targetType: "project",
          targetId: projectId,
          summary: `Table lock expired for "${activeVisit.currentProject?.name ?? projectId}" (no comparison recorded)`,
          metadata: {
            projectId,
            visitType: activeVisit.type,
            preservedChallengeCount: challengeRatings
              ? Object.keys(challengeRatings).length
              : 0,
          },
        },
        tx,
      );
    });

    revalidatePath("/judging");
    revalidatePath("/admin/judging");
    return { success: true };
  } catch (err) {
    return {
      success: false,
      error:
        err instanceof Error
          ? err.message
          : "Failed to finalize expired visit.",
    };
  }
}

export async function markProjectAbsent(
  input: ProjectIdInput,
): Promise<
  { success: true; isAbsent: boolean } | { success: false; error: string }
> {
  const judgeInfo = await getAuthenticatedJudge();
  const parsed = projectIdInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid project ID",
    };
  }
  const { projectId } = parsed.data;

  try {
    const judgingConfig = await db.query.judgingConfig.findFirst({
      where: {
        id: "singleton",
      },
    });
    if (!judgingConfig) {
      return {
        success: false,
        error: "Judging configuration not found, please contact a volunteer",
      };
    }
    if (judgingConfig.isPaused) {
      return { success: false, error: "Judging is currently paused" };
    }
    if (judgingConfig.phase !== "MAIN_EXPO") {
      return {
        success: false,
        error:
          "Judging is not currently in the main expo phase, please contact a volunteer if you believe this is a mistake",
      };
    }

    const isAbsent = await db.transaction(async (tx) => {
      const [updatedVisit] = await tx
        .update(projectVisitTable)
        .set({
          status: "ABSENT",
        })
        .where(
          and(
            eq(projectVisitTable.currentProjectId, projectId),
            eq(projectVisitTable.judgeId, judgeInfo.id),
            eq(projectVisitTable.status, "BUSY"),
          ),
        )
        .returning({ id: projectVisitTable.id });

      if (!updatedVisit) {
        throw new Error("Active project visit not found");
      }

      // Two-strike rule: pause routing only after 2 distinct judges report the table absent.
      const absentVisits = await tx
        .select({ judgeId: projectVisitTable.judgeId })
        .from(projectVisitTable)
        .where(
          and(
            eq(projectVisitTable.currentProjectId, projectId),
            eq(projectVisitTable.status, "ABSENT"),
          ),
        );
      const shouldPauseProject =
        new Set(absentVisits.map((visit) => visit.judgeId)).size >= 2;

      // Only clear currentJudgeId if this judge still holds the lock so we never evict another judge.
      const [released] = await tx
        .update(projectTable)
        .set({
          currentJudgeId: null,
          judgeLockExpiresAt: null,
          ...(shouldPauseProject ? { isAbsent: true } : {}),
        })
        .where(
          and(
            eq(projectTable.id, projectId),
            eq(projectTable.currentJudgeId, judgeInfo.id),
          ),
        )
        .returning({ id: projectTable.id });

      // If our lock had already expired, still persist isAbsent when the 2nd strike lands.
      if (!released && shouldPauseProject) {
        await tx
          .update(projectTable)
          .set({ isAbsent: true })
          .where(eq(projectTable.id, projectId));
      }

      return shouldPauseProject;
    });

    revalidatePath("/judging");
    return { success: true, isAbsent };
  } catch (err) {
    return {
      success: false,
      error:
        err instanceof Error ? err.message : "Failed to mark project absent.",
    };
  }
}

export async function flagProject(
  input: FlagProjectInput,
): Promise<
  { success: true; skipped: boolean } | { success: false; error: string }
> {
  const judgeInfo = await getAuthenticatedJudge();
  const parsed = flagProjectInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid flag submission",
    };
  }
  const { projectId, type, reason } = parsed.data;
  const shouldSkipProject =
    type !== "SUSPECTED_CHEATING" && type !== "CHALLENGE_MISMATCH";

  try {
    const judgingConfig = await db.query.judgingConfig.findFirst({
      where: {
        id: "singleton",
      },
    });
    if (!judgingConfig) {
      return {
        success: false,
        error: "Judging configuration not found, please contact a volunteer",
      };
    }
    if (judgingConfig.isPaused) {
      return { success: false, error: "Judging is currently paused" };
    }
    if (judgingConfig.phase !== "MAIN_EXPO") {
      return {
        success: false,
        error:
          "Judging is not currently in the main expo phase, please contact a volunteer if you believe this is a mistake",
      };
    }

    await db.transaction(async (tx) => {
      const activeVisit = await tx.query.projectVisit.findFirst({
        where: {
          currentProjectId: projectId,
          judgeId: judgeInfo.id,
          status: "BUSY",
        },
        columns: { id: true },
      });
      if (!activeVisit) {
        throw new Error("Active project visit not found");
      }

      const trimmedReason = reason?.trim();
      await tx.insert(projectFlagTable).values({
        projectId,
        judgeId: judgeInfo.id,
        type,
        reason:
          trimmedReason && trimmedReason.length > 0 ? trimmedReason : null,
      });

      if (shouldSkipProject) {
        if (type === "ABSENT") {
          await tx
            .update(projectVisitTable)
            .set({ status: "ABSENT" })
            .where(eq(projectVisitTable.id, activeVisit.id));
        } else {
          await tx
            .delete(projectVisitTable)
            .where(eq(projectVisitTable.id, activeVisit.id));
        }

        // Release this judge's table lock without altering project status.
        await tx
          .update(projectTable)
          .set({
            currentJudgeId: null,
            judgeLockExpiresAt: null,
          })
          .where(
            and(
              eq(projectTable.id, projectId),
              eq(projectTable.currentJudgeId, judgeInfo.id),
            ),
          );
      }

      await logAuditEvent(
        {
          type: judgingConfig.isRehearsal ? "judging_rehearsal" : "judging",
          action: "FLAG_PROJECT",
          actorId: judgeInfo.userId,
          targetType: "project",
          targetId: projectId,
          summary: `Flagged project as ${type}${trimmedReason ? `: ${trimmedReason}` : ""}`,
          metadata: {
            type,
            reason: trimmedReason || null,
            skipped: shouldSkipProject,
          },
        },
        tx,
      );
    });

    revalidatePath("/judging");
    revalidatePath("/admin/judging");
    return { success: true, skipped: shouldSkipProject };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to flag project.",
    };
  }
}

export async function judgeProject(
  input: JudgeProjectInput,
): Promise<
  | { success: true; previousProjectId: string | null }
  | { success: false; error: string }
> {
  const judgeInfo = await getAuthenticatedJudge();
  const parsed = judgeProjectInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid evaluation payload",
    };
  }
  const { currentProjectId, rating, comment, challengeRatings } = parsed.data;

  try {
    const judgingConfig = await db.query.judgingConfig.findFirst({
      where: {
        id: "singleton",
      },
    });
    if (!judgingConfig) {
      return {
        success: false,
        error: "Judging configuration not found, please contact a volunteer",
      };
    }
    if (judgingConfig.isPaused) {
      return { success: false, error: "Judging is currently paused" };
    }
    if (judgingConfig.phase !== "MAIN_EXPO") {
      return {
        success: false,
        error:
          "Judging is not currently in the main expo phase, please contact a volunteer if you believe this is a mistake",
      };
    }

    if (judgeInfo.track === null) {
      return {
        success: false,
        error: "Judge does not have a track assigned",
      };
    }

    const previousProjectId = await db.transaction(async (tx) => {
      const currentProject = await tx.query.project.findFirst({
        where: {
          id: currentProjectId,
        },
      });
      if (!currentProject) {
        throw new Error("Current project not found");
      }
      if (currentProject.track !== judgeInfo.track) {
        throw new Error("Judge is not assigned to the current project's track");
      }

      if (challengeRatings) {
        const validChallengeIds = new Set(currentProject.challengeIds ?? []);
        for (const challengeId of Object.keys(challengeRatings)) {
          if (!validChallengeIds.has(challengeId)) {
            throw new Error(
              `Project is not entered in challenge "${challengeId}"`,
            );
          }
        }
      }

      const activeVisit = await tx.query.projectVisit.findFirst({
        where: {
          currentProjectId,
          judgeId: judgeInfo.id,
          status: "BUSY",
          type: "TRACK",
        },
      });
      if (!activeVisit) {
        throw new Error("Active track visit not found for this project");
      }

      /*
       * Derive the comparison baseline on the server from the judge's most recent
       * COMPLETED track visit so absent tables never break the comparison chain.
       */
      const previousVisit = await tx.query.projectVisit.findFirst({
        where: {
          judgeId: judgeInfo.id,
          status: "COMPLETED",
          type: "TRACK",
        },
        orderBy: {
          createdAt: "desc",
        },
      });
      const derivedPreviousProjectId = previousVisit?.currentProjectId ?? null;

      if (derivedPreviousProjectId === null && rating !== null) {
        throw new Error("First judged project cannot have a comparison rating");
      }
      if (derivedPreviousProjectId !== null && rating === null) {
        throw new Error(
          "Comparison rating is required after the first judged project",
        );
      }

      await tx
        .update(projectVisitTable)
        .set({
          status: "COMPLETED",
          previousProjectId: derivedPreviousProjectId,
          rating,
          comment: comment ?? null,
          challengeRatings: challengeRatings ?? null,
        })
        .where(
          and(
            eq(projectVisitTable.id, activeVisit.id),
            eq(projectVisitTable.judgeId, judgeInfo.id),
            eq(projectVisitTable.status, "BUSY"),
          ),
        );

      // Release the table lock in the same transaction so submit + release stay atomic.
      await tx
        .update(projectTable)
        .set({
          currentJudgeId: null,
          judgeLockExpiresAt: null,
        })
        .where(
          and(
            eq(projectTable.id, currentProjectId),
            eq(projectTable.currentJudgeId, judgeInfo.id),
          ),
        );

      return derivedPreviousProjectId;
    });

    revalidatePath("/judging");
    return { success: true, previousProjectId };
  } catch (err) {
    return {
      success: false,
      error:
        err instanceof Error ? err.message : "Failed to submit evaluation.",
    };
  }
}
