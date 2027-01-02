"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import {
  judgeInfo as judgeInfoTable,
  judgePodium as judgePodiumTable,
  projectVisit as projectVisitTable,
} from "@/db/schema";
import { db } from "@/lib/db";
import { getValidationErrorMap } from "@/lib/i18n-validation";
import { fitTrackRanking, type TrackComparison } from "@/lib/judging";
import {
  isComparisonRating,
  type UpdateJudgePodiumInput,
  updateJudgePodiumInputSchema,
} from "@/types/schemas/judging";
import { getAuthenticatedJudgingUser, getErrorMessage } from "./judging";

async function computeAndSeedJudgePodium(judgeId: string) {
  const completedVisits = await db.query.projectVisit.findMany({
    where: {
      judgeId,
      status: "COMPLETED",
      type: "TRACK",
    },
    orderBy: {
      createdAt: "asc",
    },
    with: {
      currentProject: {
        columns: {
          id: true,
          name: true,
          location: true,
        },
      },
    },
  });

  if (completedVisits.length === 0) {
    return [];
  }

  const projectIndexById = new Map<string, number>();
  const projects = completedVisits.map((visit, index) => {
    projectIndexById.set(visit.currentProjectId, index);
    return visit.currentProject;
  });

  let rankedIndices: number[];
  if (projects.length === 1) {
    rankedIndices = [0];
  } else {
    const comparisons: TrackComparison[] = [];
    for (const visit of completedVisits) {
      if (visit.previousProjectId && isComparisonRating(visit.rating)) {
        const currIdx = projectIndexById.get(visit.currentProjectId);
        const prevIdx = projectIndexById.get(visit.previousProjectId);
        if (
          currIdx !== undefined &&
          prevIdx !== undefined &&
          currIdx !== prevIdx
        ) {
          comparisons.push({
            judge: 0,
            projectA: currIdx,
            projectB: prevIdx,
            rating: visit.rating,
          });
        }
      }
    }

    if (comparisons.length === 0) {
      rankedIndices = projects.map((_, index) => index).reverse();
    } else {
      // Fit a single-judge track model over this judge's own comparisons to seed their Top 4.
      const fit = await fitTrackRanking(
        {
          projectCount: projects.length,
          judgeCount: 1,
          comparisons,
          visited: [projects.map((_, index) => index)],
          podium: [[]],
        },
        { isPhase1Snapshot: true },
      );

      rankedIndices = projects
        .map((_, index) => index)
        .sort((a, b) => {
          const diff = fit.theta[b] - fit.theta[a];
          return diff !== 0 ? diff : b - a;
        });
    }
  }

  const topProjects = rankedIndices
    .slice(0, Math.min(4, rankedIndices.length))
    .map((index) => projects[index]);

  const t = await getTranslations("judging");
  const inserted = await db.transaction(async (tx) => {
    // Re-check lock status inside the transaction to prevent racing with submitJudgePodium.
    const currentJudge = await tx.query.judgeInfo.findFirst({
      where: { id: judgeId },
      columns: { isPodiumLocked: true },
    });
    if (currentJudge?.isPodiumLocked) {
      throw new Error(t("podium.lockedCannotRegenerate"));
    }

    await tx
      .delete(judgePodiumTable)
      .where(eq(judgePodiumTable.judgeId, judgeId));

    return tx
      .insert(judgePodiumTable)
      .values(
        topProjects.map((project, index) => ({
          judgeId,
          projectId: project.id,
          rank: index + 1,
        })),
      )
      .returning();
  });

  return inserted
    .sort((a, b) => a.rank - b.rank)
    .map((entry, index) => ({
      ...entry,
      project: topProjects[index],
    }));
}

export async function getJudgePodium() {
  const [{ userId, config }, t] = await Promise.all([
    getAuthenticatedJudgingUser(),
    getTranslations("judging"),
  ]);

  try {
    if (config.phase !== "PODIUM") {
      return {
        success: false as const,
        error: t("common.notInPodium"),
      };
    }

    const judgeInfo = await db.query.judgeInfo.findFirst({
      where: {
        userId,
      },
      with: {
        judgePodiums: {
          orderBy: {
            rank: "asc",
          },
          with: {
            project: {
              columns: {
                id: true,
                name: true,
                location: true,
              },
            },
          },
        },
      },
    });
    if (!judgeInfo) {
      return { success: false as const, error: t("podium.judgeInfoNotFound") };
    }
    return { success: true as const, podium: judgeInfo.judgePodiums };
  } catch (err) {
    return {
      success: false as const,
      error: getErrorMessage(err, t("podium.loadFailed")),
    };
  }
}

export interface PodiumProjectItem {
  id: string;
  name: string;
  location: string | null;
  description: string;
  comment: string | null;
}

export type JudgePodiumWorkspaceData =
  | {
      success: true;
      isSponsor: boolean;
      isPodiumLocked: boolean;
      podiumProjectIds: string[];
      visitedProjects: PodiumProjectItem[];
    }
  | {
      success: false;
      error: string;
    };

export async function getJudgePodiumWorkspaceData(): Promise<JudgePodiumWorkspaceData> {
  const [{ judgeInfo, config }, t] = await Promise.all([
    getAuthenticatedJudgingUser(),
    getTranslations("judging"),
  ]);

  try {
    if (config.phase !== "PODIUM") {
      return {
        success: false,
        error: t("common.notInPodiumShort"),
      };
    }

    if (judgeInfo.track === null) {
      return {
        success: true,
        isSponsor: true,
        isPodiumLocked: false,
        podiumProjectIds: [],
        visitedProjects: [],
      };
    }

    const [completedVisits, existingPodium] = await Promise.all([
      db.query.projectVisit.findMany({
        where: {
          judgeId: judgeInfo.id,
          status: "COMPLETED",
          type: "TRACK",
        },
        orderBy: {
          createdAt: "asc",
        },
        with: {
          currentProject: {
            columns: {
              id: true,
              name: true,
              location: true,
              description: true,
            },
          },
        },
      }),
      db.query.judgePodium.findMany({
        where: {
          judgeId: judgeInfo.id,
        },
        orderBy: {
          rank: "asc",
        },
      }),
    ]);

    const seenProjectIds = new Set<string>();
    const visitedProjects: PodiumProjectItem[] = [];
    for (const visit of completedVisits) {
      const p = visit.currentProject;
      if (!seenProjectIds.has(p.id)) {
        seenProjectIds.add(p.id);
        visitedProjects.push({
          ...p,
          comment: visit.comment,
        });
      }
    }

    let podiumProjectIds = existingPodium.map((entry) => entry.projectId);
    if (
      podiumProjectIds.length === 0 &&
      !judgeInfo.isPodiumLocked &&
      !config.isPaused &&
      visitedProjects.length > 0
    ) {
      const seeded = await computeAndSeedJudgePodium(judgeInfo.id);
      podiumProjectIds = seeded.map((entry) => entry.projectId);
    }

    return {
      success: true,
      isSponsor: false,
      isPodiumLocked: judgeInfo.isPodiumLocked,
      podiumProjectIds,
      visitedProjects,
    };
  } catch (err) {
    return {
      success: false,
      error: getErrorMessage(err, t("podium.loadWorkspaceFailed")),
    };
  }
}

export async function generateJudgePodium() {
  const [{ judgeInfo, config }, t] = await Promise.all([
    getAuthenticatedJudgingUser(),
    getTranslations("judging"),
  ]);

  try {
    if (config.isPaused) {
      return { success: false as const, error: t("common.judgingPaused") };
    }
    if (config.phase !== "PODIUM") {
      return {
        success: false as const,
        error: t("common.notInPodium"),
      };
    }

    if (judgeInfo.track === null) {
      return {
        success: false as const,
        error: t("podium.trackJudgesOnly"),
      };
    }
    if (judgeInfo.isPodiumLocked) {
      return {
        success: false as const,
        error: t("podium.lockedCannotRegenerate"),
      };
    }

    const podium = await computeAndSeedJudgePodium(judgeInfo.id);
    return { success: true as const, podium };
  } catch (err) {
    return {
      success: false as const,
      error: getErrorMessage(err, t("podium.generateFailed")),
    };
  }
}

export async function updateJudgePodium(
  input: UpdateJudgePodiumInput,
): Promise<
  | { success: true; podium: (typeof judgePodiumTable.$inferSelect)[] }
  | { success: false; error: string }
> {
  const [{ judgeInfo, config }, t, validationErrorMap] = await Promise.all([
    getAuthenticatedJudgingUser(),
    getTranslations("judging"),
    getValidationErrorMap(),
  ]);
  const parsed = updateJudgePodiumInputSchema.safeParse(input, {
    error: validationErrorMap,
  });
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? t("podium.invalidSelection"),
    };
  }
  const { projectIds } = parsed.data;

  try {
    if (config.isPaused) {
      return { success: false, error: t("common.judgingPaused") };
    }
    if (config.phase !== "PODIUM") {
      return {
        success: false,
        error: t("common.notInPodium"),
      };
    }

    if (judgeInfo.track === null) {
      return {
        success: false,
        error: t("podium.trackJudgesOnly"),
      };
    }
    if (judgeInfo.isPodiumLocked) {
      return {
        success: false,
        error: t("podium.lockedCannotModify"),
      };
    }

    const completedVisits = await db
      .select({ currentProjectId: projectVisitTable.currentProjectId })
      .from(projectVisitTable)
      .where(
        and(
          eq(projectVisitTable.judgeId, judgeInfo.id),
          eq(projectVisitTable.status, "COMPLETED"),
          eq(projectVisitTable.type, "TRACK"),
        ),
      );

    const visitedProjectIds = new Set(
      completedVisits.map((visit) => visit.currentProjectId),
    );
    // A judge who visited fewer than 4 projects ranks all of them.
    const expectedPodiumSize = Math.min(4, visitedProjectIds.size);

    if (expectedPodiumSize === 0) {
      return {
        success: false,
        error: t("podium.noCompletedVisitsToRank"),
      };
    }
    if (projectIds.length !== expectedPodiumSize) {
      return {
        success: false,
        error: t("podium.exactProjectCount", { count: expectedPodiumSize }),
      };
    }
    for (const projectId of projectIds) {
      if (!visitedProjectIds.has(projectId)) {
        return {
          success: false,
          error: t("podium.onlyCompletedProjects"),
        };
      }
    }

    const updated = await db.transaction(async (tx) => {
      const currentJudge = await tx.query.judgeInfo.findFirst({
        where: { id: judgeInfo.id },
        columns: { isPodiumLocked: true },
      });
      if (currentJudge?.isPodiumLocked) {
        throw new Error(t("podium.lockedCannotModify"));
      }

      await tx
        .delete(judgePodiumTable)
        .where(eq(judgePodiumTable.judgeId, judgeInfo.id));

      return tx
        .insert(judgePodiumTable)
        .values(
          projectIds.map((projectId, index) => ({
            judgeId: judgeInfo.id,
            projectId,
            rank: index + 1,
          })),
        )
        .returning();
    });

    revalidatePath("/judging");
    return { success: true, podium: updated.sort((a, b) => a.rank - b.rank) };
  } catch (err) {
    return {
      success: false,
      error: getErrorMessage(err, t("podium.updateFailed")),
    };
  }
}

export async function submitJudgePodium(
  input?: UpdateJudgePodiumInput,
): Promise<
  { success: true; isPodiumLocked: true } | { success: false; error: string }
> {
  const [{ judgeInfo, config }, t, validationErrorMap] = await Promise.all([
    getAuthenticatedJudgingUser(),
    getTranslations("judging"),
    getValidationErrorMap(),
  ]);

  let providedProjectIds: string[] | null = null;
  if (input !== undefined) {
    const parsed = updateJudgePodiumInputSchema.safeParse(input, {
      error: validationErrorMap,
    });
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message ?? t("podium.invalidRankings"),
      };
    }
    providedProjectIds = parsed.data.projectIds;
  }

  try {
    if (config.isPaused) {
      return { success: false, error: t("common.judgingPaused") };
    }
    if (config.phase !== "PODIUM") {
      return {
        success: false,
        error: t("common.notInPodium"),
      };
    }

    if (judgeInfo.track === null) {
      return {
        success: false,
        error: t("podium.trackJudgesOnly"),
      };
    }
    if (judgeInfo.isPodiumLocked) {
      return { success: false, error: t("podium.alreadyLocked") };
    }

    await db.transaction(async (tx) => {
      const completedVisits = await tx
        .select({ currentProjectId: projectVisitTable.currentProjectId })
        .from(projectVisitTable)
        .where(
          and(
            eq(projectVisitTable.judgeId, judgeInfo.id),
            eq(projectVisitTable.status, "COMPLETED"),
            eq(projectVisitTable.type, "TRACK"),
          ),
        );

      const visitedProjectIds = new Set(
        completedVisits.map((visit) => visit.currentProjectId),
      );
      const expectedPodiumSize = Math.min(4, visitedProjectIds.size);

      if (expectedPodiumSize === 0) {
        throw new Error(t("podium.noCompletedVisitsToSubmit"));
      }

      if (providedProjectIds !== null) {
        if (providedProjectIds.length !== expectedPodiumSize) {
          throw new Error(
            t("podium.exactRankedCountBeforeSubmit", {
              count: expectedPodiumSize,
            }),
          );
        }
        for (const projectId of providedProjectIds) {
          if (!visitedProjectIds.has(projectId)) {
            throw new Error(t("podium.containsUncompletedProject"));
          }
        }

        await tx
          .delete(judgePodiumTable)
          .where(eq(judgePodiumTable.judgeId, judgeInfo.id));
        await tx.insert(judgePodiumTable).values(
          providedProjectIds.map((projectId, index) => ({
            judgeId: judgeInfo.id,
            projectId,
            rank: index + 1,
          })),
        );
      } else {
        const currentPodium = await tx
          .select({
            projectId: judgePodiumTable.projectId,
            rank: judgePodiumTable.rank,
          })
          .from(judgePodiumTable)
          .where(eq(judgePodiumTable.judgeId, judgeInfo.id));

        if (currentPodium.length !== expectedPodiumSize) {
          throw new Error(
            t("podium.exactRankedCountBeforeSubmit", {
              count: expectedPodiumSize,
            }),
          );
        }
        for (const entry of currentPodium) {
          if (!visitedProjectIds.has(entry.projectId)) {
            throw new Error(t("podium.containsUncompletedProject"));
          }
        }
      }

      // Conditionally lock so concurrent submit calls cannot succeed twice.
      const [locked] = await tx
        .update(judgeInfoTable)
        .set({ isPodiumLocked: true })
        .where(
          and(
            eq(judgeInfoTable.id, judgeInfo.id),
            eq(judgeInfoTable.isPodiumLocked, false),
          ),
        )
        .returning({ id: judgeInfoTable.id });

      if (!locked) {
        throw new Error(t("podium.alreadyLocked"));
      }
    });

    revalidatePath("/judging");
    return { success: true, isPodiumLocked: true };
  } catch (err) {
    return {
      success: false,
      error: getErrorMessage(err, t("podium.submitFailed")),
    };
  }
}
