"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import {
  judgeInfo as judgeInfoTable,
  judgePodium as judgePodiumTable,
  projectVisit as projectVisitTable,
} from "@/db/schema";
import { auth, hasPermissions } from "@/lib/auth/auth";
import { db } from "@/lib/db";
import { fitTrackRanking, type TrackComparison } from "@/lib/judging";
import {
  isComparisonRating,
  type UpdateJudgePodiumInput,
  updateJudgePodiumInputSchema,
} from "@/types/schemas/judging";
import { getAuthenticatedJudge } from "./judge";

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

  const inserted = await db.transaction(async (tx) => {
    // Re-check lock status inside the transaction to prevent racing with submitJudgePodium.
    const currentJudge = await tx.query.judgeInfo.findFirst({
      where: { id: judgeId },
      columns: { isPodiumLocked: true },
    });
    if (currentJudge?.isPodiumLocked) {
      throw new Error("Podium is already locked and cannot be regenerated");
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
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["participate"] });
  if (!session) {
    throw new Error("Not authenticated");
  }

  const judgingConfig = await db.query.judgingConfig.findFirst({
    where: {
      id: "singleton",
    },
  });
  if (!judgingConfig) {
    throw new Error(
      "Judging configuration not found, please contact a volunteer",
    );
  }
  if (judgingConfig.phase !== "PODIUM") {
    throw new Error(
      "Judging is not currently in the podium phase, please contact a volunteer if you believe this is a mistake",
    );
  }

  const judgeInfo = await db.query.judgeInfo.findFirst({
    where: {
      userId: session.session.userId,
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
    throw new Error("Judge info not found");
  }
  return judgeInfo.judgePodiums;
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
  const judgeInfo = await getAuthenticatedJudge();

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
    if (judgingConfig.phase !== "PODIUM") {
      return {
        success: false,
        error: "Judging is not currently in the podium phase.",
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
      !judgingConfig.isPaused &&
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
      error:
        err instanceof Error
          ? err.message
          : "Failed to load podium workspace data.",
    };
  }
}

export async function generateJudgePodium() {
  const judgeInfo = await getAuthenticatedJudge();

  const judgingConfig = await db.query.judgingConfig.findFirst({
    where: {
      id: "singleton",
    },
  });
  if (!judgingConfig) {
    throw new Error(
      "Judging configuration not found, please contact a volunteer",
    );
  }
  if (judgingConfig.isPaused) {
    throw new Error("Judging is currently paused");
  }
  if (judgingConfig.phase !== "PODIUM") {
    throw new Error(
      "Judging is not currently in the podium phase, please contact a volunteer if you believe this is a mistake",
    );
  }

  if (judgeInfo.track === null) {
    throw new Error("Only track judges have a Phase 2 podium");
  }
  if (judgeInfo.isPodiumLocked) {
    throw new Error("Podium is already locked and cannot be regenerated");
  }

  return computeAndSeedJudgePodium(judgeInfo.id);
}

export async function updateJudgePodium(
  input: UpdateJudgePodiumInput,
): Promise<
  | { success: true; podium: (typeof judgePodiumTable.$inferSelect)[] }
  | { success: false; error: string }
> {
  const judgeInfo = await getAuthenticatedJudge();
  const parsed = updateJudgePodiumInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid podium selection",
    };
  }
  const { projectIds } = parsed.data;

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
    if (judgingConfig.phase !== "PODIUM") {
      return {
        success: false,
        error:
          "Judging is not currently in the podium phase, please contact a volunteer if you believe this is a mistake",
      };
    }

    if (judgeInfo.track === null) {
      return {
        success: false,
        error: "Only track judges have a Phase 2 podium",
      };
    }
    if (judgeInfo.isPodiumLocked) {
      return {
        success: false,
        error: "Podium is already locked and cannot be modified",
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
        error: "You have no completed project visits to rank",
      };
    }
    if (projectIds.length !== expectedPodiumSize) {
      return {
        success: false,
        error: `Podium must contain exactly ${expectedPodiumSize} project${expectedPodiumSize === 1 ? "" : "s"}`,
      };
    }
    for (const projectId of projectIds) {
      if (!visitedProjectIds.has(projectId)) {
        return {
          success: false,
          error: "Podium can only include projects you have completed judging",
        };
      }
    }

    const updated = await db.transaction(async (tx) => {
      const currentJudge = await tx.query.judgeInfo.findFirst({
        where: { id: judgeInfo.id },
        columns: { isPodiumLocked: true },
      });
      if (currentJudge?.isPodiumLocked) {
        throw new Error("Podium is already locked and cannot be modified");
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
      error: err instanceof Error ? err.message : "Failed to update podium.",
    };
  }
}

export async function submitJudgePodium(
  input?: UpdateJudgePodiumInput,
): Promise<
  { success: true; isPodiumLocked: true } | { success: false; error: string }
> {
  const judgeInfo = await getAuthenticatedJudge();

  let providedProjectIds: string[] | null = null;
  if (input !== undefined) {
    const parsed = updateJudgePodiumInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message ?? "Invalid podium rankings",
      };
    }
    providedProjectIds = parsed.data.projectIds;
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
        error: "Judging configuration not found, please contact a volunteer",
      };
    }
    if (judgingConfig.isPaused) {
      return { success: false, error: "Judging is currently paused" };
    }
    if (judgingConfig.phase !== "PODIUM") {
      return {
        success: false,
        error:
          "Judging is not currently in the podium phase, please contact a volunteer if you believe this is a mistake",
      };
    }

    if (judgeInfo.track === null) {
      return {
        success: false,
        error: "Only track judges have a Phase 2 podium",
      };
    }
    if (judgeInfo.isPodiumLocked) {
      return { success: false, error: "Podium is already locked" };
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
        throw new Error("You have no completed project visits to submit");
      }

      if (providedProjectIds !== null) {
        if (providedProjectIds.length !== expectedPodiumSize) {
          throw new Error(
            `Podium must have exactly ${expectedPodiumSize} ranked project${expectedPodiumSize === 1 ? "" : "s"} before submitting`,
          );
        }
        for (const projectId of providedProjectIds) {
          if (!visitedProjectIds.has(projectId)) {
            throw new Error(
              "Podium contains a project you have not completed judging",
            );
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
            `Podium must have exactly ${expectedPodiumSize} ranked project${expectedPodiumSize === 1 ? "" : "s"} before submitting`,
          );
        }
        for (const entry of currentPodium) {
          if (!visitedProjectIds.has(entry.projectId)) {
            throw new Error(
              "Podium contains a project you have not completed judging",
            );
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
        throw new Error("Podium is already locked");
      }
    });

    revalidatePath("/judging");
    return { success: true, isPodiumLocked: true };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to submit podium.",
    };
  }
}
