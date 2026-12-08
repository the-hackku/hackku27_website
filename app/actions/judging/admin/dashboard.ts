"use server";

import { asc, desc, eq } from "drizzle-orm";
import { headers } from "next/headers";
import {
  computeRoomAndChallengeAnalysis,
  EXPECTED_VISITS_PER_JUDGE,
  getOrCreateJudgingConfig,
  MIN_VIEWS_FLOOR,
  SPONSOR_TEAMS_PER_REP,
  TARGET_MAX_PROJECTS_PER_JUDGE,
  TRACKS,
} from "@/app/actions/judging/admin/analysis";
import {
  auditLog as auditLogTable,
  challenge as challengeTable,
  type EventTrack,
  judgePodium as judgePodiumTable,
  judgingResult as judgingResultTable,
  projectVisit as projectVisitTable,
  user as userTable,
} from "@/db/schema";
import { auth, hasPermissions } from "@/lib/auth/auth";
import { roles } from "@/lib/auth/permissions";
import { db } from "@/lib/db";

export async function getJudgingAdminDashboardData() {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["view"] });

  const userId = session?.session.userId;
  const config = await getOrCreateJudgingConfig();
  const { isRehearsal } = config;
  const auditLogType = isRehearsal ? "judging_rehearsal" : "judging";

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

  // Run statistical track ranking + challenge BLUP analysis ONCE over the shared snapshot.
  const completedTrackVisits = scopedVisitRows.filter(
    (v) => v.type === "TRACK" && v.status === "COMPLETED",
  );
  const challengeTrackVisits = scopedVisitRows.filter(
    (v) =>
      v.type === "TRACK" &&
      (v.status === "COMPLETED" || v.status === "LOCK_EXPIRED"),
  );
  const analysis = await computeRoomAndChallengeAnalysis(config.phase, {
    allProjects: projectRows,
    allChallenges: challengeRows,
    completedTrackVisits,
    challengeTrackVisits,
    allPodiums: scopedPodiumRows,
  });
  const attachJudgeTelemetry =
    config.phase !== "NOT_STARTED" && config.phase !== "CHECK_IN";

  // 1. Status & summary
  let activeLocks = 0;
  let absentProjects = 0;
  let disqualifiedProjects = 0;
  for (const p of projectRows) {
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

  for (const v of scopedVisitRows) {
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
  const judgeByUserId = new Map<string, (typeof judgeRows)[number]>();
  let presentJudgesCount = 0;
  let lockedPodiumsCount = 0;
  let panelsCount = 0;

  for (const j of scopedJudgeRows) {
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
      type: (typeof flagRows)[number]["type"];
      reason: string | null;
      judgeName: string;
      createdAt: Date;
    }>
  >();
  for (const flag of scopedFlagRows) {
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

  const finalsVisitsCount = scopedVisitRows.filter(
    (v) => v.type === "FINALS",
  ).length;
  // Failed judge visits: track visits where the lock expired without recording a comparison (excluding a judge's first project).
  const failedJudgeVisitsCount = scopedVisitRows.filter(
    (v) =>
      v.type === "TRACK" &&
      v.status === "LOCK_EXPIRED" &&
      v.previousProjectId !== null,
  ).length;

  const status = {
    config,
    summary: {
      totalProjects: projectRows.length,
      activeLocks,
      absentProjects,
      disqualifiedProjects,
      completedVisits: completedVisitsCount,
      busyVisits: busyVisitsCount,
      absentVisits: absentVisitsCount,
      finalsVisits: finalsVisitsCount,
      failedJudgeVisits: failedJudgeVisitsCount,
      flaggedProjects: flagsByProject.size,
      presentJudges: presentJudgesCount,
      lockedPodiums: lockedPodiumsCount,
      panelsCount,
    },
  };

  // 2. Active judges
  const activeJudges = scopedJudgeRows
    .filter((j) => j.isPresent && !j.isPanel)
    .map((judge) => {
      const trackMetrics = analysis.judgeMetricsById.get(judge.id);
      const challengeLeniency = analysis.challengeLeniencyByJudgeId.get(
        judge.id,
      );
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
        completedVisits: completedByJudge.get(judge.id) ?? 0,
        absentReports: absentByJudge.get(judge.id) ?? 0,
        flagCount: flagCountByJudge.get(judge.id) ?? 0,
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

  // 3. All judges (users with judging:participate permission + any existing judgeInfo)
  const judgingRoleNames = new Set(
    Object.entries(roles)
      .filter(
        ([, roleDef]) =>
          roleDef.authorize({ judging: ["participate"] }).success,
      )
      .map(([roleName]) => roleName.toLowerCase()),
  );
  const allJudges = userRows
    .filter(
      (u) =>
        judgingRoleNames.has(u.role.toLowerCase()) || judgeByUserId.has(u.id),
    )
    .map((u) => {
      const judge = judgeByUserId.get(u.id) ?? null;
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
        completedVisits: completedByJudge.get(judge.id) ?? 0,
        absentReports: absentByJudge.get(judge.id) ?? 0,
        flagCount: flagCountByJudge.get(judge.id) ?? 0,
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

  // 4. Capacity warnings
  const activeProjectRows = projectRows.filter((p) => !p.isDisqualified);
  const presentNonPanelJudges = scopedJudgeRows.filter(
    (j) => j.isPresent && !j.isPanel,
  );
  const trackWarnings = TRACKS.map((track) => {
    const projectCount = activeProjectRows.filter(
      (p) => p.track === track,
    ).length;
    const judgeCount = presentNonPanelJudges.filter(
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
  const sponsorWarnings = challengeRows
    .filter((c) => c.isSponsor)
    .map((c) => {
      const entrantCount = activeProjectRows.filter((p) =>
        (p.challengeIds ?? []).includes(c.id),
      ).length;
      const repCount = presentNonPanelJudges.filter(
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
  const capacity = {
    tracks: trackWarnings,
    sponsors: sponsorWarnings,
  };

  // 5. Projects
  const projects = projectRows.map((project) => ({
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
      ? (judgeNameById.get(project.currentJudgeId) ?? "Unknown Judge")
      : null,
    judgeLockExpiresAt: project.judgeLockExpiresAt,
    completedViews: completedByProject.get(project.id) ?? 0,
    absentReports: absentByProject.get(project.id) ?? 0,
    flags: flagsByProject.get(project.id) ?? [],
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  }));

  // 6. Results
  const projectById = new Map(projectRows.map((p) => [p.id, p]));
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
    submittedTrackWinners[track] = resultRows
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
  }

  const submittedChallengeWinners = challengeRows.map((ch) => {
    const match = resultRows.find(
      (r) =>
        (ch.isSponsor ? r.type === "SPONSOR" : r.type === "CHALLENGE") &&
        r.challengeId === ch.id &&
        r.rank === 1,
    );
    const proj = match ? projectById.get(match.projectId) : null;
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

  const results = {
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

  // 7. Finals panels
  const userById = new Map(userRows.map((u) => [u.id, u]));
  const panels = scopedJudgeRows
    .filter((j) => j.isPanel)
    .map((panel) => ({
      id: panel.id,
      panelType: panel.panelType,
      track: panel.track,
      panelChallenge: panel.panelChallenge,
      isPresent: panel.isPresent,
      currentlyJudgingProject: panel.currentlyJudgingProject,
      leaderUserId: panel.panelUserIds[0] ?? null,
      members: panel.panelUserIds.map((id, index) => ({
        id,
        name: userById.get(id)?.name ?? "Unknown User",
        email: userById.get(id)?.email ?? null,
        isLeader: index === 0,
      })),
    }));

  // 8. Panel options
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
  for (const judge of judgeRows) {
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
  for (const user of userRows) {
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
    challenges: challengeRows
      .filter((c) => !c.isSponsor)
      .map((c) => ({
        id: c.id,
        name: c.name,
        description: c.description,
      })),
  };

  // 9. Challenges
  const challenges = challengeRows.map((challenge) => {
    const entrantCount = activeProjectRows.filter((p) =>
      (p.challengeIds ?? []).includes(challenge.id),
    ).length;
    const assignedSponsorJudges = judgeRows.filter(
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

  const auditLogs = auditLogRows.map((log) => ({
    id: log.id,
    type: log.type,
    action: log.action,
    actorId: log.actorId,
    actorName: log.actorId
      ? (userById.get(log.actorId)?.name ?? "Unknown User")
      : "System",
    actorEmail: log.actorId ? (userById.get(log.actorId)?.email ?? null) : null,
    targetType: log.targetType,
    targetId: log.targetId,
    summary: log.summary,
    createdAt: log.createdAt,
  }));

  const rehearsalCandidates = isRehearsal
    ? userRows
        .filter((u) => !judgeByUserId.has(u.id))
        .map((u) => ({
          id: u.id,
          name: u.name,
          email: u.email,
          role: u.role,
        }))
    : [];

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
    permissions: {
      canManageJudging: managePerm.success,
      canDisqualifyProjects: disqualifyPerm.success,
    },
  };
}
