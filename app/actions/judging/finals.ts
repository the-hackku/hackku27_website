"use server";

import { and, eq, inArray, isNull, lte, or } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { computeRoomAndChallengeAnalysis } from "@/app/actions/judging/admin/analysis";
import {
  advanceFinalsPanelToNextProject,
  deterministicShuffle,
  formatPanelLabel,
  getAuthenticatedJudgingUser,
  getErrorMessage,
  getFinalistIdsForAssignments,
  getPanelChallengeIds,
  getPanelTracks,
} from "@/app/actions/judging/judging";
import { judging } from "@/constants";
import {
  challenge as challengeTable,
  type EventTrack,
  judgeInfo as judgeInfoTable,
  judgingResult as judgingResultTable,
  project as projectTable,
  projectVisit as projectVisitTable,
  user as userTable,
} from "@/db/schema";
import { logAuditEvent } from "@/lib/auditLog";
import { db } from "@/lib/db";
import {
  type FinalsPanelAssignmentDTO,
  type FinalsPanelStateDTO,
  type JudgingProjectDTO,
  toJudgingProjectDTO,
} from "@/types/components/judging";
import {
  type CompleteFinalsVisitInput,
  completeFinalsVisitInputSchema,
  type SetSponsorWinnerInput,
  type SubmitFinalsWinnersInput,
  setSponsorWinnerInputSchema,
  submitFinalsWinnersInputSchema,
  type ToggleFinalsPanelReadyInput,
  toggleFinalsPanelReadyInputSchema,
} from "@/types/schemas/judging";

export async function buildJudgeFinalsPanelStates(
  userId: string,
  isRehearsal: boolean,
  phase:
    | "NOT_STARTED"
    | "CHECK_IN"
    | "MAIN_EXPO"
    | "PODIUM"
    | "FINALS"
    | "ENDED",
): Promise<FinalsPanelStateDTO[]> {
  const allPanels = await db.query.judgeInfo.findMany({
    where: {
      isPanel: true,
      isDemo: isRehearsal,
    },
  });

  const userPanels = allPanels.filter((panel) =>
    panel.panelUserIds.includes(userId),
  );
  if (userPanels.length === 0) {
    return [];
  }

  const allMemberUserIds = Array.from(
    new Set(userPanels.flatMap((panel) => panel.panelUserIds)),
  );
  const userPanelIds = userPanels.map((p) => p.id);

  const [
    analysis,
    panelVisits,
    panelResults,
    memberUsers,
    scopedProjects,
    allChallenges,
  ] = await Promise.all([
    computeRoomAndChallengeAnalysis(phase),
    db
      .select()
      .from(projectVisitTable)
      .where(
        and(
          inArray(projectVisitTable.judgeId, userPanelIds),
          eq(projectVisitTable.type, "FINALS"),
        ),
      ),
    db
      .select()
      .from(judgingResultTable)
      .where(eq(judgingResultTable.isDemo, isRehearsal)),
    allMemberUserIds.length > 0
      ? db
          .select({
            id: userTable.id,
            name: userTable.name,
            email: userTable.email,
          })
          .from(userTable)
          .where(inArray(userTable.id, allMemberUserIds))
      : Promise.resolve([]),
    db.query.project.findMany({
      where: {
        isDemo: isRehearsal,
        isDisqualified: false,
      },
    }),
    db
      .select({ id: challengeTable.id, name: challengeTable.name })
      .from(challengeTable),
  ]);

  const userNameById = new Map(
    memberUsers.map((u) => [u.id, u.name || u.email]),
  );
  const projectById = new Map(scopedProjects.map((p) => [p.id, p]));
  const challengeNameById = new Map(allChallenges.map((c) => [c.id, c.name]));
  const now = new Date();

  return userPanels.map((panel) => {
    const tracks = getPanelTracks(panel);
    const challengeIds = getPanelChallengeIds(panel);
    const visitsForPanel = panelVisits.filter((v) => v.judgeId === panel.id);
    const visitByProjectId = new Map(
      visitsForPanel.map((v) => [v.currentProjectId, v]),
    );

    const assignmentLabelsByProjectId = new Map<string, string[]>();
    const assignments: FinalsPanelAssignmentDTO[] = [];

    for (const track of tracks) {
      const label = track === "GENERAL" ? "General Track" : "Theme Track";
      const trackFinalistIds = analysis.tracks[track].shortlist
        .map((p) => p.projectId)
        .filter((id) => projectById.has(id));

      for (const pid of trackFinalistIds) {
        const list = assignmentLabelsByProjectId.get(pid) ?? [];
        list.push(label);
        assignmentLabelsByProjectId.set(pid, list);
      }

      const submittedWinners = panelResults
        .filter((r) => r.type === "TRACK" && r.track === track)
        .sort((a, b) => a.rank - b.rank)
        .map((r) => {
          const proj = projectById.get(r.projectId);
          return {
            rank: r.rank,
            projectId: r.projectId,
            projectName: proj?.name ?? "Unknown Project",
            location: proj?.location ?? null,
          };
        });

      assignments.push({
        key: `TRACK:${track}`,
        type: "TRACK",
        track,
        challengeId: null,
        label,
        maxPlacements: Math.min(3, trackFinalistIds.length),
        finalistIds: deterministicShuffle(
          `${panel.id}:TRACK:${track}`,
          trackFinalistIds,
          (id) => id,
        ),
        submittedWinners,
      });
    }

    for (const challengeId of challengeIds) {
      const challengeName = challengeNameById.get(challengeId) ?? "Challenge";
      const challengeAnalysis = analysis.challenges.find(
        (c) => c.challengeId === challengeId,
      );
      const challengeFinalistIds = challengeAnalysis
        ? [
            ...challengeAnalysis.rooms.GENERAL.finalists.map(
              (p) => p.projectId,
            ),
            ...challengeAnalysis.rooms.THEME.finalists.map((p) => p.projectId),
          ].filter((id) => projectById.has(id))
        : [];

      for (const pid of challengeFinalistIds) {
        const list = assignmentLabelsByProjectId.get(pid) ?? [];
        list.push(challengeName);
        assignmentLabelsByProjectId.set(pid, list);
      }

      const submittedWinners = panelResults
        .filter((r) => r.type === "CHALLENGE" && r.challengeId === challengeId)
        .sort((a, b) => a.rank - b.rank)
        .map((r) => {
          const proj = projectById.get(r.projectId);
          return {
            rank: r.rank,
            projectId: r.projectId,
            projectName: proj?.name ?? "Unknown Project",
            location: proj?.location ?? null,
          };
        });

      assignments.push({
        key: `CHALLENGE:${challengeId}`,
        type: "CHALLENGE",
        track: null,
        challengeId,
        label: challengeName,
        maxPlacements: challengeFinalistIds.length > 0 ? 1 : 0,
        finalistIds: deterministicShuffle(
          `${panel.id}:CHALLENGE:${challengeId}`,
          challengeFinalistIds,
          (id) => id,
        ),
        submittedWinners,
      });
    }

    const combinedFinalistIds = getFinalistIdsForAssignments(
      tracks,
      challengeIds,
      analysis,
    );

    let currentProject: JudgingProjectDTO | null = null;
    const rawFinalists: FinalsPanelStateDTO["finalists"] = [];

    for (const projectId of combinedFinalistIds) {
      const project = projectById.get(projectId);
      if (!project) {
        continue;
      }
      const visit = visitByProjectId.get(projectId);
      const isActivelyLockedByPanel =
        visit?.status === "BUSY" &&
        project.currentJudgeId === panel.id &&
        (project.judgeLockExpiresAt === null ||
          project.judgeLockExpiresAt > now);

      let visitStatus: "UNVISITED" | "BUSY" | "COMPLETED" | "ABSENT" =
        "UNVISITED";
      if (visit?.status === "COMPLETED") {
        visitStatus = "COMPLETED";
      } else if (visit?.status === "ABSENT") {
        visitStatus = "ABSENT";
      } else if (isActivelyLockedByPanel) {
        visitStatus = "BUSY";
        currentProject = toJudgingProjectDTO(project);
      }

      rawFinalists.push({
        id: project.id,
        name: project.name,
        description: project.description,
        repoURL: project.repoURL,
        location: project.location,
        track: project.track,
        assignmentLabels: assignmentLabelsByProjectId.get(project.id) ?? [],
        visitStatus,
      });
    }

    // Randomly shuffle finalists per panel so order does not reveal expo placement.
    const finalists = deterministicShuffle(panel.id, rawFinalists, (f) => f.id);

    const visitedCount = finalists.filter(
      (f) => f.visitStatus === "COMPLETED" || f.visitStatus === "ABSENT",
    ).length;
    const totalFinalists = finalists.length;
    const allVisited = totalFinalists > 0 && visitedCount >= totalFinalists;

    const readySet = new Set(panel.panelReadyUserIds);
    const members = panel.panelUserIds.map((id) => ({
      id,
      name: userNameById.get(id) ?? "Judge",
      isReady: readySet.has(id),
    }));
    const readyCount = members.filter((m) => m.isReady).length;

    return {
      id: panel.id,
      label: formatPanelLabel(tracks, challengeIds, challengeNameById),
      assignments,
      members,
      isCurrentUserReady: readySet.has(userId),
      readyCount,
      finalists,
      currentProject,
      visitedCount,
      totalFinalists,
      allVisited,
    };
  });
}

export async function getJudgeFinalsState(): Promise<
  | {
      success: true;
      phase: string;
      isPaused: boolean;
      panels: FinalsPanelStateDTO[];
    }
  | { success: false; error: string }
> {
  const { userId, config } = await getAuthenticatedJudgingUser();
  try {
    const panels = await buildJudgeFinalsPanelStates(
      userId,
      config.isRehearsal,
      config.phase,
    );
    return {
      success: true,
      phase: config.phase,
      isPaused: config.isPaused,
      panels,
    };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Failed to load finals panel state"),
    };
  }
}

export async function toggleFinalsPanelReady(
  input: ToggleFinalsPanelReadyInput,
): Promise<
  | {
      success: true;
      advanced: boolean;
      nextProject: JudgingProjectDTO | null;
      completedAll: boolean;
      readyCount: number;
      totalMembers: number;
      message: string;
    }
  | { success: false; error: string }
> {
  const { userId, config } = await getAuthenticatedJudgingUser();
  const parsed = toggleFinalsPanelReadyInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid ready status input",
    };
  }

  if (config.isPaused) {
    return { success: false, error: "Judging is currently paused" };
  }
  if (config.phase !== "FINALS") {
    return {
      success: false,
      error:
        "Panel ready check-offs are only available during the Finals phase",
    };
  }

  const { panelId, ready } = parsed.data;

  try {
    const updateResult = await db.transaction(async (tx) => {
      const [panel] = await tx
        .select()
        .from(judgeInfoTable)
        .where(
          and(
            eq(judgeInfoTable.id, panelId),
            eq(judgeInfoTable.isPanel, true),
            eq(judgeInfoTable.isDemo, config.isRehearsal),
          ),
        )
        .limit(1)
        .for("update");

      if (!panel) {
        return { error: "Finals panel not found" as const };
      }
      if (!panel.panelUserIds.includes(userId)) {
        return { error: "You are not a member of this finals panel" as const };
      }

      const memberSet = new Set(panel.panelUserIds);
      const nextReadySet = new Set(
        panel.panelReadyUserIds.filter((id) => memberSet.has(id)),
      );
      if (ready) {
        nextReadySet.add(userId);
      } else {
        nextReadySet.delete(userId);
      }

      const nextReadyUserIds = Array.from(nextReadySet);
      await tx
        .update(judgeInfoTable)
        .set({ panelReadyUserIds: nextReadyUserIds })
        .where(eq(judgeInfoTable.id, panel.id));

      const allReady =
        panel.panelUserIds.length > 0 &&
        panel.panelUserIds.every((memberId) => nextReadySet.has(memberId));

      return {
        allReady,
        readyCount: nextReadyUserIds.length,
        totalMembers: panel.panelUserIds.length,
      };
    });

    if ("error" in updateResult && updateResult.error) {
      return { success: false, error: updateResult.error };
    }

    if (updateResult.allReady) {
      const [analysis, allChallenges] = await Promise.all([
        computeRoomAndChallengeAnalysis(config.phase),
        db
          .select({ id: challengeTable.id, name: challengeTable.name })
          .from(challengeTable),
      ]);
      const challengeNameById = new Map(
        allChallenges.map((c) => [c.id, c.name]),
      );

      const advanceResult = await advanceFinalsPanelToNextProject({
        panelId,
        actorId: userId,
        config,
        analysis,
        challengeNameById,
        auditAction: "FINALS_START_VISIT",
      });

      if (!advanceResult.success) {
        return advanceResult;
      }

      revalidatePath("/judging");
      revalidatePath("/admin/judging");
      return {
        success: true,
        advanced: true,
        nextProject: advanceResult.nextProject,
        completedAll: advanceResult.completedAll,
        readyCount: 0,
        totalMembers: updateResult.totalMembers,
        message: advanceResult.message,
      };
    }

    revalidatePath("/judging");
    revalidatePath("/admin/judging");
    return {
      success: true,
      advanced: false,
      nextProject: null,
      completedAll: false,
      readyCount: updateResult.readyCount,
      totalMembers: updateResult.totalMembers,
      message: ready
        ? `Marked ready (${updateResult.readyCount}/${updateResult.totalMembers} panel members ready).`
        : "Unmarked ready.",
    };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Failed to update ready status"),
    };
  }
}

export async function completeFinalsVisit(
  input: CompleteFinalsVisitInput,
): Promise<{ success: true } | { success: false; error: string }> {
  const { userId, config } = await getAuthenticatedJudgingUser();
  const parsed = completeFinalsVisitInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid finals visit input",
    };
  }

  if (config.isPaused) {
    return { success: false, error: "Judging is currently paused" };
  }
  if (config.phase !== "FINALS") {
    return {
      success: false,
      error: "Finals visits can only be updated during the Finals phase",
    };
  }

  const { panelId, projectId, status } = parsed.data;

  try {
    const [panel, allChallenges] = await Promise.all([
      db.query.judgeInfo.findFirst({
        where: {
          id: panelId,
          isPanel: true,
          isDemo: config.isRehearsal,
        },
      }),
      db
        .select({ id: challengeTable.id, name: challengeTable.name })
        .from(challengeTable),
    ]);

    if (!panel) {
      return { success: false, error: "Finals panel not found" };
    }
    if (!panel.panelUserIds.includes(userId)) {
      return {
        success: false,
        error: "You are not a member of this finals panel",
      };
    }

    const challengeNameById = new Map(allChallenges.map((c) => [c.id, c.name]));
    const panelLabel = formatPanelLabel(
      getPanelTracks(panel),
      getPanelChallengeIds(panel),
      challengeNameById,
    );

    await db.transaction(async (tx) => {
      const activeVisit = await tx.query.projectVisit.findFirst({
        where: {
          judgeId: panel.id,
          currentProjectId: projectId,
          type: "FINALS",
          status: "BUSY",
        },
        columns: { id: true },
      });

      if (!activeVisit) {
        throw new Error("Active finals visit not found for this project");
      }

      await tx
        .update(projectVisitTable)
        .set({ status })
        .where(eq(projectVisitTable.id, activeVisit.id));

      await tx
        .update(projectTable)
        .set({
          currentJudgeId: null,
          judgeLockExpiresAt: null,
        })
        .where(
          and(
            eq(projectTable.id, projectId),
            eq(projectTable.currentJudgeId, panel.id),
          ),
        );

      await tx
        .update(judgeInfoTable)
        .set({ panelReadyUserIds: [] })
        .where(eq(judgeInfoTable.id, panel.id));

      await logAuditEvent(
        {
          type: config.isRehearsal ? "judging_rehearsal" : "judging",
          action:
            status === "COMPLETED"
              ? "FINALS_COMPLETE_VISIT"
              : "FINALS_ABSENT_VISIT",
          actorId: userId,
          targetType: "project",
          targetId: projectId,
          summary: `${panelLabel} marked finalist visit as ${status}`,
          metadata: { panelId: panel.id, projectId, status },
        },
        tx,
      );
    });

    revalidatePath("/judging");
    revalidatePath("/admin/judging");
    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Failed to update finals visit"),
    };
  }
}

export async function renewFinalsProjectLock(input: {
  panelId: string;
  projectId: string;
}): Promise<
  | { success: true; judgeLockExpiresAt: string }
  | { success: false; error: string }
> {
  const { userId, config } = await getAuthenticatedJudgingUser();
  if (config.phase !== "FINALS" || config.isPaused) {
    return { success: false, error: "Finals not active" };
  }

  try {
    const panel = await db.query.judgeInfo.findFirst({
      where: {
        id: input.panelId,
        isPanel: true,
        isDemo: config.isRehearsal,
      },
      columns: { id: true, panelUserIds: true },
    });
    if (!panel?.panelUserIds.includes(userId)) {
      return { success: false, error: "Not a member of this panel" };
    }

    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + judging.lockDuration);
    const [renewed] = await db
      .update(projectTable)
      .set({
        currentJudgeId: panel.id,
        judgeLockExpiresAt: leaseExpiresAt,
      })
      .where(
        and(
          eq(projectTable.id, input.projectId),
          eq(projectTable.isDisqualified, false),
          or(
            eq(projectTable.currentJudgeId, panel.id),
            isNull(projectTable.currentJudgeId),
            lte(projectTable.judgeLockExpiresAt, now),
          ),
        ),
      )
      .returning({ judgeLockExpiresAt: projectTable.judgeLockExpiresAt });

    if (!renewed?.judgeLockExpiresAt) {
      return {
        success: false,
        error:
          "Could not extend lock: another panel has already claimed this table.",
      };
    }

    return {
      success: true,
      judgeLockExpiresAt: renewed.judgeLockExpiresAt.toISOString(),
    };
  } catch {
    return { success: false, error: "Failed to extend lock" };
  }
}

export async function abandonExpiredFinalsVisit(input: {
  panelId: string;
  projectId: string;
}): Promise<{ success: true } | { success: false; error: string }> {
  const { userId, config } = await getAuthenticatedJudgingUser();
  try {
    const panel = await db.query.judgeInfo.findFirst({
      where: {
        id: input.panelId,
        isPanel: true,
        isDemo: config.isRehearsal,
      },
      columns: { id: true, panelUserIds: true },
    });
    if (!panel?.panelUserIds.includes(userId)) {
      return { success: false, error: "Not a member of this panel" };
    }

    await db.transaction(async (tx) => {
      await tx
        .delete(projectVisitTable)
        .where(
          and(
            eq(projectVisitTable.judgeId, panel.id),
            eq(projectVisitTable.currentProjectId, input.projectId),
            eq(projectVisitTable.type, "FINALS"),
            eq(projectVisitTable.status, "BUSY"),
          ),
        );

      await tx
        .update(projectTable)
        .set({ currentJudgeId: null, judgeLockExpiresAt: null })
        .where(
          and(
            eq(projectTable.id, input.projectId),
            eq(projectTable.currentJudgeId, panel.id),
          ),
        );

      await tx
        .update(judgeInfoTable)
        .set({ panelReadyUserIds: [] })
        .where(eq(judgeInfoTable.id, panel.id));
    });

    revalidatePath("/judging");
    revalidatePath("/admin/judging");
    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Failed to release expired finals visit"),
    };
  }
}

export async function submitFinalsWinners(
  input: SubmitFinalsWinnersInput,
): Promise<{ success: true } | { success: false; error: string }> {
  const { userId, config } = await getAuthenticatedJudgingUser();
  const parsed = submitFinalsWinnersInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid winner submission",
    };
  }

  if (config.isPaused) {
    return { success: false, error: "Judging is currently paused" };
  }
  if (config.phase !== "FINALS") {
    return {
      success: false,
      error: "Finals winners can only be submitted during the Finals phase",
    };
  }

  const { panelId, track, challengeId, projectIds } = parsed.data;

  try {
    const [panel, allChallenges] = await Promise.all([
      db.query.judgeInfo.findFirst({
        where: {
          id: panelId,
          isPanel: true,
          isDemo: config.isRehearsal,
        },
      }),
      db
        .select({ id: challengeTable.id, name: challengeTable.name })
        .from(challengeTable),
    ]);

    if (!panel) {
      return { success: false, error: "Finals panel not found" };
    }
    if (!panel.panelUserIds.includes(userId)) {
      return {
        success: false,
        error: "You are not a member of this finals panel",
      };
    }

    const panelTracks = getPanelTracks(panel);
    const panelChallengeIds = getPanelChallengeIds(panel);

    if (track && !panelTracks.includes(track)) {
      return {
        success: false,
        error: "This panel is not assigned to that track",
      };
    }
    if (challengeId && !panelChallengeIds.includes(challengeId)) {
      return {
        success: false,
        error: "This panel is not assigned to that challenge",
      };
    }

    const [analysis, panelVisits] = await Promise.all([
      computeRoomAndChallengeAnalysis(config.phase),
      db
        .select()
        .from(projectVisitTable)
        .where(
          and(
            eq(projectVisitTable.judgeId, panel.id),
            eq(projectVisitTable.type, "FINALS"),
          ),
        ),
    ]);

    const finalistIds = getFinalistIdsForAssignments(
      track ? [track] : [],
      challengeId ? [challengeId] : [],
      analysis,
    );
    if (finalistIds.length === 0) {
      return {
        success: false,
        error: "No finalists found for this assignment",
      };
    }

    const visitedIds = new Set(
      panelVisits
        .filter((v) => v.status === "COMPLETED" || v.status === "ABSENT")
        .map((v) => v.currentProjectId),
    );
    const unvisitedCount = finalistIds.filter(
      (id) => !visitedIds.has(id),
    ).length;
    if (unvisitedCount > 0) {
      return {
        success: false,
        error: `Visit all finalists for this category before selecting winners (${unvisitedCount} remaining).`,
      };
    }

    const finalistSet = new Set(finalistIds);
    for (const pid of projectIds) {
      if (!finalistSet.has(pid)) {
        return {
          success: false,
          error: "Every selected winner must be a finalist for this category",
        };
      }
    }

    const isChallenge = Boolean(challengeId);
    const expectedCount = isChallenge ? 1 : Math.min(3, finalistIds.length);
    if (projectIds.length !== expectedCount) {
      return {
        success: false,
        error: isChallenge
          ? "Select exactly 1 first-place winner for this challenge"
          : `Select ${expectedCount} winner${expectedCount === 1 ? "" : "s"} for this track`,
      };
    }

    const challengeNameById = new Map(allChallenges.map((c) => [c.id, c.name]));
    const categoryLabel = track
      ? track === "GENERAL"
        ? "General Track"
        : "Theme Track"
      : (challengeNameById.get(challengeId ?? "") ?? "Challenge");

    await db.transaction(async (tx) => {
      if (challengeId) {
        await tx
          .delete(judgingResultTable)
          .where(
            and(
              eq(judgingResultTable.type, "CHALLENGE"),
              eq(judgingResultTable.challengeId, challengeId),
              eq(judgingResultTable.isDemo, config.isRehearsal),
            ),
          );

        await tx.insert(judgingResultTable).values({
          type: "CHALLENGE",
          track: null,
          challengeId,
          projectId: projectIds[0],
          rank: 1,
          submittedByUserId: userId,
          isDemo: config.isRehearsal,
        });
      } else if (track) {
        const targetTrack: EventTrack = track;
        await tx
          .delete(judgingResultTable)
          .where(
            and(
              eq(judgingResultTable.type, "TRACK"),
              eq(judgingResultTable.track, targetTrack),
              eq(judgingResultTable.isDemo, config.isRehearsal),
            ),
          );

        await tx.insert(judgingResultTable).values(
          projectIds.map((pid, index) => ({
            type: "TRACK" as const,
            track: targetTrack,
            challengeId: null,
            projectId: pid,
            rank: index + 1,
            submittedByUserId: userId,
            isDemo: config.isRehearsal,
          })),
        );
      }

      await logAuditEvent(
        {
          type: config.isRehearsal ? "judging_rehearsal" : "judging",
          action: "SUBMIT_FINALS_WINNERS",
          actorId: userId,
          targetType: "panel",
          targetId: panel.id,
          summary: `Submitted ${projectIds.length} winner${projectIds.length === 1 ? "" : "s"} for ${categoryLabel}`,
          metadata: { panelId: panel.id, track, challengeId, projectIds },
        },
        tx,
      );
    });

    revalidatePath("/judging");
    revalidatePath("/admin/judging");
    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Failed to submit finals winners"),
    };
  }
}

export async function setSponsorWinner(
  input: SetSponsorWinnerInput,
): Promise<{ success: true } | { success: false; error: string }> {
  const { userId, judgeInfo, config } = await getAuthenticatedJudgingUser();
  const parsed = setSponsorWinnerInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid project selection",
    };
  }

  if (config.isPaused) {
    return { success: false, error: "Judging is currently paused" };
  }
  if (config.phase !== "PODIUM" && config.phase !== "FINALS") {
    return {
      success: false,
      error:
        "Sponsor winners can only be set during the Podium or Finals phases",
    };
  }

  if (!judgeInfo?.sponsorAssignmentId) {
    return {
      success: false,
      error: "You are not assigned to a sponsor challenge",
    };
  }

  const challengeId = judgeInfo.sponsorAssignmentId;
  const challengeName =
    judgeInfo.sponsorAssignment?.name ?? "Sponsor Challenge";

  try {
    const project = await db.query.project.findFirst({
      where: {
        id: parsed.data.projectId,
        isDemo: config.isRehearsal,
        isDisqualified: false,
      },
      columns: {
        id: true,
        name: true,
        challengeIds: true,
      },
    });

    if (!project) {
      return { success: false, error: "Selected project not found" };
    }
    if (!project.challengeIds?.includes(challengeId)) {
      return {
        success: false,
        error: "Selected project is not entered in your sponsor challenge",
      };
    }

    await db.transaction(async (tx) => {
      await tx
        .delete(judgingResultTable)
        .where(
          and(
            eq(judgingResultTable.type, "SPONSOR"),
            eq(judgingResultTable.challengeId, challengeId),
            eq(judgingResultTable.isDemo, config.isRehearsal),
          ),
        );

      await tx.insert(judgingResultTable).values({
        type: "SPONSOR",
        track: null,
        challengeId,
        projectId: project.id,
        rank: 1,
        submittedByUserId: userId,
        isDemo: config.isRehearsal,
      });

      await logAuditEvent(
        {
          type: config.isRehearsal ? "judging_rehearsal" : "judging",
          action: "SET_SPONSOR_WINNER",
          actorId: userId,
          targetType: "challenge",
          targetId: challengeId,
          summary: `Set "${project.name}" as winner for ${challengeName}`,
          metadata: { challengeId, projectId: project.id },
        },
        tx,
      );
    });

    revalidatePath("/judging");
    revalidatePath("/admin/judging");
    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Failed to save sponsor winner"),
    };
  }
}
