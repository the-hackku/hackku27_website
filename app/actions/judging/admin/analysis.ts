import { and, eq, inArray } from "drizzle-orm";
import { judging } from "@/constants";
import {
  type ChallengeSelect,
  challenge as challengeTable,
  type EventTrack,
  type JudgingConfigSelect,
  type JudgingPhase,
  judgePodium as judgePodiumTable,
  type ProjectSelect,
  project as projectTable,
  projectVisit as projectVisitTable,
} from "@/db/schema";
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
  type ChallengeRubricInput,
  challengeRubricSchema,
  isComparisonRating,
} from "@/types/schemas/judging";

export const TRACKS: readonly EventTrack[] = ["GENERAL", "THEME"];

export const EXPECTED_VISITS_PER_JUDGE = 13;
export const MIN_VIEWS_FLOOR = 3;
export const TARGET_MAX_PROJECTS_PER_JUDGE = 3.0;
export const SPONSOR_TEAMS_PER_REP = 15;

export const DEFAULT_JUDGING_CONFIG: Omit<JudgingConfigSelect, "updatedAt"> & {
  updatedAt: Date;
} = {
  id: "singleton",
  phase: "NOT_STARTED",
  isPaused: false,
  isRehearsal: false,
  keepRehearsalLogs: true,
  startedAt: null,
  phaseStartedAt: null,
  endedAt: null,
  updatedAt: new Date(0),
};

export interface TrackProjectResult {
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

export interface TrackJudgeMetrics {
  gamma: number;
  tau: number;
  comparisonCount: number;
  completedVisitCount: number;
}

export interface TrackAnalysisResult {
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

export interface ChallengeEntrantResult {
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

export interface ChallengeAnalysisResult {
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

export interface FlaggedChallengeEntry {
  challengeId: string;
  challengeName: string;
  projectId: string;
  projectName: string;
  location: string | null;
  track: EventTrack;
  zeroIntegrationJudges: number;
  observationCount: number;
}

export interface RoomAndChallengeAnalysis {
  tracks: Record<EventTrack, TrackAnalysisResult>;
  challenges: ChallengeAnalysisResult[];
  flaggedEntries: FlaggedChallengeEntry[];
  judgeMetricsById: Map<string, TrackJudgeMetrics>;
  challengeLeniencyByJudgeId: Map<string, number>;
}

export function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.length > 0) {
    return error.message;
  }
  return fallback;
}

export async function getOrCreateJudgingConfig(): Promise<JudgingConfigSelect> {
  const existing = await db.query.judgingConfig.findFirst({
    where: {
      id: "singleton",
    },
  });
  return existing ?? DEFAULT_JUDGING_CONFIG;
}

export async function getJudgingAuditLogType(): Promise<
  "judging" | "judging_rehearsal"
> {
  const config = await getOrCreateJudgingConfig();
  return config.isRehearsal ? "judging_rehearsal" : "judging";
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
 * challenge BLUP model over all non-disqualified projects.
 */
export async function computeRoomAndChallengeAnalysis(
  phase: JudgingPhase,
  prefetched?: {
    allProjects: ProjectSelect[];
    allChallenges: ChallengeSelect[];
    completedTrackVisits: Array<{
      id: string;
      previousProjectId: string | null;
      currentProjectId: string;
      judgeId: string;
      rating: number | null;
      comment: string | null;
      challengeRatings: unknown;
      type: string;
      status: string;
      createdAt: Date;
    }>;
    challengeTrackVisits?: Array<{
      id: string;
      previousProjectId: string | null;
      currentProjectId: string;
      judgeId: string;
      rating: number | null;
      comment: string | null;
      challengeRatings: unknown;
      type: string;
      status: string;
      createdAt: Date;
    }>;
    allPodiums: Array<{
      id: string;
      projectId: string;
      judgeId: string;
      rank: number;
      createdAt: Date;
      updatedAt: Date;
    }>;
  },
): Promise<RoomAndChallengeAnalysis> {
  const [
    allProjects,
    allChallenges,
    completedTrackVisits,
    challengeTrackVisits,
    allPodiums,
  ] = prefetched
    ? [
        prefetched.allProjects,
        prefetched.allChallenges,
        prefetched.completedTrackVisits,
        prefetched.challengeTrackVisits ?? prefetched.completedTrackVisits,
        prefetched.allPodiums,
      ]
    : await (async () => {
        const config = await getOrCreateJudgingConfig();
        const [projects, challenges, visits, podiums] = await Promise.all([
          db
            .select()
            .from(projectTable)
            .where(eq(projectTable.isDemo, config.isRehearsal)),
          db.select().from(challengeTable),
          db
            .select()
            .from(projectVisitTable)
            .where(
              and(
                eq(projectVisitTable.type, "TRACK"),
                inArray(projectVisitTable.status, [
                  "COMPLETED",
                  "LOCK_EXPIRED",
                ]),
              ),
            ),
          db.select().from(judgePodiumTable),
        ]);
        const scopedIds = new Set(projects.map((p) => p.id));
        const scopedVisits = visits.filter((v) =>
          scopedIds.has(v.currentProjectId),
        );
        return [
          projects,
          challenges,
          scopedVisits.filter((v) => v.status === "COMPLETED"),
          scopedVisits,
          podiums.filter((p) => scopedIds.has(p.projectId)),
        ] as const;
      })();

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
  // Use a deterministic seed once Main Expo ends so shortlists never drift between views and Finals submissions.
  const seed =
    phase === "MAIN_EXPO" ? BigInt(Date.now()) : BigInt(judging.rankingSeed);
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

    for (const visit of challengeTrackVisits) {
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
