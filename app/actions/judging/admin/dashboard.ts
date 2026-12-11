"use server";

import { asc, desc, eq } from "drizzle-orm";
import {
  EXPECTED_VISITS_PER_JUDGE,
  MIN_VIEWS_FLOOR,
  SPONSOR_TEAMS_PER_REP,
  TARGET_MAX_PROJECTS_PER_JUDGE,
  TRACKS,
} from "@/app/actions/judging/admin/adminJudging";
import {
  computeRoomAndChallengeAnalysis,
  type RoomAndChallengeAnalysis,
} from "@/app/actions/judging/admin/analysis";
import {
  formatPanelLabel,
  getOrCreateJudgingConfig,
  getPanelChallengeIds,
  getPanelTracks,
} from "@/app/actions/judging/judging";
import {
  auditLog as auditLogTable,
  challenge as challengeTable,
  type EventTrack,
  type JudgingConfigSelect,
  judgePodium as judgePodiumTable,
  judgingResult as judgingResultTable,
  projectVisit as projectVisitTable,
  user as userTable,
} from "@/db/schema";
import { auth, getAuthorizedSession } from "@/lib/auth/auth";
import { roles } from "@/lib/auth/permissions";
import { db } from "@/lib/db";

const JUDGING_ROLE_NAMES = new Set(
  Object.entries(roles)
    .filter(
      ([, roleDef]) => roleDef.authorize({ judging: ["participate"] }).success,
    )
    .map(([roleName]) => roleName.toLowerCase()),
);

async function fetchDashboardSnapshot(
  userId: string | undefined,
  isRehearsal: boolean,
  auditLogType: "judging" | "judging_rehearsal",
) {
  const [
    projectRows,
    judgeRows,
    visitRows,
    flagRows,
    challengeRows,
    podiumRows,
    resultRows,
    userRows,
    auditLogRows,
    managePerm,
    disqualifyPerm,
  ] = await Promise.all([
    db.query.project.findMany({
      where: { isDemo: isRehearsal },
      orderBy: { location: "asc", name: "asc" },
      with: {
        organization: {
          columns: {
            name: true,
          },
        },
        user: {
          columns: {
            name: true,
            email: true,
          },
        },
      },
    }),
    db.query.judgeInfo.findMany({
      with: {
        user: {
          columns: {
            id: true,
            name: true,
            email: true,
            role: true,
          },
        },
        sponsorAssignment: {
          columns: {
            id: true,
            name: true,
          },
        },
        panelChallenge: {
          columns: {
            id: true,
            name: true,
            isSponsor: true,
          },
        },
        currentlyJudgingProject: {
          columns: {
            id: true,
            name: true,
            location: true,
            judgeLockExpiresAt: true,
          },
        },
      },
    }),
    db.select().from(projectVisitTable),
    db.query.projectFlag.findMany({
      orderBy: { createdAt: "desc" },
    }),
    db
      .select()
      .from(challengeTable)
      .orderBy(asc(challengeTable.isSponsor), asc(challengeTable.name)),
    db.select().from(judgePodiumTable),
    db
      .select()
      .from(judgingResultTable)
      .where(eq(judgingResultTable.isDemo, isRehearsal)),
    db
      .select({
        id: userTable.id,
        name: userTable.name,
        email: userTable.email,
        role: userTable.role,
      })
      .from(userTable)
      .orderBy(asc(userTable.name)),
    db
      .select()
      .from(auditLogTable)
      .where(eq(auditLogTable.type, auditLogType))
      .orderBy(desc(auditLogTable.createdAt))
      .limit(250),
    userId
      ? auth.api.userHasPermission({
          body: { userId, permissions: { judging: ["manage"] } },
        })
      : Promise.resolve({ success: false }),
    userId
      ? auth.api.userHasPermission({
          body: { userId, permissions: { projects: ["disqualify"] } },
        })
      : Promise.resolve({ success: false }),
  ]);

  // Restrict visits, flags, podiums, and panels to the active mode (demo vs real) so zero real data leaks into rehearsal.
  const scopedProjectIds = new Set(projectRows.map((p) => p.id));
  const scopedVisitRows = visitRows.filter((v) =>
    scopedProjectIds.has(v.currentProjectId),
  );
  const scopedFlagRows = flagRows.filter((f) =>
    scopedProjectIds.has(f.projectId),
  );
  const scopedPodiumRows = podiumRows.filter((p) =>
    scopedProjectIds.has(p.projectId),
  );
  const scopedJudgeRows = judgeRows.filter((j) =>
    j.isPanel ? j.isDemo === isRehearsal : true,
  );

  return {
    projectRows,
    judgeRows,
    scopedVisitRows,
    scopedFlagRows,
    challengeRows,
    scopedPodiumRows,
    scopedJudgeRows,
    resultRows,
    userRows,
    auditLogRows,
    permissions: {
      canManageJudging: managePerm.success,
      canDisqualifyProjects: disqualifyPerm.success,
    },
  };
}

type DashboardSnapshot = Awaited<ReturnType<typeof fetchDashboardSnapshot>>;

function buildDashboardIndexes(snapshot: DashboardSnapshot) {
  let activeLocks = 0;
  let absentProjects = 0;
  let disqualifiedProjects = 0;
  for (const p of snapshot.projectRows) {
    if (p.currentJudgeId !== null) {
      activeLocks++;
    }
    if (p.isAbsent) {
      absentProjects++;
    }
    if (p.isDisqualified) {
      disqualifiedProjects++;
    }
  }

  let completedVisitsCount = 0;
  let busyVisitsCount = 0;
  let absentVisitsCount = 0;
  const completedByJudge = new Map<string, number>();
  const absentByJudge = new Map<string, number>();
  const completedByProject = new Map<string, number>();
  const absentByProject = new Map<string, number>();

  for (const v of snapshot.scopedVisitRows) {
    if (v.status === "COMPLETED") {
      completedVisitsCount++;
      completedByJudge.set(
        v.judgeId,
        (completedByJudge.get(v.judgeId) ?? 0) + 1,
      );
      completedByProject.set(
        v.currentProjectId,
        (completedByProject.get(v.currentProjectId) ?? 0) + 1,
      );
    } else if (v.status === "BUSY") {
      busyVisitsCount++;
    } else if (v.status === "ABSENT") {
      absentVisitsCount++;
      absentByJudge.set(v.judgeId, (absentByJudge.get(v.judgeId) ?? 0) + 1);
      absentByProject.set(
        v.currentProjectId,
        (absentByProject.get(v.currentProjectId) ?? 0) + 1,
      );
    }
  }

  const judgeNameById = new Map<string, string>();
  const judgeByUserId = new Map<
    string,
    DashboardSnapshot["judgeRows"][number]
  >();
  let presentJudgesCount = 0;
  let lockedPodiumsCount = 0;
  let panelsCount = 0;

  for (const j of snapshot.scopedJudgeRows) {
    judgeNameById.set(
      j.id,
      j.isPanel ? "Finals Panel" : (j.user?.name ?? "Unknown Judge"),
    );
    if (j.isPanel) {
      panelsCount++;
    } else {
      if (j.userId !== null) {
        judgeByUserId.set(j.userId, j);
      }
      if (j.isPresent) {
        presentJudgesCount++;
      }
      if (j.isPodiumLocked) {
        lockedPodiumsCount++;
      }
    }
  }

  const flagCountByJudge = new Map<string, number>();
  const flagsByProject = new Map<
    string,
    Array<{
      id: string;
      type: DashboardSnapshot["scopedFlagRows"][number]["type"];
      reason: string | null;
      judgeName: string;
      createdAt: Date;
    }>
  >();

  for (const flag of snapshot.scopedFlagRows) {
    flagCountByJudge.set(
      flag.judgeId,
      (flagCountByJudge.get(flag.judgeId) ?? 0) + 1,
    );
    const list = flagsByProject.get(flag.projectId) ?? [];
    list.push({
      id: flag.id,
      type: flag.type,
      reason: flag.reason,
      judgeName: judgeNameById.get(flag.judgeId) ?? "Unknown Judge",
      createdAt: flag.createdAt,
    });
    flagsByProject.set(flag.projectId, list);
  }

  const userById = new Map(snapshot.userRows.map((u) => [u.id, u]));
  const projectById = new Map(snapshot.projectRows.map((p) => [p.id, p]));
  const activeProjectRows = snapshot.projectRows.filter(
    (p) => !p.isDisqualified,
  );
  const presentNonPanelJudges = snapshot.scopedJudgeRows.filter(
    (j) => j.isPresent && !j.isPanel,
  );

  return {
    activeLocks,
    absentProjects,
    disqualifiedProjects,
    completedVisitsCount,
    busyVisitsCount,
    absentVisitsCount,
    presentJudgesCount,
    lockedPodiumsCount,
    panelsCount,
    completedByJudge,
    absentByJudge,
    completedByProject,
    absentByProject,
    judgeNameById,
    judgeByUserId,
    flagCountByJudge,
    flagsByProject,
    userById,
    projectById,
    activeProjectRows,
    presentNonPanelJudges,
  };
}

type DashboardIndexes = ReturnType<typeof buildDashboardIndexes>;

function buildStatusSummary(
  config: JudgingConfigSelect,
  snapshot: DashboardSnapshot,
  indexes: DashboardIndexes,
) {
  const finalsVisitsCount = snapshot.scopedVisitRows.filter(
    (v) => v.type === "FINALS",
  ).length;
  // Failed judge visits: track visits where the lock expired without recording a comparison (excluding a judge's first project).
  const failedJudgeVisitsCount = snapshot.scopedVisitRows.filter(
    (v) =>
      v.type === "TRACK" &&
      v.status === "LOCK_EXPIRED" &&
      v.previousProjectId !== null,
  ).length;

  return {
    config,
    summary: {
      totalProjects: snapshot.projectRows.length,
      activeLocks: indexes.activeLocks,
      absentProjects: indexes.absentProjects,
      disqualifiedProjects: indexes.disqualifiedProjects,
      completedVisits: indexes.completedVisitsCount,
      busyVisits: indexes.busyVisitsCount,
      absentVisits: indexes.absentVisitsCount,
      finalsVisits: finalsVisitsCount,
      failedJudgeVisits: failedJudgeVisitsCount,
      flaggedProjects: indexes.flagsByProject.size,
      presentJudges: indexes.presentJudgesCount,
      lockedPodiums: indexes.lockedPodiumsCount,
      panelsCount: indexes.panelsCount,
    },
  };
}

function buildJudgesData(
  snapshot: DashboardSnapshot,
  indexes: DashboardIndexes,
  analysis: RoomAndChallengeAnalysis,
  attachJudgeTelemetry: boolean,
  isRehearsal: boolean,
) {
  const activeJudges = indexes.presentNonPanelJudges.map((judge) => {
    const trackMetrics = analysis.judgeMetricsById.get(judge.id);
    const challengeLeniency = analysis.challengeLeniencyByJudgeId.get(judge.id);
    return {
      judgeInfoId: judge.id,
      userId: judge.userId,
      name: judge.user?.name ?? "Unknown Judge",
      email: judge.user?.email ?? null,
      track: judge.track,
      sponsorAssignment: judge.sponsorAssignment,
      isPresent: judge.isPresent,
      isPodiumLocked: judge.isPodiumLocked,
      isDemo: judge.isDemo,
      currentlyJudgingProject: judge.currentlyJudgingProject,
      completedVisits: indexes.completedByJudge.get(judge.id) ?? 0,
      absentReports: indexes.absentByJudge.get(judge.id) ?? 0,
      flagCount: indexes.flagCountByJudge.get(judge.id) ?? 0,
      algorithmData: attachJudgeTelemetry
        ? {
            gamma: trackMetrics?.gamma ?? 1,
            tau: trackMetrics?.tau ?? 1.2,
            comparisonCount: trackMetrics?.comparisonCount ?? 0,
            challengeLeniency: challengeLeniency ?? 0,
          }
        : null,
    };
  });

  const allJudges = snapshot.userRows
    .filter(
      (u) =>
        JUDGING_ROLE_NAMES.has(u.role.toLowerCase()) ||
        indexes.judgeByUserId.has(u.id),
    )
    .map((u) => {
      const judge = indexes.judgeByUserId.get(u.id) ?? null;
      if (!judge) {
        return {
          judgeInfoId: null as string | null,
          userId: u.id,
          name: u.name,
          email: u.email,
          role: u.role,
          track: null as EventTrack | null,
          sponsorAssignment: null as { id: string; name: string } | null,
          isPresent: null as boolean | null,
          isPodiumLocked: null as boolean | null,
          isDemo: false,
          currentlyJudgingProject: null as {
            id: string;
            name: string;
            location: string | null;
            judgeLockExpiresAt: Date | null;
          } | null,
          completedVisits: null as number | null,
          absentReports: null as number | null,
          flagCount: null as number | null,
          algorithmData: null as {
            gamma: number;
            tau: number;
            comparisonCount: number;
            challengeLeniency: number;
          } | null,
        };
      }
      const trackMetrics = analysis.judgeMetricsById.get(judge.id);
      const challengeLeniency = analysis.challengeLeniencyByJudgeId.get(
        judge.id,
      );
      return {
        judgeInfoId: judge.id,
        userId: u.id,
        name: u.name,
        email: u.email,
        role: u.role,
        track: judge.track,
        sponsorAssignment: judge.sponsorAssignment,
        isPresent: judge.isPresent,
        isPodiumLocked: judge.isPodiumLocked,
        isDemo: judge.isDemo,
        currentlyJudgingProject: judge.currentlyJudgingProject,
        completedVisits: indexes.completedByJudge.get(judge.id) ?? 0,
        absentReports: indexes.absentByJudge.get(judge.id) ?? 0,
        flagCount: indexes.flagCountByJudge.get(judge.id) ?? 0,
        algorithmData: attachJudgeTelemetry
          ? {
              gamma: trackMetrics?.gamma ?? 1,
              tau: trackMetrics?.tau ?? 1.2,
              comparisonCount: trackMetrics?.comparisonCount ?? 0,
              challengeLeniency: challengeLeniency ?? 0,
            }
          : null,
      };
    });

  const rehearsalCandidates = isRehearsal
    ? snapshot.userRows
        .filter((u) => !indexes.judgeByUserId.has(u.id))
        .map((u) => ({
          id: u.id,
          name: u.name,
          email: u.email,
          role: u.role,
        }))
    : [];

  return { activeJudges, allJudges, rehearsalCandidates };
}

function buildCapacityWarnings(
  snapshot: DashboardSnapshot,
  indexes: DashboardIndexes,
) {
  const trackWarnings = TRACKS.map((track) => {
    const projectCount = indexes.activeProjectRows.filter(
      (p) => p.track === track,
    ).length;
    const judgeCount = indexes.presentNonPanelJudges.filter(
      (j) => j.track === track,
    ).length;
    const minJudgesForFloor = Math.ceil(
      (MIN_VIEWS_FLOOR * projectCount) / EXPECTED_VISITS_PER_JUDGE,
    );
    const targetJudges = Math.ceil(
      projectCount / TARGET_MAX_PROJECTS_PER_JUDGE,
    );
    const projectsPerJudge =
      judgeCount > 0 ? Number((projectCount / judgeCount).toFixed(2)) : null;

    let trackStatus: "OK" | "BELOW_TARGET" | "BELOW_FLOOR" = "OK";
    if (projectCount > 0 && judgeCount < minJudgesForFloor) {
      trackStatus = "BELOW_FLOOR";
    } else if (projectCount > 0 && judgeCount < targetJudges) {
      trackStatus = "BELOW_TARGET";
    }

    return {
      track,
      projectCount,
      judgeCount,
      projectsPerJudge,
      minJudgesForFloor,
      targetJudges,
      status: trackStatus,
    };
  });

  const sponsorWarnings = snapshot.challengeRows
    .filter((c) => c.isSponsor)
    .map((c) => {
      const entrantCount = indexes.activeProjectRows.filter((p) =>
        (p.challengeIds ?? []).includes(c.id),
      ).length;
      const repCount = indexes.presentNonPanelJudges.filter(
        (j) => j.sponsorAssignmentId === c.id,
      ).length;
      const recommendedReps = Math.ceil(entrantCount / SPONSOR_TEAMS_PER_REP);
      return {
        challengeId: c.id,
        challengeName: c.name,
        entrantCount,
        repCount,
        recommendedReps,
        status:
          entrantCount > 0 && repCount < recommendedReps
            ? ("UNDERSTAFFED" as const)
            : ("OK" as const),
      };
    });

  return {
    tracks: trackWarnings,
    sponsors: sponsorWarnings,
  };
}

function buildProjectsData(
  snapshot: DashboardSnapshot,
  indexes: DashboardIndexes,
) {
  return snapshot.projectRows.map((project) => ({
    id: project.id,
    name: project.name,
    description: project.description,
    repoURL: project.repoURL,
    location: project.location,
    track: project.track,
    challengeIds: project.challengeIds ?? [],
    teamName: project.organization?.name ?? null,
    creatorName: project.user?.name ?? null,
    creatorEmail: project.user?.email ?? null,
    isAbsent: project.isAbsent,
    isDisqualified: project.isDisqualified,
    disqualificationReason: project.disqualificationReason,
    isPrioritized: project.isPrioritized,
    priorityVisitsRemaining: project.priorityVisitsRemaining,
    currentJudgeId: project.currentJudgeId,
    currentJudgeName: project.currentJudgeId
      ? (indexes.judgeNameById.get(project.currentJudgeId) ?? "Unknown Judge")
      : null,
    judgeLockExpiresAt: project.judgeLockExpiresAt,
    completedViews: indexes.completedByProject.get(project.id) ?? 0,
    absentReports: indexes.absentByProject.get(project.id) ?? 0,
    flags: indexes.flagsByProject.get(project.id) ?? [],
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  }));
}

function buildResultsData(
  config: JudgingConfigSelect,
  snapshot: DashboardSnapshot,
  indexes: DashboardIndexes,
  analysis: RoomAndChallengeAnalysis,
) {
  const submittedTrackWinners: Record<
    EventTrack,
    Array<{
      rank: number;
      projectId: string;
      projectName: string;
      location: string | null;
    }>
  > = {
    GENERAL: [],
    THEME: [],
  };

  for (const track of TRACKS) {
    submittedTrackWinners[track] = snapshot.resultRows
      .filter((r) => r.type === "TRACK" && r.track === track)
      .sort((a, b) => a.rank - b.rank)
      .map((r) => {
        const proj = indexes.projectById.get(r.projectId);
        return {
          rank: r.rank,
          projectId: r.projectId,
          projectName: proj?.name ?? "Unknown Project",
          location: proj?.location ?? null,
        };
      });
  }

  const submittedChallengeWinners = snapshot.challengeRows.map((ch) => {
    const match = snapshot.resultRows.find(
      (r) =>
        (ch.isSponsor ? r.type === "SPONSOR" : r.type === "CHALLENGE") &&
        r.challengeId === ch.id &&
        r.rank === 1,
    );
    const proj = match ? indexes.projectById.get(match.projectId) : null;
    return {
      challengeId: ch.id,
      challengeName: ch.name,
      isSponsor: ch.isSponsor,
      winner: match
        ? {
            projectId: match.projectId,
            projectName: proj?.name ?? "Unknown Project",
            location: proj?.location ?? null,
          }
        : null,
    };
  });

  return {
    phase: config.phase,
    isPaused: config.isPaused,
    tracks: analysis.tracks,
    challenges: analysis.challenges,
    flaggedEntries: analysis.flaggedEntries,
    submittedWinners: {
      tracks: submittedTrackWinners,
      challenges: submittedChallengeWinners,
    },
  };
}

function buildPanelsAndOptions(
  snapshot: DashboardSnapshot,
  indexes: DashboardIndexes,
) {
  const challengeNameById = new Map(
    snapshot.challengeRows.map((c) => [c.id, c.name]),
  );

  const panels = snapshot.scopedJudgeRows
    .filter((j) => j.isPanel)
    .map((panel) => {
      const tracks = getPanelTracks(panel);
      const challengeIds = getPanelChallengeIds(panel);
      const readySet = new Set(panel.panelReadyUserIds);
      const assignedChallenges = challengeIds.map((id) => ({
        id,
        name: challengeNameById.get(id) ?? "Challenge",
      }));

      return {
        id: panel.id,
        label: formatPanelLabel(tracks, challengeIds, challengeNameById),
        tracks,
        challenges: assignedChallenges,
        isPresent: panel.isPresent,
        currentlyJudgingProject: panel.currentlyJudgingProject,
        readyUserIds: panel.panelReadyUserIds,
        members: panel.panelUserIds.map((id) => ({
          id,
          name: indexes.userById.get(id)?.name ?? "Unknown User",
          email: indexes.userById.get(id)?.email ?? null,
          isReady: readySet.has(id),
        })),
      };
    });

  const candidateMap = new Map<
    string,
    {
      id: string;
      name: string;
      email: string;
      role: string | null;
      isJudge: boolean;
      track: EventTrack | null;
    }
  >();

  for (const judge of snapshot.judgeRows) {
    if (!judge.isPanel && judge.user) {
      candidateMap.set(judge.user.id, {
        id: judge.user.id,
        name: judge.user.name,
        email: judge.user.email,
        role: judge.user.role,
        isJudge: true,
        track: judge.track,
      });
    }
  }
  for (const user of snapshot.userRows) {
    if (user.role !== "hacker" && !candidateMap.has(user.id)) {
      candidateMap.set(user.id, {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        isJudge: false,
        track: null,
      });
    }
  }

  const panelOptions = {
    candidates: Array.from(candidateMap.values()).sort((a, b) => {
      if (a.isJudge !== b.isJudge) {
        return a.isJudge ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    }),
    challenges: snapshot.challengeRows
      .filter((c) => !c.isSponsor)
      .map((c) => ({
        id: c.id,
        name: c.name,
        description: c.description,
      })),
  };

  return { panels, panelOptions };
}

function buildChallengesData(
  snapshot: DashboardSnapshot,
  indexes: DashboardIndexes,
) {
  return snapshot.challengeRows.map((challenge) => {
    const entrantCount = indexes.activeProjectRows.filter((p) =>
      (p.challengeIds ?? []).includes(challenge.id),
    ).length;
    const assignedSponsorJudges = snapshot.judgeRows.filter(
      (j) => !j.isPanel && j.sponsorAssignmentId === challenge.id,
    );
    return {
      id: challenge.id,
      name: challenge.name,
      description: challenge.description,
      isSponsor: challenge.isSponsor,
      entrantCount,
      sponsorJudgeCount: assignedSponsorJudges.length,
      presentSponsorJudgeCount: assignedSponsorJudges.filter((j) => j.isPresent)
        .length,
      createdAt: challenge.createdAt,
    };
  });
}

function buildAuditLogsData(
  snapshot: DashboardSnapshot,
  indexes: DashboardIndexes,
) {
  return snapshot.auditLogRows.map((log) => ({
    id: log.id,
    type: log.type,
    action: log.action,
    actorId: log.actorId,
    actorName: log.actorId
      ? (indexes.userById.get(log.actorId)?.name ?? "Unknown User")
      : "System",
    actorEmail: log.actorId
      ? (indexes.userById.get(log.actorId)?.email ?? null)
      : null,
    targetType: log.targetType,
    targetId: log.targetId,
    summary: log.summary,
    createdAt: log.createdAt,
  }));
}

export async function getJudgingAdminDashboardData() {
  const session = await getAuthorizedSession(
    { skipCache: true },
    { judging: ["view"] },
  );

  const { userId } = session.session;
  const config = await getOrCreateJudgingConfig();
  const { isRehearsal } = config;
  const auditLogType = isRehearsal ? "judging_rehearsal" : "judging";

  const snapshot = await fetchDashboardSnapshot(
    userId,
    isRehearsal,
    auditLogType,
  );

  // Run statistical track ranking + challenge BLUP analysis ONCE over the shared snapshot.
  const completedTrackVisits = snapshot.scopedVisitRows.filter(
    (v) => v.type === "TRACK" && v.status === "COMPLETED",
  );
  const challengeTrackVisits = snapshot.scopedVisitRows.filter(
    (v) =>
      v.type === "TRACK" &&
      (v.status === "COMPLETED" || v.status === "LOCK_EXPIRED"),
  );
  const analysis = await computeRoomAndChallengeAnalysis(config.phase, {
    allProjects: snapshot.projectRows,
    allChallenges: snapshot.challengeRows,
    completedTrackVisits,
    challengeTrackVisits,
    allPodiums: snapshot.scopedPodiumRows,
  });

  const attachJudgeTelemetry =
    config.phase !== "NOT_STARTED" && config.phase !== "CHECK_IN";
  const indexes = buildDashboardIndexes(snapshot);

  const status = buildStatusSummary(config, snapshot, indexes);
  const { activeJudges, allJudges, rehearsalCandidates } = buildJudgesData(
    snapshot,
    indexes,
    analysis,
    attachJudgeTelemetry,
    isRehearsal,
  );
  const capacity = buildCapacityWarnings(snapshot, indexes);
  const projects = buildProjectsData(snapshot, indexes);
  const results = buildResultsData(config, snapshot, indexes, analysis);
  const { panels, panelOptions } = buildPanelsAndOptions(snapshot, indexes);
  const challenges = buildChallengesData(snapshot, indexes);
  const auditLogs = buildAuditLogsData(snapshot, indexes);

  return {
    status,
    activeJudges,
    allJudges,
    rehearsalCandidates,
    capacity,
    projects,
    results,
    panels,
    panelOptions,
    challenges,
    auditLogs,
    permissions: snapshot.permissions,
  };
}
