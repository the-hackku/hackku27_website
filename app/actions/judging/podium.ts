"use server";

import { and, eq } from "drizzle-orm";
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

export async function getJudgePodium() {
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

export async function generateJudgePodium() {
  const judgeInfo = await getAuthenticatedJudge();

  if (judgeInfo.track === null) {
    throw new Error("Only track judges have a Phase 2 podium");
  }
  if (judgeInfo.isPodiumLocked) {
    throw new Error("Podium is already locked and cannot be regenerated");
  }

  const completedVisits = await db.query.projectVisit.findMany({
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
      where: { id: judgeInfo.id },
      columns: { isPodiumLocked: true },
    });
    if (currentJudge?.isPodiumLocked) {
      throw new Error("Podium is already locked and cannot be regenerated");
    }

    await tx
      .delete(judgePodiumTable)
      .where(eq(judgePodiumTable.judgeId, judgeInfo.id));

    return tx
      .insert(judgePodiumTable)
      .values(
        topProjects.map((project, index) => ({
          judgeId: judgeInfo.id,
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

export async function updateJudgePodium(input: UpdateJudgePodiumInput) {
  const { projectIds } = updateJudgePodiumInputSchema.parse(input);
  const judgeInfo = await getAuthenticatedJudge();

  if (judgeInfo.track === null) {
    throw new Error("Only track judges have a Phase 2 podium");
  }
  if (judgeInfo.isPodiumLocked) {
    throw new Error("Podium is already locked and cannot be modified");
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
    throw new Error("You have no completed project visits to rank");
  }
  if (projectIds.length !== expectedPodiumSize) {
    throw new Error(
      `Podium must contain exactly ${expectedPodiumSize} project${expectedPodiumSize === 1 ? "" : "s"}`,
    );
  }
  for (const projectId of projectIds) {
    if (!visitedProjectIds.has(projectId)) {
      throw new Error(
        "Podium can only include projects you have completed judging",
      );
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

  return { success: true, podium: updated.sort((a, b) => a.rank - b.rank) };
}

export async function submitJudgePodium() {
  const judgeInfo = await getAuthenticatedJudge();

  if (judgeInfo.track === null) {
    throw new Error("Only track judges have a Phase 2 podium");
  }
  if (judgeInfo.isPodiumLocked) {
    throw new Error("Podium is already locked");
  }

  await db.transaction(async (tx) => {
    const [completedVisits, currentPodium] = await Promise.all([
      tx
        .select({ currentProjectId: projectVisitTable.currentProjectId })
        .from(projectVisitTable)
        .where(
          and(
            eq(projectVisitTable.judgeId, judgeInfo.id),
            eq(projectVisitTable.status, "COMPLETED"),
            eq(projectVisitTable.type, "TRACK"),
          ),
        ),
      tx
        .select({
          projectId: judgePodiumTable.projectId,
          rank: judgePodiumTable.rank,
        })
        .from(judgePodiumTable)
        .where(eq(judgePodiumTable.judgeId, judgeInfo.id)),
    ]);

    const visitedProjectIds = new Set(
      completedVisits.map((visit) => visit.currentProjectId),
    );
    const expectedPodiumSize = Math.min(4, visitedProjectIds.size);

    if (expectedPodiumSize === 0) {
      throw new Error("You have no completed project visits to submit");
    }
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

  return { success: true, isPodiumLocked: true };
}
