"use server";

import { and, eq, inArray, ne } from "drizzle-orm";
import { headers } from "next/headers";
import {
  type ChallengeSelect,
  challenge as challengeTable,
  type EventTrack,
  type JudgingConfigSelect,
  type JudgingPhase,
  judgeInfo as judgeInfoTable,
  judgePodium as judgePodiumTable,
  judgingConfig as judgingConfigTable,
  type ProjectSelect,
  project as projectTable,
  projectVisit as projectVisitTable,
  user as userTable,
} from "@/db/schema";
import { auth, hasPermissions } from "@/lib/auth/auth";
import { db } from "@/lib/db";
import {
  type BlupEntrant,
  type BlupObservation,
  computeChallengeBlup,
  computeTrackUncertainty,
  fitTrackRanking,
  type TrackComparison,
  type TrackData,
} from "@/lib/judging";
import {
  type AssignPanelToChallengeInput,
  type AssignPanelToTrackInput,
  assignPanelToChallengeInputSchema,
  assignPanelToTrackInputSchema,
  type ChallengeRubricInput,
  type CreatePanelInput,
  challengeRubricSchema,
  createPanelInputSchema,
  type DisqualifyProjectInput,
  disqualifyProjectInputSchema,
  isComparisonRating,
  type ProjectIdInput,
  projectIdInputSchema,
  type TransitionJudgingPhaseInput,
  transitionJudgingPhaseInputSchema,
} from "@/types/schemas/judging";

const TRACKS: readonly EventTrack[] = ["GENERAL", "THEME"];

const EXPECTED_VISITS_PER_JUDGE = 13;
const MIN_VIEWS_FLOOR = 3;
const TARGET_MAX_PROJECTS_PER_JUDGE = 3.0;
const SPONSOR_TEAMS_PER_REP = 15;

const DEFAULT_JUDGING_CONFIG: Omit<JudgingConfigSelect, "updatedAt"> & {
  updatedAt: Date;
} = {
  id: "singleton",
  phase: "NOT_STARTED",
  isPaused: false,
  startedAt: null,
  phaseStartedAt: null,
  endedAt: null,
  updatedAt: new Date(0),
};

interface TrackProjectResult {
  projectId: string;
  name: string;
  location: string | null;
  track: EventTrack;
  rank: number;
  theta: number;
  topKProbability: number;
  isShortlisted: boolean;
  completedViews: number;
  isAbsent: boolean;
}

interface TrackJudgeMetrics {
  gamma: number;
  tau: number;
  comparisonCount: number;
  completedVisitCount: number;
}

interface TrackAnalysisResult {
  track: EventTrack;
  projectCount: number;
  judgeCount: number;
  comparisonCount: number;
  podiumCount: number;
  beta0: number;
  phi: number;
  capture: number;
  shortlistSize: number;
  projects: TrackProjectResult[];
  shortlist: TrackProjectResult[];
}

interface ChallengeEntrantResult {
  projectId: string;
  name: string;
  location: string | null;
  track: EventTrack;
  rank: number;
  merit: number;
  meanExecution: number;
  observationCount: number;
  zeroIntegrationJudges: number;
  flagged: boolean;
  advanced: boolean;
}

interface ChallengeAnalysisResult {
  challengeId: string;
  name: string;
  description: string | null;
  totalEntrants: number;
  rooms: Record<
    EventTrack,
    {
      advanceCap: number;
      entrants: ChallengeEntrantResult[];
      finalists: ChallengeEntrantResult[];
    }
  >;
}

interface FlaggedChallengeEntry {
  challengeId: string;
  challengeName: string;
  projectId: string;
  projectName: string;
  location: string | null;
  track: EventTrack;
  zeroIntegrationJudges: number;
  observationCount: number;
}

interface RoomAndChallengeAnalysis {
  tracks: Record<EventTrack, TrackAnalysisResult>;
  challenges: ChallengeAnalysisResult[];
  flaggedEntries: FlaggedChallengeEntry[];
  judgeMetricsById: Map<string, TrackJudgeMetrics>;
  challengeLeniencyByJudgeId: Map<string, number>;
}

async function getOrCreateJudgingConfig(): Promise<JudgingConfigSelect> {
  const existing = await db.query.judgingConfig.findFirst({
    where: {
      id: "singleton",
    },
  });
  return existing ?? DEFAULT_JUDGING_CONFIG;
}

function parseChallengeRubricMap(
  raw: unknown,
): Record<string, ChallengeRubricInput> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const parsed: Record<string, ChallengeRubricInput> = {};
  let hasEntry = false;
  for (const [challengeId, value] of Object.entries(raw)) {
    const result = challengeRubricSchema.safeParse(value);
    if (result.success) {
      parsed[challengeId] = result.data;
      hasEntry = true;
    }
  }
  return hasEntry ? parsed : null;
}

/*
 * Runs the room-level track ranking + uncertainty model and the room-pooled
 * challenge BLUP model over all non-disqualified projects in 4 parallel queries.
 */
async function computeRoomAndChallengeAnalysis(
  phase: JudgingPhase,
): Promise<RoomAndChallengeAnalysis> {
  const [allProjects, allChallenges, completedTrackVisits, allPodiums] =
    await Promise.all([
      db.select().from(projectTable),
      db.select().from(challengeTable),
      db
        .select()
        .from(projectVisitTable)
        .where(
          and(
            eq(projectVisitTable.type, "TRACK"),
            eq(projectVisitTable.status, "COMPLETED"),
          ),
        ),
      db.select().from(judgePodiumTable),
    ]);

  const activeProjects = allProjects.filter((p) => !p.isDisqualified);
  const projectById = new Map<string, ProjectSelect>();
  for (const p of activeProjects) {
    projectById.set(p.id, p);
  }

  const hackathonChallenges = allChallenges.filter((c) => !c.isSponsor);
  const challengeById = new Map<string, ChallengeSelect>();
  for (const c of hackathonChallenges) {
    challengeById.set(c.id, c);
  }

  // Count total non-disqualified entrants per challenge across both rooms for the >=25 rule.
  const totalEntrantsByChallenge = new Map<string, number>();
  for (const p of activeProjects) {
    for (const challengeId of p.challengeIds ?? []) {
      if (challengeById.has(challengeId)) {
        totalEntrantsByChallenge.set(
          challengeId,
          (totalEntrantsByChallenge.get(challengeId) ?? 0) + 1,
        );
      }
    }
  }

  const judgeMetricsById = new Map<string, TrackJudgeMetrics>();
  const challengeLeniencyByJudgeId = new Map<string, number>();
  const seed = BigInt(Date.now());
  const isPhase1Snapshot = phase === "MAIN_EXPO";

  const trackResults = {} as Record<EventTrack, TrackAnalysisResult>;
  const thetaByProjectId = new Map<string, number>();

  // Group podium rows by judgeId sorted ascending by rank so Plackett-Luce order is preserved.
  const podiumRowsByJudgeId = new Map<
    string,
    { projectId: string; rank: number }[]
  >();
  for (const row of allPodiums) {
    const list = podiumRowsByJudgeId.get(row.judgeId);
    if (list) {
      list.push({ projectId: row.projectId, rank: row.rank });
    } else {
      podiumRowsByJudgeId.set(row.judgeId, [
        { projectId: row.projectId, rank: row.rank },
      ]);
    }
  }
  for (const list of podiumRowsByJudgeId.values()) {
    list.sort((a, b) => a.rank - b.rank);
  }

  // Fit each track room independently so harsh/generous room baselines never mix.
  for (const track of TRACKS) {
    const roomProjects = activeProjects.filter((p) => p.track === track);
    const roomProjectIndexById = new Map<string, number>();
    for (let i = 0; i < roomProjects.length; i++) {
      roomProjectIndexById.set(roomProjects[i].id, i);
    }

    const completedViewsByProject = new Map<string, number>();
    const roomJudgeIndexById = new Map<string, number>();
    const roomJudgeIdByIdx: string[] = [];
    const visitedByJudgeIdx: number[][] = [];
    const visitedSetByJudgeIdx: Set<number>[] = [];
    const comparisonCountByJudgeIdx: number[] = [];
    const completedVisitCountByJudgeIdx: number[] = [];
    const comparisons: TrackComparison[] = [];

    for (const visit of completedTrackVisits) {
      const currIdx = roomProjectIndexById.get(visit.currentProjectId);
      if (currIdx === undefined) {
        continue;
      }

      completedViewsByProject.set(
        visit.currentProjectId,
        (completedViewsByProject.get(visit.currentProjectId) ?? 0) + 1,
      );

      let jIdx = roomJudgeIndexById.get(visit.judgeId);
      if (jIdx === undefined) {
        jIdx = roomJudgeIndexById.size;
        roomJudgeIndexById.set(visit.judgeId, jIdx);
        roomJudgeIdByIdx.push(visit.judgeId);
        visitedByJudgeIdx.push([]);
        visitedSetByJudgeIdx.push(new Set());
        comparisonCountByJudgeIdx.push(0);
        completedVisitCountByJudgeIdx.push(0);
      }

      completedVisitCountByJudgeIdx[jIdx]++;
      if (!visitedSetByJudgeIdx[jIdx].has(currIdx)) {
        visitedSetByJudgeIdx[jIdx].add(currIdx);
        visitedByJudgeIdx[jIdx].push(currIdx);
      }

      if (visit.previousProjectId && isComparisonRating(visit.rating)) {
        const prevIdx = roomProjectIndexById.get(visit.previousProjectId);
        if (prevIdx !== undefined && prevIdx !== currIdx) {
          comparisons.push({
            judge: jIdx,
            projectA: currIdx,
            projectB: prevIdx,
            rating: visit.rating,
          });
          comparisonCountByJudgeIdx[jIdx]++;
        }
      }
    }

    // Build podium arrays only for judges active in this room and over projects they visited here.
    const podiumByJudgeIdx: number[][] = Array.from(
      { length: roomJudgeIndexById.size },
      () => [],
    );
    let roomPodiumCount = 0;

    for (let jIdx = 0; jIdx < roomJudgeIdByIdx.length; jIdx++) {
      const judgeId = roomJudgeIdByIdx[jIdx];
      const podiumRows = podiumRowsByJudgeId.get(judgeId);
      if (!podiumRows || podiumRows.length === 0) {
        continue;
      }
      const validPodium: number[] = [];
      for (const entry of podiumRows) {
        const pIdx = roomProjectIndexById.get(entry.projectId);
        if (pIdx !== undefined && visitedSetByJudgeIdx[jIdx].has(pIdx)) {
          validPodium.push(pIdx);
        }
      }
      if (validPodium.length > 0) {
        podiumByJudgeIdx[jIdx] = validPodium;
        roomPodiumCount++;
      }
    }

    if (roomProjects.length === 0) {
      trackResults[track] = {
        track,
        projectCount: 0,
        judgeCount: roomJudgeIndexById.size,
        comparisonCount: 0,
        podiumCount: 0,
        beta0: 0,
        phi: 1,
        capture: 0,
        shortlistSize: 0,
        projects: [],
        shortlist: [],
      };
      continue;
    }

    const trackData: TrackData = {
      projectCount: roomProjects.length,
      judgeCount: roomJudgeIndexById.size,
      comparisons,
      visited: visitedByJudgeIdx,
      podium: podiumByJudgeIdx,
    };

    const fit = await fitTrackRanking(trackData, { isPhase1Snapshot });
    const uncertainty = await computeTrackUncertainty(trackData, fit, {
      computePhi: !isPhase1Snapshot,
      seed,
    });

    for (let jIdx = 0; jIdx < roomJudgeIdByIdx.length; jIdx++) {
      judgeMetricsById.set(roomJudgeIdByIdx[jIdx], {
        gamma: fit.gamma[jIdx] ?? 1,
        tau: fit.tau[jIdx] ?? 1.2,
        comparisonCount: comparisonCountByJudgeIdx[jIdx],
        completedVisitCount: completedVisitCountByJudgeIdx[jIdx],
      });
    }

    const shortlistSet = new Set(uncertainty.shortlist);
    const rankedProjects: TrackProjectResult[] = uncertainty.order.map(
      (pIdx, rankIdx) => {
        const proj = roomProjects[pIdx];
        const theta = fit.theta[pIdx] ?? 0;
        thetaByProjectId.set(proj.id, theta);
        return {
          projectId: proj.id,
          name: proj.name,
          location: proj.location,
          track,
          rank: rankIdx + 1,
          theta,
          topKProbability: uncertainty.topKProbabilities[pIdx] ?? 0,
          isShortlisted: shortlistSet.has(pIdx),
          completedViews: completedViewsByProject.get(proj.id) ?? 0,
          isAbsent: proj.isAbsent,
        };
      },
    );

    const shortlist = uncertainty.shortlist.map((pIdx) => {
      const proj = roomProjects[pIdx];
      return {
        projectId: proj.id,
        name: proj.name,
        location: proj.location,
        track,
        rank: uncertainty.order.indexOf(pIdx) + 1,
        theta: fit.theta[pIdx] ?? 0,
        topKProbability: uncertainty.topKProbabilities[pIdx] ?? 0,
        isShortlisted: true,
        completedViews: completedViewsByProject.get(proj.id) ?? 0,
        isAbsent: proj.isAbsent,
      };
    });

    trackResults[track] = {
      track,
      projectCount: roomProjects.length,
      judgeCount: roomJudgeIndexById.size,
      comparisonCount: comparisons.length,
      podiumCount: roomPodiumCount,
      beta0: fit.beta0,
      phi: uncertainty.phi,
      capture: uncertainty.capture,
      shortlistSize: uncertainty.shortlistSize,
      projects: rankedProjects,
      shortlist,
    };
  }

  // Fit room-pooled Challenge BLUP within each room across all Hackathon Challenges.
  const challengeIndexById = new Map<string, number>();
  for (let i = 0; i < hackathonChallenges.length; i++) {
    challengeIndexById.set(hackathonChallenges[i].id, i);
  }
  const challengeTotalEntrants = hackathonChallenges.map(
    (c) => totalEntrantsByChallenge.get(c.id) ?? 0,
  );

  const challengeRoomData = new Map<
    string,
    Record<
      EventTrack,
      {
        advanceCap: number;
        entrants: ChallengeEntrantResult[];
        finalists: ChallengeEntrantResult[];
      }
    >
  >();
  for (const c of hackathonChallenges) {
    const cap = (totalEntrantsByChallenge.get(c.id) ?? 0) >= 25 ? 3 : 2;
    challengeRoomData.set(c.id, {
      GENERAL: { advanceCap: cap, entrants: [], finalists: [] },
      THEME: { advanceCap: cap, entrants: [], finalists: [] },
    });
  }

  const flaggedEntries: FlaggedChallengeEntry[] = [];

  for (const track of TRACKS) {
    if (hackathonChallenges.length === 0) {
      break;
    }

    const roomProjects = activeProjects.filter((p) => p.track === track);
    if (roomProjects.length === 0) {
      continue;
    }

    const roomProjectIndexById = new Map<string, number>();
    for (let i = 0; i < roomProjects.length; i++) {
      roomProjectIndexById.set(roomProjects[i].id, i);
    }

    const entrants: BlupEntrant[] = [];
    const entrantSet = new Set<string>();
    for (const proj of roomProjects) {
      const pIdx = roomProjectIndexById.get(proj.id);
      if (pIdx === undefined) {
        continue;
      }
      for (const challengeId of proj.challengeIds ?? []) {
        const cIdx = challengeIndexById.get(challengeId);
        if (cIdx !== undefined) {
          const key = `${cIdx}:${pIdx}`;
          if (!entrantSet.has(key)) {
            entrantSet.add(key);
            entrants.push({ challenge: cIdx, project: pIdx });
          }
        }
      }
    }

    if (entrants.length === 0) {
      continue;
    }

    const blupJudgeIndexById = new Map<string, number>();
    const blupJudgeIdByIdx: string[] = [];
    const observations: BlupObservation[] = [];

    for (const visit of completedTrackVisits) {
      const pIdx = roomProjectIndexById.get(visit.currentProjectId);
      if (pIdx === undefined) {
        continue;
      }
      const rubrics = parseChallengeRubricMap(visit.challengeRatings);
      if (!rubrics) {
        continue;
      }

      for (const [challengeId, rubric] of Object.entries(rubrics)) {
        const cIdx = challengeIndexById.get(challengeId);
        if (cIdx === undefined || !entrantSet.has(`${cIdx}:${pIdx}`)) {
          continue;
        }
        let jIdx = blupJudgeIndexById.get(visit.judgeId);
        if (jIdx === undefined) {
          jIdx = blupJudgeIndexById.size;
          blupJudgeIndexById.set(visit.judgeId, jIdx);
          blupJudgeIdByIdx.push(visit.judgeId);
        }
        observations.push({
          judge: jIdx,
          challenge: cIdx,
          project: pIdx,
          integration: rubric.integration,
          execution: rubric.execution,
        });
      }
    }

    const roomTheta = roomProjects.map(
      (proj) => thetaByProjectId.get(proj.id) ?? 0,
    );

    const blupResult = await computeChallengeBlup({
      projectCount: roomProjects.length,
      judgeCount: blupJudgeIndexById.size,
      challengeCount: hackathonChallenges.length,
      entrants,
      observations,
      theta: roomTheta,
      challengeTotalEntrants,
    });

    for (let jIdx = 0; jIdx < blupJudgeIdByIdx.length; jIdx++) {
      challengeLeniencyByJudgeId.set(
        blupJudgeIdByIdx[jIdx],
        blupResult.judgeLeniency[jIdx] ?? 0,
      );
    }

    // Reconstruct per-challenge sorted entrant slices from CSR challengeOffsets + order.
    for (let cIdx = 0; cIdx < hackathonChallenges.length; cIdx++) {
      const challenge = hackathonChallenges[cIdx];
      const start = blupResult.challengeOffsets[cIdx] ?? 0;
      const end = blupResult.challengeOffsets[cIdx + 1] ?? start;
      const roomBucket = challengeRoomData.get(challenge.id)?.[track];
      if (!roomBucket) {
        continue;
      }

      for (let pos = start; pos < end; pos++) {
        const eIdx = blupResult.order[pos];
        const entrant = entrants[eIdx];
        const proj = roomProjects[entrant.project];
        const flagged = blupResult.flagged[eIdx] ?? false;
        const zeroIntegrationJudges =
          blupResult.zeroIntegrationJudges[eIdx] ?? 0;
        const observationCount = blupResult.observationCount[eIdx] ?? 0;
        const advanced = blupResult.advanced[eIdx] ?? false;

        const item: ChallengeEntrantResult = {
          projectId: proj.id,
          name: proj.name,
          location: proj.location,
          track,
          rank: blupResult.rank[eIdx] ?? pos - start + 1,
          merit: blupResult.entrantMerit[eIdx] ?? 0,
          meanExecution: blupResult.meanExecution[eIdx] ?? 0,
          observationCount,
          zeroIntegrationJudges,
          flagged,
          advanced,
        };

        roomBucket.entrants.push(item);
        if (advanced) {
          roomBucket.finalists.push(item);
        }
        if (flagged) {
          flaggedEntries.push({
            challengeId: challenge.id,
            challengeName: challenge.name,
            projectId: proj.id,
            projectName: proj.name,
            location: proj.location,
            track,
            zeroIntegrationJudges,
            observationCount,
          });
        }
      }
    }
  }

  const challenges: ChallengeAnalysisResult[] = hackathonChallenges.map((c) => {
    const rooms = challengeRoomData.get(c.id) ?? {
      GENERAL: { advanceCap: 2, entrants: [], finalists: [] },
      THEME: { advanceCap: 2, entrants: [], finalists: [] },
    };
    return {
      challengeId: c.id,
      name: c.name,
      description: c.description,
      totalEntrants: totalEntrantsByChallenge.get(c.id) ?? 0,
      rooms,
    };
  });

  return {
    tracks: trackResults,
    challenges,
    flaggedEntries,
    judgeMetricsById,
    challengeLeniencyByJudgeId,
  };
}

// ==========================================
// Lifecycle Actions
// ==========================================

export async function getJudgingStatus() {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["view"] });

  const [config, projects, visits, judges] = await Promise.all([
    getOrCreateJudgingConfig(),
    db
      .select({
        id: projectTable.id,
        currentJudgeId: projectTable.currentJudgeId,
        isAbsent: projectTable.isAbsent,
        isDisqualified: projectTable.isDisqualified,
      })
      .from(projectTable),
    db
      .select({
        status: projectVisitTable.status,
      })
      .from(projectVisitTable),
    db
      .select({
        isPresent: judgeInfoTable.isPresent,
        isPanel: judgeInfoTable.isPanel,
        isPodiumLocked: judgeInfoTable.isPodiumLocked,
      })
      .from(judgeInfoTable),
  ]);

  let activeLocks = 0;
  let absentProjects = 0;
  let disqualifiedProjects = 0;
  for (const p of projects) {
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

  let completedVisits = 0;
  let busyVisits = 0;
  let absentVisits = 0;
  for (const v of visits) {
    if (v.status === "COMPLETED") {
      completedVisits++;
    } else if (v.status === "BUSY") {
      busyVisits++;
    } else if (v.status === "ABSENT") {
      absentVisits++;
    }
  }

  let presentJudges = 0;
  let lockedPodiums = 0;
  let panelsCount = 0;
  for (const j of judges) {
    if (j.isPanel) {
      panelsCount++;
    } else {
      if (j.isPresent) {
        presentJudges++;
      }
      if (j.isPodiumLocked) {
        lockedPodiums++;
      }
    }
  }

  return {
    config,
    summary: {
      totalProjects: projects.length,
      activeLocks,
      absentProjects,
      disqualifiedProjects,
      completedVisits,
      busyVisits,
      absentVisits,
      presentJudges,
      lockedPodiums,
      panelsCount,
    },
  };
}

export async function pauseJudging() {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["manage"] });
  const current = await getOrCreateJudgingConfig();

  if (current.phase === "NOT_STARTED" || current.phase === "ENDED") {
    throw new Error(`Cannot pause judging while in phase ${current.phase}`);
  }
  if (current.isPaused) {
    throw new Error("Judging is already paused");
  }

  const [updated] = await db
    .update(judgingConfigTable)
    .set({ isPaused: true })
    .where(eq(judgingConfigTable.id, "singleton"))
    .returning();

  return { success: true, config: updated };
}

export async function resumeJudging() {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["manage"] });
  const current = await getOrCreateJudgingConfig();

  if (current.phase === "NOT_STARTED" || current.phase === "ENDED") {
    throw new Error(`Cannot resume judging while in phase ${current.phase}`);
  }
  if (!current.isPaused) {
    throw new Error("Judging is not paused");
  }

  const [updated] = await db
    .update(judgingConfigTable)
    .set({ isPaused: false })
    .where(eq(judgingConfigTable.id, "singleton"))
    .returning();

  return { success: true, config: updated };
}

export async function transitionJudgingPhase(
  input: TransitionJudgingPhaseInput,
) {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["manage"] });

  const { phase } = transitionJudgingPhaseInputSchema.parse(input);
  const current = await getOrCreateJudgingConfig();

  if (current.phase === phase) {
    throw new Error(`Judging is already in phase ${phase}`);
  }
  if (current.phase === "ENDED") {
    throw new Error("Judging has already ended");
  }
  if (current.phase === "NOT_STARTED" && phase !== "MAIN_EXPO") {
    throw new Error(
      "Start judging in MAIN_EXPO before transitioning to another phase",
    );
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
        isPaused: isStarting || isFinals || isEnding ? false : current.isPaused,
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
          ...(isFinals ? { isPaused: false } : {}),
          ...(isEnding ? { isPaused: false, endedAt: now } : {}),
        },
      })
      .returning();

    // Clear active project locks when entering Finals or Ending judging.
    if (isFinals || isEnding) {
      await tx.update(projectTable).set({
        currentJudgeId: null,
        judgeLockExpiresAt: null,
      });
    }

    return configRow;
  });

  return { success: true, config: updated };
}

// ==========================================
// Judges & Capacity Actions
// ==========================================

export async function getActiveJudges() {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["view"] });

  const [config, activeJudges, visitRows] = await Promise.all([
    getOrCreateJudgingConfig(),
    db.query.judgeInfo.findMany({
      where: {
        isPresent: true,
        isPanel: false,
      },
      with: {
        user: {
          columns: {
            id: true,
            name: true,
            email: true,
          },
        },
        sponsorAssignment: {
          columns: {
            id: true,
            name: true,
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
    db
      .select({
        judgeId: projectVisitTable.judgeId,
        status: projectVisitTable.status,
      })
      .from(projectVisitTable),
  ]);

  const completedCounts = new Map<string, number>();
  const absentCounts = new Map<string, number>();
  for (const visit of visitRows) {
    if (visit.status === "COMPLETED") {
      completedCounts.set(
        visit.judgeId,
        (completedCounts.get(visit.judgeId) ?? 0) + 1,
      );
    } else if (visit.status === "ABSENT") {
      absentCounts.set(
        visit.judgeId,
        (absentCounts.get(visit.judgeId) ?? 0) + 1,
      );
    }
  }

  // Only compute and attach algorithm telemetry after judging has begun.
  const analysis =
    config.phase !== "NOT_STARTED"
      ? await computeRoomAndChallengeAnalysis(config.phase)
      : null;

  return activeJudges.map((judge) => {
    const trackMetrics = analysis?.judgeMetricsById.get(judge.id);
    const challengeLeniency = analysis?.challengeLeniencyByJudgeId.get(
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
      currentlyJudgingProject: judge.currentlyJudgingProject,
      completedVisits: completedCounts.get(judge.id) ?? 0,
      absentReports: absentCounts.get(judge.id) ?? 0,
      algorithmData: analysis
        ? {
            gamma: trackMetrics?.gamma ?? 1,
            tau: trackMetrics?.tau ?? 1.2,
            comparisonCount: trackMetrics?.comparisonCount ?? 0,
            challengeLeniency: challengeLeniency ?? 0,
          }
        : null,
    };
  });
}

/*
 * Checks pre-expo / live staffing capacity against docs/judging.md targets:
 * - Track rooms need J >= ceil(3N / 13) to clear Tier 1 and N/J <= 3.0 for ~95% capture.
 * - Sponsor challenges need ceil(N_c / 15) representatives to visit every entrant once.
 */
export async function getJudgingCapacityWarnings() {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["view"] });

  const [projects, judges, challenges] = await Promise.all([
    db
      .select({
        id: projectTable.id,
        track: projectTable.track,
        challengeIds: projectTable.challengeIds,
        isDisqualified: projectTable.isDisqualified,
      })
      .from(projectTable),
    db
      .select({
        id: judgeInfoTable.id,
        track: judgeInfoTable.track,
        sponsorAssignmentId: judgeInfoTable.sponsorAssignmentId,
        isPresent: judgeInfoTable.isPresent,
        isPanel: judgeInfoTable.isPanel,
      })
      .from(judgeInfoTable),
    db.select().from(challengeTable),
  ]);

  const activeProjects = projects.filter((p) => !p.isDisqualified);
  const presentJudges = judges.filter((j) => j.isPresent && !j.isPanel);

  const trackWarnings = TRACKS.map((track) => {
    const projectCount = activeProjects.filter((p) => p.track === track).length;
    const judgeCount = presentJudges.filter((j) => j.track === track).length;
    const minJudgesForFloor = Math.ceil(
      (MIN_VIEWS_FLOOR * projectCount) / EXPECTED_VISITS_PER_JUDGE,
    );
    const targetJudges = Math.ceil(
      projectCount / TARGET_MAX_PROJECTS_PER_JUDGE,
    );
    const projectsPerJudge =
      judgeCount > 0 ? Number((projectCount / judgeCount).toFixed(2)) : null;

    let status: "OK" | "BELOW_TARGET" | "BELOW_FLOOR" = "OK";
    if (projectCount > 0 && judgeCount < minJudgesForFloor) {
      status = "BELOW_FLOOR";
    } else if (projectCount > 0 && judgeCount < targetJudges) {
      status = "BELOW_TARGET";
    }

    return {
      track,
      projectCount,
      judgeCount,
      projectsPerJudge,
      minJudgesForFloor,
      targetJudges,
      status,
    };
  });

  const sponsorChallenges = challenges.filter((c) => c.isSponsor);
  const sponsorWarnings = sponsorChallenges.map((c) => {
    const entrantCount = activeProjects.filter((p) =>
      (p.challengeIds ?? []).includes(c.id),
    ).length;
    const repCount = presentJudges.filter(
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
        entrantCount > 0 && repCount < recommendedReps ? "UNDERSTAFFED" : "OK",
    };
  });

  return {
    tracks: trackWarnings,
    sponsors: sponsorWarnings,
  };
}

// ==========================================
// Project Moderation & Overrides
// ==========================================

export async function disqualifyProject(input: DisqualifyProjectInput) {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { projects: ["disqualify"] });
  const { projectId, reason } = disqualifyProjectInputSchema.parse(input);

  const updated = await db.transaction(async (tx) => {
    const [projectRow] = await tx
      .update(projectTable)
      .set({
        isDisqualified: true,
        disqualificationReason: reason ?? null,
        currentJudgeId: null,
        judgeLockExpiresAt: null,
      })
      .where(eq(projectTable.id, projectId))
      .returning();

    if (!projectRow) {
      throw new Error("Project not found");
    }

    // Clear unfinished BUSY visits so locked judges are free and not stuck on a disqualified table.
    await tx
      .delete(projectVisitTable)
      .where(
        and(
          eq(projectVisitTable.currentProjectId, projectId),
          eq(projectVisitTable.status, "BUSY"),
        ),
      );

    return projectRow;
  });

  return { success: true, project: updated };
}

export async function requalifyProject(input: ProjectIdInput) {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { projects: ["disqualify"] });
  const { projectId } = projectIdInputSchema.parse(input);

  const [updated] = await db
    .update(projectTable)
    .set({
      isDisqualified: false,
      disqualificationReason: null,
    })
    .where(eq(projectTable.id, projectId))
    .returning();

  if (!updated) {
    throw new Error("Project not found");
  }

  return { success: true, project: updated };
}

export async function adminUnlockProject(input: ProjectIdInput) {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["manage"] });
  const { projectId } = projectIdInputSchema.parse(input);

  const result = await db.transaction(async (tx) => {
    const existing = await tx.query.project.findFirst({
      where: {
        id: projectId,
      },
    });
    if (!existing) {
      throw new Error("Project not found");
    }

    const unlockedJudgeId = existing.currentJudgeId;

    const [updated] = await tx
      .update(projectTable)
      .set({
        currentJudgeId: null,
        judgeLockExpiresAt: null,
      })
      .where(eq(projectTable.id, projectId))
      .returning();

    // Remove the BUSY visit so the judge isn't blocked by the unique (judgeId, currentProjectId) key.
    await tx
      .delete(projectVisitTable)
      .where(
        and(
          eq(projectVisitTable.currentProjectId, projectId),
          eq(projectVisitTable.status, "BUSY"),
        ),
      );

    return { project: updated, unlockedJudgeId };
  });

  return { success: true, ...result };
}

// Organizer override from docs/judging.md ("Absent Teams") when an absent team returns to their table.
export async function clearProjectAbsent(input: ProjectIdInput) {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["manage"] });
  const { projectId } = projectIdInputSchema.parse(input);

  const [updated] = await db
    .update(projectTable)
    .set({ isAbsent: false })
    .where(eq(projectTable.id, projectId))
    .returning();

  if (!updated) {
    throw new Error("Project not found");
  }

  return { success: true, project: updated };
}

// ==========================================
// Results & Finalists
// ==========================================

export async function getJudgingResults() {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["view"] });
  const config = await getOrCreateJudgingConfig();
  const analysis = await computeRoomAndChallengeAnalysis(config.phase);

  return {
    phase: config.phase,
    isPaused: config.isPaused,
    tracks: analysis.tracks,
    challenges: analysis.challenges,
    flaggedEntries: analysis.flaggedEntries,
  };
}

export async function getJudgingFinalists() {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["view"] });
  const config = await getOrCreateJudgingConfig();
  const analysis = await computeRoomAndChallengeAnalysis(config.phase);

  return {
    phase: config.phase,
    tracks: {
      GENERAL: {
        shortlistSize: analysis.tracks.GENERAL.shortlistSize,
        capture: analysis.tracks.GENERAL.capture,
        finalists: analysis.tracks.GENERAL.shortlist,
      },
      THEME: {
        shortlistSize: analysis.tracks.THEME.shortlistSize,
        capture: analysis.tracks.THEME.capture,
        finalists: analysis.tracks.THEME.shortlist,
      },
    },
    challenges: analysis.challenges.map((c) => ({
      challengeId: c.challengeId,
      name: c.name,
      totalEntrants: c.totalEntrants,
      rooms: {
        GENERAL: {
          advanceCap: c.rooms.GENERAL.advanceCap,
          finalists: c.rooms.GENERAL.finalists,
        },
        THEME: {
          advanceCap: c.rooms.THEME.advanceCap,
          finalists: c.rooms.THEME.finalists,
        },
      },
    })),
  };
}

// ==========================================
// Finals Panels
// ==========================================

export async function getJudgingPanels() {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["view"] });

  const panels = await db.query.judgeInfo.findMany({
    where: {
      isPanel: true,
    },
    with: {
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
        },
      },
    },
  });

  const allUserIds = Array.from(
    new Set(panels.flatMap((panel) => panel.panelUserIds)),
  );
  const users =
    allUserIds.length > 0
      ? await db
          .select({
            id: userTable.id,
            name: userTable.name,
            email: userTable.email,
          })
          .from(userTable)
          .where(inArray(userTable.id, allUserIds))
      : [];

  const userById = new Map(users.map((u) => [u.id, u]));

  return panels.map((panel) => ({
    id: panel.id,
    panelType: panel.panelType,
    track: panel.track,
    panelChallenge: panel.panelChallenge,
    isPresent: panel.isPresent,
    currentlyJudgingProject: panel.currentlyJudgingProject,
    members: panel.panelUserIds.map((id) => ({
      id,
      name: userById.get(id)?.name ?? "Unknown User",
      email: userById.get(id)?.email ?? null,
    })),
  }));
}

export async function createJudgingPanel(input: CreatePanelInput) {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["manage"] });
  const { panelUserIds, track, challengeId } =
    createPanelInputSchema.parse(input);

  const panel = await db.transaction(async (tx) => {
    const existingUsers = await tx
      .select({ id: userTable.id })
      .from(userTable)
      .where(inArray(userTable.id, panelUserIds));

    if (existingUsers.length !== panelUserIds.length) {
      throw new Error("One or more selected panel members do not exist");
    }

    if (track) {
      const existingTrackPanel = await tx.query.judgeInfo.findFirst({
        where: {
          isPanel: true,
          panelType: track,
        },
      });
      if (existingTrackPanel) {
        throw new Error(`Track ${track} already has an assigned panel`);
      }
    }

    if (challengeId) {
      const targetChallenge = await tx.query.challenge.findFirst({
        where: {
          id: challengeId,
        },
      });
      if (!targetChallenge) {
        throw new Error("Challenge not found");
      }
      if (targetChallenge.isSponsor) {
        throw new Error("Sponsor challenges cannot be assigned a finals panel");
      }

      const existingChallengePanel = await tx.query.judgeInfo.findFirst({
        where: {
          isPanel: true,
          panelChallengeId: challengeId,
        },
      });
      if (existingChallengePanel) {
        throw new Error("This challenge already has an assigned panel");
      }
    }

    const [created] = await tx
      .insert(judgeInfoTable)
      .values({
        userId: null,
        isPanel: true,
        isPresent: true,
        panelType: track ? track : challengeId ? "CHALLENGE" : null,
        track: track ?? null,
        panelChallengeId: challengeId ?? null,
        panelUserIds,
      })
      .returning();

    return created;
  });

  return { success: true, panel };
}

export async function assignPanelToTrack(input: AssignPanelToTrackInput) {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["manage"] });
  const { panelId, track } = assignPanelToTrackInputSchema.parse(input);

  const updated = await db.transaction(async (tx) => {
    const [panel] = await tx
      .select({ id: judgeInfoTable.id })
      .from(judgeInfoTable)
      .where(
        and(eq(judgeInfoTable.id, panelId), eq(judgeInfoTable.isPanel, true)),
      )
      .limit(1);
    if (!panel) {
      throw new Error("Panel not found");
    }

    // Enforce at most one panel per track.
    const conflict = await tx
      .select({ id: judgeInfoTable.id })
      .from(judgeInfoTable)
      .where(
        and(
          eq(judgeInfoTable.isPanel, true),
          eq(judgeInfoTable.panelType, track),
          ne(judgeInfoTable.id, panelId),
        ),
      )
      .limit(1);

    if (conflict.length > 0) {
      throw new Error(`Track ${track} already has an assigned panel`);
    }

    const [row] = await tx
      .update(judgeInfoTable)
      .set({
        panelType: track,
        track,
        panelChallengeId: null,
      })
      .where(
        and(eq(judgeInfoTable.id, panelId), eq(judgeInfoTable.isPanel, true)),
      )
      .returning();

    return row;
  });

  return { success: true, panel: updated };
}

export async function assignPanelToChallenge(
  input: AssignPanelToChallengeInput,
) {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["manage"] });
  const { panelId, challengeId } =
    assignPanelToChallengeInputSchema.parse(input);

  const updated = await db.transaction(async (tx) => {
    const [panelRows, targetChallenge] = await Promise.all([
      tx
        .select({ id: judgeInfoTable.id })
        .from(judgeInfoTable)
        .where(
          and(eq(judgeInfoTable.id, panelId), eq(judgeInfoTable.isPanel, true)),
        )
        .limit(1),
      tx.query.challenge.findFirst({
        where: {
          id: challengeId,
        },
      }),
    ]);

    if (panelRows.length === 0) {
      throw new Error("Panel not found");
    }
    if (!targetChallenge) {
      throw new Error("Challenge not found");
    }
    if (targetChallenge.isSponsor) {
      throw new Error("Sponsor challenges cannot be assigned a finals panel");
    }

    // Enforce at most one panel per non-sponsor challenge.
    const conflict = await tx
      .select({ id: judgeInfoTable.id })
      .from(judgeInfoTable)
      .where(
        and(
          eq(judgeInfoTable.isPanel, true),
          eq(judgeInfoTable.panelChallengeId, challengeId),
          ne(judgeInfoTable.id, panelId),
        ),
      )
      .limit(1);

    if (conflict.length > 0) {
      throw new Error("This challenge already has an assigned panel");
    }

    const [row] = await tx
      .update(judgeInfoTable)
      .set({
        panelType: "CHALLENGE",
        track: null,
        panelChallengeId: challengeId,
      })
      .where(
        and(eq(judgeInfoTable.id, panelId), eq(judgeInfoTable.isPanel, true)),
      )
      .returning();

    return row;
  });

  return { success: true, panel: updated };
}
