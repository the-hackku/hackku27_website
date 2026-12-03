"use server";

import { and, eq } from "drizzle-orm";
import { headers } from "next/headers";
import constants from "@/constants";
import {
  project as projectTable,
  projectVisit as projectVisitTable,
} from "@/db/schema";
import { auth, hasPermissions } from "@/lib/auth/auth";
import { db } from "@/lib/db";
import {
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
  await hasPermissions(session, { judging: ["participate"] });
  if (!session) {
    throw new Error("Not authenticated");
  }
  const judgeInfo = await db.query.judgeInfo.findFirst({
    where: {
      userId: session.session.userId,
    },
    with: {
      currentlyJudgingProject: true,
      sponsorAssignment: true,
    },
  });
  if (!judgeInfo) {
    throw new Error("Judge info not found");
  }
  return judgeInfo;
}

export async function renewProjectLock(input: ProjectIdInput) {
  const { projectId } = projectIdInputSchema.parse(input);
  const judgeInfo = await getAuthenticatedJudge();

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

    const nextExpiry = new Date(Date.now() + constants.judgeLockDuration);
    const [renewed] = await tx
      .update(projectTable)
      .set({
        judgeLockExpiresAt: nextExpiry,
      })
      .where(
        and(
          eq(projectTable.id, projectId),
          eq(projectTable.currentJudgeId, judgeInfo.id),
          eq(projectTable.isAbsent, false),
        ),
      )
      .returning({ judgeLockExpiresAt: projectTable.judgeLockExpiresAt });

    if (!renewed) {
      throw new Error(
        "Could not renew lock: project is no longer locked by this judge or is absent",
      );
    }
    return renewed.judgeLockExpiresAt;
  });

  return { success: true, judgeLockExpiresAt };
}

export async function markProjectAbsent(input: ProjectIdInput) {
  const { projectId } = projectIdInputSchema.parse(input);
  const judgeInfo = await getAuthenticatedJudge();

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

  return { success: true, isAbsent };
}

export async function judgeProject(input: JudgeProjectInput) {
  const { currentProjectId, rating, comment, challengeRatings } =
    judgeProjectInputSchema.parse(input);
  const judgeInfo = await getAuthenticatedJudge();

  if (judgeInfo.track === null) {
    throw new Error("Judge does not have a track assigned");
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

  return { success: true, previousProjectId };
}
