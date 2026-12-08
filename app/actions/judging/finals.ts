"use server";

import { and, eq, inArray, isNull, lte, or } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { forbidden, unauthorized } from "next/navigation";
import {
  computeRoomAndChallengeAnalysis,
  getErrorMessage,
  getOrCreateJudgingConfig,
} from "@/app/actions/judging/admin/analysis";
import { judging } from "@/constants";
import {
  type EventTrack,
  judgingResult as judgingResultTable,
  project as projectTable,
  projectVisit as projectVisitTable,
  user as userTable,
} from "@/db/schema";
import { logAuditEvent } from "@/lib/auditLog";
import { auth } from "@/lib/auth/auth";
import { db } from "@/lib/db";
import {
  type FinalsPanelStateDTO,
  type JudgingProjectDTO,
  toJudgingProjectDTO,
} from "@/types/components/judging";
import {
  type CompleteFinalsVisitInput,
  completeFinalsVisitInputSchema,
  type FinalsPanelIdInput,
  finalsPanelIdInputSchema,
  type SetSponsorWinnerInput,
  type SubmitFinalsWinnersInput,
  setSponsorWinnerInputSchema,
  submitFinalsWinnersInputSchema,
} from "@/types/schemas/judging";

async function getAuthenticatedJudgingUser() {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  if (!session) {
    unauthorized();
  }

  const { userId } = session.session;
  const [permResult, judgeInfo, config] = await Promise.all([
    auth.api.userHasPermission({
      body: {
        userId,
        permissions: { judging: ["participate"] },
      },
    }),
    db.query.judgeInfo.findFirst({
      where: { userId },
      with: {
        sponsorAssignment: true,
      },
    }),
    getOrCreateJudgingConfig(),
  ]);

  const isRehearsalDemoJudge = config.isRehearsal && Boolean(judgeInfo?.isDemo);
  if (!(permResult.success || isRehearsalDemoJudge)) {
    forbidden();
  }

  return { userId, judgeInfo, config };
}

function getPanelLabel(panel: {
  panelType: "GENERAL" | "THEME" | "CHALLENGE" | null;
  panelChallenge: { name: string } | null;
}): string {
  if (panel.panelType === "GENERAL") {
    return "General Track Finals";
  }
  if (panel.panelType === "THEME") {
    return "Theme Track Finals";
  }
  if (panel.panelType === "CHALLENGE" && panel.panelChallenge) {
    return `${panel.panelChallenge.name} Finals`;
  }
  return "Finals Panel";
}

function getFinalistIdsForPanel(
  panel: {
    panelType: "GENERAL" | "THEME" | "CHALLENGE" | null;
    panelChallengeId: string | null;
  },
  analysis: Awaited<ReturnType<typeof computeRoomAndChallengeAnalysis>>,
): string[] {
  if (panel.panelType === "GENERAL") {
    return analysis.tracks.GENERAL.shortlist.map((p) => p.projectId);
  }
  if (panel.panelType === "THEME") {
    return analysis.tracks.THEME.shortlist.map((p) => p.projectId);
  }
  if (panel.panelType === "CHALLENGE" && panel.panelChallengeId) {
    const ch = analysis.challenges.find(
      (c) => c.challengeId === panel.panelChallengeId,
    );
    if (!ch) {
      return [];
    }
    return [
      ...ch.rooms.GENERAL.finalists.map((e) => e.projectId),
      ...ch.rooms.THEME.finalists.map((e) => e.projectId),
    ];
  }
  return [];
}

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
    with: {
      panelChallenge: {
        columns: {
          id: true,
          name: true,
        },
      },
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

  const [analysis, panelVisits, panelResults, memberUsers, scopedProjects] =
    await Promise.all([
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
    ]);

  const userNameById = new Map(
    memberUsers.map((u) => [u.id, u.name || u.email]),
  );
  const projectById = new Map(scopedProjects.map((p) => [p.id, p]));
  const now = new Date();

  return userPanels.map((panel) => {
    const finalistIds = getFinalistIdsForPanel(panel, analysis);
    const visitsForPanel = panelVisits.filter((v) => v.judgeId === panel.id);
    const visitByProjectId = new Map(
      visitsForPanel.map((v) => [v.currentProjectId, v]),
    );

    let currentProject: JudgingProjectDTO | null = null;
    const finalists: FinalsPanelStateDTO["finalists"] = [];

    for (const projectId of finalistIds) {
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

      finalists.push({
        id: project.id,
        name: project.name,
        description: project.description,
        repoURL: project.repoURL,
        location: project.location,
        track: project.track,
        visitStatus,
      });
    }

    const visitedCount = finalists.filter(
      (f) => f.visitStatus === "COMPLETED" || f.visitStatus === "ABSENT",
    ).length;
    const totalFinalists = finalists.length;
    const allVisited = totalFinalists > 0 && visitedCount >= totalFinalists;

    const matchingResults = panelResults
      .filter((r) => {
        if (panel.panelType === "GENERAL" || panel.panelType === "THEME") {
          return r.type === "TRACK" && r.track === panel.panelType;
        }
        if (panel.panelType === "CHALLENGE" && panel.panelChallengeId) {
          return (
            r.type === "CHALLENGE" && r.challengeId === panel.panelChallengeId
          );
        }
        return false;
      })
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

    const leaderUserId = panel.panelUserIds[0] ?? null;
    const maxPlacements =
      panel.panelType === "CHALLENGE" ? 1 : Math.min(3, totalFinalists);

    return {
      id: panel.id,
      label: getPanelLabel(panel),
      panelType: panel.panelType,
      challengeId: panel.panelChallengeId,
      isLeader: leaderUserId === userId,
      leaderName: leaderUserId
        ? (userNameById.get(leaderUserId) ?? "Panel Leader")
        : "Unassigned",
      memberNames: panel.panelUserIds.map(
        (id) => userNameById.get(id) ?? "Judge",
      ),
      finalists,
      currentProject,
      visitedCount,
      totalFinalists,
      allVisited,
      maxPlacements,
      submittedWinners: matchingResults,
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

export async function requestNextFinalsProject(
  input: FinalsPanelIdInput,
): Promise<
  | { success: true; project: JudgingProjectDTO }
  | { success: false; error: string }
> {
  const { userId, config } = await getAuthenticatedJudgingUser();
  const parsed = finalsPanelIdInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid panel ID",
    };
  }

  if (config.isPaused) {
    return { success: false, error: "Judging is currently paused" };
  }
  if (config.phase !== "FINALS") {
    return {
      success: false,
      error: "Finals table routing is only available during the Finals phase",
    };
  }

  try {
    const allPanels = await db.query.judgeInfo.findMany({
      where: {
        isPanel: true,
        isDemo: config.isRehearsal,
      },
      with: {
        panelChallenge: {
          columns: { id: true, name: true },
        },
      },
    });

    const targetPanel = allPanels.find((p) => p.id === parsed.data.panelId);
    if (!targetPanel) {
      return { success: false, error: "Finals panel not found" };
    }
    if (targetPanel.panelUserIds[0] !== userId) {
      return {
        success: false,
        error: "Only the panel leader can request the next finalist table",
      };
    }

    const now = new Date();
    // Prevent a leader of multiple panels from holding locks on two panels at once.
    const ledPanelIds = allPanels
      .filter((p) => p.panelUserIds[0] === userId)
      .map((p) => p.id);

    const activeLedLocks = await db.query.project.findMany({
      where: {
        isDemo: config.isRehearsal,
      },
      columns: {
        id: true,
        name: true,
        currentJudgeId: true,
        judgeLockExpiresAt: true,
      },
    });

    for (const proj of activeLedLocks) {
      if (
        proj.currentJudgeId &&
        ledPanelIds.includes(proj.currentJudgeId) &&
        (proj.judgeLockExpiresAt === null || proj.judgeLockExpiresAt > now)
      ) {
        if (proj.currentJudgeId === targetPanel.id) {
          return {
            success: false,
            error: `This panel already has an active table (${proj.name}). Finish it before requesting another.`,
          };
        }
        const otherPanel = allPanels.find((p) => p.id === proj.currentJudgeId);
        return {
          success: false,
          error: `Finish or release your active table for ${otherPanel ? getPanelLabel(otherPanel) : "your other panel"} before starting a table here.`,
        };
      }
    }

    const [analysis, allFinalsVisits, scopedProjects] = await Promise.all([
      computeRoomAndChallengeAnalysis(config.phase),
      db
        .select()
        .from(projectVisitTable)
        .where(eq(projectVisitTable.type, "FINALS")),
      db.query.project.findMany({
        where: {
          isDemo: config.isRehearsal,
          isDisqualified: false,
        },
      }),
    ]);

    const projectById = new Map(scopedProjects.map((p) => [p.id, p]));
    const targetFinalistIds = getFinalistIdsForPanel(targetPanel, analysis);

    if (targetFinalistIds.length === 0) {
      return {
        success: false,
        error: "No finalists are available for this panel yet.",
      };
    }

    // Completed or absent visits for target panel
    const doneProjectIds = new Set(
      allFinalsVisits
        .filter(
          (v) =>
            v.judgeId === targetPanel.id &&
            (v.status === "COMPLETED" || v.status === "ABSENT"),
        )
        .map((v) => v.currentProjectId),
    );

    const unvisitedIds = targetFinalistIds.filter(
      (id) => !doneProjectIds.has(id) && projectById.has(id),
    );

    if (unvisitedIds.length === 0) {
      return {
        success: false,
        error:
          "All finalists for this panel have been visited! You can now select the winners.",
      };
    }

    // Most-constrained-first heuristic: count how many OTHER panels still need each finalist.
    const demandByProjectId = new Map<string, number>();
    for (const panel of allPanels) {
      const pFinalists = getFinalistIdsForPanel(panel, analysis);
      const pDone = new Set(
        allFinalsVisits
          .filter(
            (v) =>
              v.judgeId === panel.id &&
              (v.status === "COMPLETED" || v.status === "ABSENT"),
          )
          .map((v) => v.currentProjectId),
      );
      for (const pid of pFinalists) {
        if (!pDone.has(pid)) {
          demandByProjectId.set(pid, (demandByProjectId.get(pid) ?? 0) + 1);
        }
      }
    }

    // Filter to currently unlocked candidates and sort by descending demand with random tie-break.
    const candidates = unvisitedIds
      .flatMap((id) => {
        const project = projectById.get(id);
        if (!project) {
          return [];
        }
        return [
          {
            project,
            demand: demandByProjectId.get(id) ?? 1,
            jitter: Math.random(),
          },
        ];
      })
      .filter(({ project }) => {
        const isLocked =
          project.currentJudgeId !== null &&
          (project.judgeLockExpiresAt === null ||
            project.judgeLockExpiresAt > now);
        return !isLocked;
      })
      .sort((a, b) => b.demand - a.demand || b.jitter - a.jitter);

    if (candidates.length === 0) {
      return {
        success: false,
        error:
          "All remaining finalists are currently being visited by other panels. Please try again in a moment.",
      };
    }

    const leaseExpiresAt = new Date(Date.now() + judging.lockDuration);

    for (const { project } of candidates) {
      const acquired = await db.transaction(async (tx) => {
        const [locked] = await tx
          .update(projectTable)
          .set({
            currentJudgeId: targetPanel.id,
            judgeLockExpiresAt: leaseExpiresAt,
          })
          .where(
            and(
              eq(projectTable.id, project.id),
              eq(projectTable.isDisqualified, false),
              or(
                isNull(projectTable.currentJudgeId),
                lte(projectTable.judgeLockExpiresAt, now),
              ),
            ),
          )
          .returning();

        if (!locked) {
          return null;
        }

        // Upsert or insert BUSY FINALS visit (handles expired BUSY visit cleanly).
        const existingVisit = await tx.query.projectVisit.findFirst({
          where: {
            judgeId: targetPanel.id,
            currentProjectId: project.id,
          },
          columns: { id: true },
        });

        if (existingVisit) {
          await tx
            .update(projectVisitTable)
            .set({ status: "BUSY", type: "FINALS" })
            .where(eq(projectVisitTable.id, existingVisit.id));
        } else {
          await tx.insert(projectVisitTable).values({
            judgeId: targetPanel.id,
            currentProjectId: project.id,
            type: "FINALS",
            status: "BUSY",
          });
        }

        await logAuditEvent(
          {
            type: config.isRehearsal ? "judging_rehearsal" : "judging",
            action: "FINALS_START_VISIT",
            actorId: userId,
            targetType: "project",
            targetId: project.id,
            summary: `${getPanelLabel(targetPanel)} started visiting "${project.name}"`,
            metadata: { panelId: targetPanel.id, projectId: project.id },
          },
          tx,
        );

        return locked;
      });

      if (acquired) {
        revalidatePath("/judging");
        revalidatePath("/admin/judging");
        return { success: true, project: toJudgingProjectDTO(acquired) };
      }
    }

    return {
      success: false,
      error:
        "Another panel just claimed that table. Please tap Next Finalist again.",
    };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Failed to request next finalist"),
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
      error: "Finals visits can only be completed during the Finals phase",
    };
  }

  const { panelId, projectId, status } = parsed.data;

  try {
    const panel = await db.query.judgeInfo.findFirst({
      where: {
        id: panelId,
        isPanel: true,
        isDemo: config.isRehearsal,
      },
      with: {
        panelChallenge: { columns: { name: true } },
      },
    });

    if (!panel) {
      return { success: false, error: "Finals panel not found" };
    }
    if (panel.panelUserIds[0] !== userId) {
      return {
        success: false,
        error: "Only the panel leader can complete or release a finalist table",
      };
    }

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
          summary: `${getPanelLabel(panel)} marked finalist visit as ${status}`,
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
    if (!panel || panel.panelUserIds[0] !== userId) {
      return { success: false, error: "Not panel leader" };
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
    if (!panel || panel.panelUserIds[0] !== userId) {
      return { success: false, error: "Not panel leader" };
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

  const { panelId, projectIds } = parsed.data;

  try {
    const panel = await db.query.judgeInfo.findFirst({
      where: {
        id: panelId,
        isPanel: true,
        isDemo: config.isRehearsal,
      },
      with: {
        panelChallenge: { columns: { id: true, name: true } },
      },
    });

    if (!panel) {
      return { success: false, error: "Finals panel not found" };
    }
    if (panel.panelUserIds[0] !== userId) {
      return {
        success: false,
        error: "Only the panel leader can submit winners",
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

    const finalistIds = getFinalistIdsForPanel(panel, analysis);
    if (finalistIds.length === 0) {
      return {
        success: false,
        error: "No finalists found for this panel",
      };
    }

    // Enforce visiting every finalist in-app before picking winners.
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
        error: `Visit all finalists in the app before selecting winners (${unvisitedCount} remaining).`,
      };
    }

    const finalistSet = new Set(finalistIds);
    for (const pid of projectIds) {
      if (!finalistSet.has(pid)) {
        return {
          success: false,
          error: "Every selected winner must be a finalist for this panel",
        };
      }
    }

    const isChallengePanel = panel.panelType === "CHALLENGE";
    const expectedCount = isChallengePanel
      ? 1
      : Math.min(3, finalistIds.length);
    if (projectIds.length !== expectedCount) {
      return {
        success: false,
        error: isChallengePanel
          ? "Select exactly 1 first-place winner for this challenge"
          : `Select ${expectedCount} winner${expectedCount === 1 ? "" : "s"} for this track`,
      };
    }

    await db.transaction(async (tx) => {
      if (isChallengePanel && panel.panelChallengeId) {
        await tx
          .delete(judgingResultTable)
          .where(
            and(
              eq(judgingResultTable.type, "CHALLENGE"),
              eq(judgingResultTable.challengeId, panel.panelChallengeId),
              eq(judgingResultTable.isDemo, config.isRehearsal),
            ),
          );

        await tx.insert(judgingResultTable).values({
          type: "CHALLENGE",
          track: null,
          challengeId: panel.panelChallengeId,
          projectId: projectIds[0],
          rank: 1,
          submittedByUserId: userId,
          isDemo: config.isRehearsal,
        });
      } else if (panel.panelType === "GENERAL" || panel.panelType === "THEME") {
        const track: EventTrack = panel.panelType;
        await tx
          .delete(judgingResultTable)
          .where(
            and(
              eq(judgingResultTable.type, "TRACK"),
              eq(judgingResultTable.track, track),
              eq(judgingResultTable.isDemo, config.isRehearsal),
            ),
          );

        await tx.insert(judgingResultTable).values(
          projectIds.map((pid, index) => ({
            type: "TRACK" as const,
            track,
            challengeId: null,
            projectId: pid,
            rank: index + 1,
            submittedByUserId: userId,
            isDemo: config.isRehearsal,
          })),
        );
      } else {
        throw new Error("Panel has no track or challenge assignment");
      }

      await logAuditEvent(
        {
          type: config.isRehearsal ? "judging_rehearsal" : "judging",
          action: "SUBMIT_FINALS_WINNERS",
          actorId: userId,
          targetType: "panel",
          targetId: panel.id,
          summary: `${getPanelLabel(panel)} submitted ${projectIds.length} winner${projectIds.length === 1 ? "" : "s"}`,
          metadata: { panelId: panel.id, projectIds },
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
