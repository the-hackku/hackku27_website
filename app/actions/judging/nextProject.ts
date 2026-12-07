"use server";

import { and, arrayContains, eq, isNull, lte, or, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import constants from "@/constants";
import {
  type EventTrack,
  judgeInfo as judgeInfoTable,
  type ProjectSelect,
  type ProjectVisitType,
  project as projectTable,
  projectVisit as projectVisitTable,
} from "@/db/schema";
import { db } from "@/lib/db";
import {
  computeTrackUncertainty,
  fitTrackRanking,
  type TrackComparison,
  type TrackData,
} from "@/lib/judging";
import { isComparisonRating } from "@/types/schemas/judging";
import { getAuthenticatedJudge } from "./judge";

const MIN_VIEWS_FLOOR = 3;
const ANTI_STARVATION_WAIT_MS = 35 * 60 * 1000;
const NEAR_TIE_RATIO = 0.95;
const MAX_LOCK_RETRIES = 5;

// Tier 2 value-score hyperparameters from docs/judging.md.
const TIER2_EPSILON = 0.01;
const TIER2_ALPHA_ANCHOR = 0.4;
const TIER2_ALPHA_POS = 0.15;
const TIER2_ETA_NEW = 0.1;
const TIER2_TAU_0 = 1.2;

interface Tier2ScoreParams {
  trackProjects: readonly ProjectSelect[];
  eligible: readonly ProjectSelect[];
  projectIndexById: ReadonlyMap<string, number>;
  judgeCount: number;
  comparisons: readonly TrackComparison[];
  visitedByJudgeIdx: readonly (readonly number[])[];
  previousProjectId: string | null;
  seenPairs: ReadonlySet<string>;
  seedMs: number;
}

/*
 * Overflow-safe logistic sigmoid: branches on the sign of x so Math.exp
 * never overflows to Infinity for large negative inputs.
 */
function sigmoid(x: number): number {
  if (x >= 0) {
    return 1 / (1 + Math.exp(-x));
  }
  const ex = Math.exp(x);
  return ex / (1 + ex);
}

/*
 * Exact Ordered Logistic Fisher information I_OL(delta; tau0) summed over
 * the four comparison outcomes r in {-2, -1, +1, +2}. Each term weights the
 * outcome probability P_r by its negative second derivative -d^2/dx^2 l(x; r).
 */
function orderedLogisticFisherInfo(delta: number, tau0: number): number {
  const sMinus = sigmoid(delta - tau0);
  const sZero = sigmoid(delta);
  const sPlus = sigmoid(delta + tau0);

  // Derivative of sigmoid(u) is sigmoid(u) * (1 - sigmoid(u)).
  const dsMinus = sMinus * (1 - sMinus);
  const dsZero = sZero * (1 - sZero);
  const dsPlus = sPlus * (1 - sPlus);

  const pPlus2 = sMinus;
  const pPlus1 = Math.max(0, sZero - sMinus);
  const pMinus1 = Math.max(0, sPlus - sZero);
  const pMinus2 = 1 - sPlus;

  return (
    pPlus2 * dsMinus +
    pPlus1 * (dsZero + dsMinus) +
    pMinus1 * (dsPlus + dsZero) +
    pMinus2 * dsPlus
  );
}

// Order-independent key so (A, B) and (B, A) map to the same comparison pair.
function pairKey(a: string, b: string): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

function isActivelyPrioritized(project: ProjectSelect): boolean {
  return (
    project.isPrioritized &&
    (project.priorityVisitsRemaining === null ||
      project.priorityVisitsRemaining > 0)
  );
}

function liftPrioritizedCandidates(
  orderedCandidates: readonly ProjectSelect[],
  getVisitCount: (projectId: string) => number,
): ProjectSelect[] {
  const prioritized: ProjectSelect[] = [];
  const normal: ProjectSelect[] = [];
  for (const project of orderedCandidates) {
    if (isActivelyPrioritized(project)) {
      prioritized.push(project);
    } else {
      normal.push(project);
    }
  }
  if (prioritized.length === 0) {
    return [...orderedCandidates];
  }

  // Distribute multiple prioritized projects fairly by fewest visits first, shuffling ties.
  const buckets = new Map<number, ProjectSelect[]>();
  for (const project of prioritized) {
    const count = getVisitCount(project.id);
    const list = buckets.get(count);
    if (list) {
      list.push(project);
    } else {
      buckets.set(count, [project]);
    }
  }
  const orderedPrioritized = Array.from(buckets.entries())
    .sort(([a], [b]) => a - b)
    .flatMap(([, list]) => shuffleInPlace(list));

  return [...orderedPrioritized, ...normal];
}

// Fisher-Yates shuffle for unbiased uniform random ordering.
function shuffleInPlace<T>(items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

/*
 * Sorts items descending by score and randomly shuffles items within 5% of
 * the best score. Without this jitter, judges finishing around the same time
 * would all target the same table and correlate their visiting orders.
 */
function orderWithNearTieJitter<T>(
  items: readonly T[],
  getScore: (item: T) => number,
): T[] {
  if (items.length <= 1) {
    return [...items];
  }
  const sorted = [...items].sort((a, b) => getScore(b) - getScore(a));
  const best = getScore(sorted[0]);
  const threshold = best > 0 ? best * NEAR_TIE_RATIO : best;

  const nearBest: T[] = [];
  const rest: T[] = [];
  for (const item of sorted) {
    if (getScore(item) >= threshold) {
      nearBest.push(item);
    } else {
      rest.push(item);
    }
  }
  shuffleInPlace(nearBest);
  return [...nearBest, ...rest];
}

/*
 * Functional disjoint-set (Union-Find) helpers for tracking connected
 * components in the room's comparison graph. Projects can only be ranked
 * relative to one another if a path of comparisons connects them.
 */
function createDisjointSet(size: number): Int32Array {
  const parent = new Int32Array(size);
  for (let i = 0; i < size; i++) {
    parent[i] = i;
  }
  return parent;
}

// Finds the component representative for node x using path compression.
function findComponentRoot(parent: Int32Array, x: number): number {
  let root = x;
  while (parent[root] !== root) {
    root = parent[root];
  }
  let current = x;
  while (parent[current] !== root) {
    const next = parent[current];
    parent[current] = root;
    current = next;
  }
  return root;
}

// Merges the components containing nodes a and b.
function unionComponents(parent: Int32Array, a: number, b: number): void {
  const rootA = findComponentRoot(parent, a);
  const rootB = findComponentRoot(parent, b);
  if (rootA !== rootB) {
    parent[rootA] = rootB;
  }
}

function countDisjointComponents(parent: Int32Array): number {
  let count = 0;
  for (let i = 0; i < parent.length; i++) {
    if (parent[i] === i) {
      count++;
    }
  }
  return count;
}

// Wait time w_p is measured from the project's last completed visit, or expo start if never visited.
function getProjectWaitMs(
  projectId: string,
  lastCompletedVisitMs: ReadonlyMap<string, number>,
  earliestTrackVisitMs: number,
  nowMs: number,
): number {
  const lastMs = lastCompletedVisitMs.get(projectId);
  return Math.max(0, nowMs - (lastMs ?? earliestTrackVisitMs));
}

/*
 * Computes the Tier 2 adaptive information-value score for each eligible
 * project by fitting the room's current Phase 1 comparisons via WASM.
 * Value = (boundary uncertainty + top anchor) * (variance reduction) * (unseen-pair bonus).
 */
async function computeTier2Scores(
  params: Tier2ScoreParams,
): Promise<Map<string, number>> {
  const {
    trackProjects,
    eligible,
    projectIndexById,
    judgeCount,
    comparisons,
    visitedByJudgeIdx,
    previousProjectId,
    seenPairs,
    seedMs,
  } = params;

  const scores = new Map<string, number>();
  if (comparisons.length === 0 || trackProjects.length === 0) {
    for (const p of eligible) {
      scores.set(p.id, 1);
    }
    return scores;
  }

  const trackData: TrackData = {
    projectCount: trackProjects.length,
    judgeCount,
    comparisons,
    visited: visitedByJudgeIdx,
    podium: Array.from({ length: judgeCount }, () => []),
  };

  // Phase 1 snapshots hold gamma_j = 1 for judges with < 6 comparisons and use phi = 1.
  const fit = await fitTrackRanking(trackData, { isPhase1Snapshot: true });
  const uncertainty = await computeTrackUncertainty(trackData, fit, {
    computePhi: false,
    seed: BigInt(seedMs),
  });

  const n = trackProjects.length;
  const prevIdx = previousProjectId
    ? (projectIndexById.get(previousProjectId) ?? null)
    : null;

  for (const p of eligible) {
    const pIdx = projectIndexById.get(p.id);
    if (pIdx === undefined) {
      scores.set(p.id, 0);
      continue;
    }

    // 4*q*(1-q) peaks on the top-3 boundary (q = 0.5); alpha_anchor*q keeps leaders active as anchors.
    const q = uncertainty.topKProbabilities[pIdx] ?? 0;
    const boundaryAndAnchor =
      TIER2_EPSILON + 4 * q * (1 - q) + TIER2_ALPHA_ANCHOR * q;

    let infoFactor: number;
    let unseenBonus = 1;

    if (prevIdx === null) {
      // On a judge's first table there is no comparison partner, so fall back to marginal SD.
      const varianceP = Math.max(0, uncertainty.sigma[pIdx * n + pIdx]);
      infoFactor = Math.sqrt(varianceP);
    } else {
      const delta = fit.theta[pIdx] - fit.theta[prevIdx] + fit.beta0;
      // Contrast variance Var(theta_p - theta_prev) = Sigma_pp + Sigma_prev,prev - 2*Sigma_p,prev.
      const sigmaDeltaSq = Math.max(
        0,
        uncertainty.sigma[pIdx * n + pIdx] +
          uncertainty.sigma[prevIdx * n + prevIdx] -
          2 * uncertainty.sigma[pIdx * n + prevIdx],
      );
      const fisher = orderedLogisticFisherInfo(delta, TIER2_TAU_0);
      const fisherVar = fisher * sigmaDeltaSq;
      // Fractional variance reduction under a rank-1 Laplace update, floored by alpha_pos.
      infoFactor =
        TIER2_ALPHA_POS + (1 - TIER2_ALPHA_POS) * (fisherVar / (1 + fisherVar));

      if (
        previousProjectId !== null &&
        !seenPairs.has(pairKey(p.id, previousProjectId))
      ) {
        unseenBonus = 1 + TIER2_ETA_NEW;
      }
    }

    scores.set(p.id, boundaryAndAnchor * infoFactor * unseenBonus);
  }

  return scores;
}

/*
 * Tier 1 (minimum views floor): groups projects with v_p < 3 by ascending
 * view count, tie-breaking by largest wait time w_p and then Tier 2 value.
 */
async function orderTier1Candidates({
  tier1Candidates,
  completedViewCount,
  lastCompletedVisitMs,
  earliestTrackVisitMs,
  nowMs,
  tier2Params,
}: {
  tier1Candidates: readonly ProjectSelect[];
  completedViewCount: ReadonlyMap<string, number>;
  lastCompletedVisitMs: ReadonlyMap<string, number>;
  earliestTrackVisitMs: number;
  nowMs: number;
  tier2Params: Tier2ScoreParams;
}): Promise<ProjectSelect[]> {
  const byViews = new Map<number, ProjectSelect[]>();
  for (const p of tier1Candidates) {
    const views = completedViewCount.get(p.id) ?? 0;
    const list = byViews.get(views);
    if (list) {
      list.push(p);
    } else {
      byViews.set(views, [p]);
    }
  }

  let cachedTier2Scores: Map<string, number> | null = null;
  const ordered: ProjectSelect[] = [];

  for (const [, bucket] of Array.from(byViews.entries()).sort(
    ([a], [b]) => a - b,
  )) {
    const sortedByWait = [...bucket].sort(
      (a, b) =>
        getProjectWaitMs(
          b.id,
          lastCompletedVisitMs,
          earliestTrackVisitMs,
          nowMs,
        ) -
        getProjectWaitMs(
          a.id,
          lastCompletedVisitMs,
          earliestTrackVisitMs,
          nowMs,
        ),
    );
    const maxWait = getProjectWaitMs(
      sortedByWait[0].id,
      lastCompletedVisitMs,
      earliestTrackVisitMs,
      nowMs,
    );
    const waitThreshold = maxWait > 0 ? maxWait * NEAR_TIE_RATIO : 0;

    const nearMaxWait: ProjectSelect[] = [];
    const shorterWait: ProjectSelect[] = [];
    for (const p of sortedByWait) {
      const waitMs = getProjectWaitMs(
        p.id,
        lastCompletedVisitMs,
        earliestTrackVisitMs,
        nowMs,
      );
      if (waitMs >= waitThreshold) {
        nearMaxWait.push(p);
      } else {
        shorterWait.push(p);
      }
    }

    // Only invoke the WASM Tier 2 scorer when multiple near-max-wait candidates need tie-breaking.
    if (nearMaxWait.length > 1 && tier2Params.comparisons.length > 0) {
      if (!cachedTier2Scores) {
        cachedTier2Scores = await computeTier2Scores(tier2Params);
      }
      const scores = cachedTier2Scores;
      ordered.push(
        ...orderWithNearTieJitter(nearMaxWait, (p) => scores.get(p.id) ?? 0),
      );
    } else {
      shuffleInPlace(nearMaxWait);
      ordered.push(...nearMaxWait);
    }
    ordered.push(...shorterWait);
  }

  return ordered;
}

/*
 * Tier 2 (information value): ranks eligible projects by adaptive value score.
 * If the comparison graph is disconnected, candidates that bridge the judge's
 * previous project to another component are prioritized first.
 */
async function orderTier2Candidates({
  eligible,
  projectIndexById,
  previousProjectId,
  componentParent,
  tier2Params,
}: {
  eligible: readonly ProjectSelect[];
  projectIndexById: ReadonlyMap<string, number>;
  previousProjectId: string | null;
  componentParent: Int32Array;
  tier2Params: Tier2ScoreParams;
}): Promise<ProjectSelect[]> {
  const tier2Scores = await computeTier2Scores(tier2Params);
  const prevIdx = previousProjectId
    ? (projectIndexById.get(previousProjectId) ?? null)
    : null;

  if (countDisjointComponents(componentParent) > 1 && prevIdx !== null) {
    const prevRoot = findComponentRoot(componentParent, prevIdx);
    const bridging: ProjectSelect[] = [];
    const sameComponent: ProjectSelect[] = [];
    for (const p of eligible) {
      const pIdx = projectIndexById.get(p.id);
      if (
        pIdx !== undefined &&
        findComponentRoot(componentParent, pIdx) !== prevRoot
      ) {
        bridging.push(p);
      } else {
        sameComponent.push(p);
      }
    }
    return [
      ...orderWithNearTieJitter(bridging, (p) => tier2Scores.get(p.id) ?? 0),
      ...orderWithNearTieJitter(
        sameComponent,
        (p) => tier2Scores.get(p.id) ?? 0,
      ),
    ];
  }

  return orderWithNearTieJitter(eligible, (p) => tier2Scores.get(p.id) ?? 0);
}

/*
 * Attempts to acquire a table lock atomically on candidates in priority order.
 * If another judge wins the race on a candidate, the conditional UPDATE updates
 * zero rows and we immediately fall through to the next candidate.
 */
async function acquireLockAndCreateVisit({
  candidates,
  judgeId,
  visitType,
  previousProjectId,
}: {
  candidates: readonly ProjectSelect[];
  judgeId: string;
  visitType: ProjectVisitType;
  previousProjectId: string | null;
}): Promise<ProjectSelect | null> {
  const attempts = Math.min(candidates.length, MAX_LOCK_RETRIES);
  for (let i = 0; i < attempts; i++) {
    const candidate = candidates[i];
    const lockedProject = await db.transaction(async (tx) => {
      const lockNow = new Date();
      const lockExpiresAt = new Date(
        lockNow.getTime() + constants.judgeLockDuration,
      );
      const [updated] = await tx
        .update(projectTable)
        .set({
          currentJudgeId: judgeId,
          judgeLockExpiresAt: lockExpiresAt,
          isPrioritized: sql`CASE WHEN ${projectTable.isPrioritized} AND ${projectTable.priorityVisitsRemaining} IS NOT NULL AND ${projectTable.priorityVisitsRemaining} <= 1 THEN false ELSE ${projectTable.isPrioritized} END`,
          priorityVisitsRemaining: sql`CASE WHEN ${projectTable.isPrioritized} AND ${projectTable.priorityVisitsRemaining} IS NOT NULL THEN CASE WHEN ${projectTable.priorityVisitsRemaining} <= 1 THEN NULL ELSE ${projectTable.priorityVisitsRemaining} - 1 END ELSE ${projectTable.priorityVisitsRemaining} END`,
        })
        .where(
          and(
            eq(projectTable.id, candidate.id),
            eq(projectTable.isAbsent, false),
            eq(projectTable.isDisqualified, false),
            or(
              isNull(projectTable.currentJudgeId),
              lte(projectTable.judgeLockExpiresAt, lockNow),
            ),
          ),
        )
        .returning();

      if (!updated) {
        return null;
      }

      await tx.insert(projectVisitTable).values({
        previousProjectId: visitType === "TRACK" ? previousProjectId : null,
        currentProjectId: updated.id,
        judgeId,
        type: visitType,
        status: "BUSY",
      });

      return updated;
    });

    if (lockedProject) {
      return lockedProject;
    }
  }
  return null;
}

async function routeSponsorJudge(
  judgeId: string,
  sponsorAssignmentId: string,
  isRehearsal: boolean,
): Promise<ProjectSelect> {
  const now = new Date();

  // Fetch all active entrants and their visits in 2 parallel SQL queries.
  const [challengeProjects, challengeVisits] = await Promise.all([
    db
      .select()
      .from(projectTable)
      .where(
        and(
          arrayContains(projectTable.challengeIds, [sponsorAssignmentId]),
          eq(projectTable.isDemo, isRehearsal),
          eq(projectTable.isAbsent, false),
          eq(projectTable.isDisqualified, false),
        ),
      ),
    db
      .select({
        currentProjectId: projectVisitTable.currentProjectId,
        judgeId: projectVisitTable.judgeId,
        type: projectVisitTable.type,
        status: projectVisitTable.status,
        judgeSponsorAssignmentId: judgeInfoTable.sponsorAssignmentId,
      })
      .from(projectVisitTable)
      .innerJoin(
        projectTable,
        eq(projectVisitTable.currentProjectId, projectTable.id),
      )
      .innerJoin(
        judgeInfoTable,
        eq(projectVisitTable.judgeId, judgeInfoTable.id),
      )
      .where(arrayContains(projectTable.challengeIds, [sponsorAssignmentId])),
  ]);

  const visitedByThisJudge = new Set<string>();
  const sponsorVisitCountByProject = new Map<string, number>();

  for (const visit of challengeVisits) {
    // Respect the unique (judgeId, currentProjectId) constraint across all visit types/statuses.
    if (visit.judgeId === judgeId) {
      visitedByThisJudge.add(visit.currentProjectId);
    }
    if (
      visit.type === "SPONSOR" &&
      visit.judgeSponsorAssignmentId === sponsorAssignmentId &&
      (visit.status === "COMPLETED" || visit.status === "BUSY")
    ) {
      sponsorVisitCountByProject.set(
        visit.currentProjectId,
        (sponsorVisitCountByProject.get(visit.currentProjectId) ?? 0) + 1,
      );
    }
  }

  const eligible = challengeProjects.filter(
    (p) =>
      !visitedByThisJudge.has(p.id) &&
      (p.currentJudgeId === null ||
        (p.judgeLockExpiresAt !== null && p.judgeLockExpiresAt <= now)),
  );

  if (eligible.length === 0) {
    throw new Error(
      "No eligible sponsor projects are currently available. Please try again soon.",
    );
  }

  // Group by sponsor visit count ascending so unvisited entrants are seen first, shuffling ties.
  const buckets = new Map<number, ProjectSelect[]>();
  for (const p of eligible) {
    const count = sponsorVisitCountByProject.get(p.id) ?? 0;
    const list = buckets.get(count);
    if (list) {
      list.push(p);
    } else {
      buckets.set(count, [p]);
    }
  }

  const orderedCandidates = liftPrioritizedCandidates(
    Array.from(buckets.entries())
      .sort(([a], [b]) => a - b)
      .flatMap(([, list]) => shuffleInPlace(list)),
    (id) => sponsorVisitCountByProject.get(id) ?? 0,
  );

  const locked = await acquireLockAndCreateVisit({
    candidates: orderedCandidates,
    judgeId,
    visitType: "SPONSOR",
    previousProjectId: null,
  });

  if (!locked) {
    throw new Error(
      "Could not lock an available sponsor project right now. Please try again soon.",
    );
  }
  return locked;
}

async function routeTrackJudge(
  judgeId: string,
  track: EventTrack,
  isRehearsal: boolean,
): Promise<ProjectSelect> {
  const now = new Date();
  const nowMs = now.getTime();

  // Fetch all projects and visits for this room in parallel (2 SQL queries total).
  const [trackProjects, trackVisits] = await Promise.all([
    db
      .select()
      .from(projectTable)
      .where(
        and(
          eq(projectTable.track, track),
          eq(projectTable.isDemo, isRehearsal),
        ),
      ),
    db
      .select({
        currentProjectId: projectVisitTable.currentProjectId,
        previousProjectId: projectVisitTable.previousProjectId,
        judgeId: projectVisitTable.judgeId,
        rating: projectVisitTable.rating,
        type: projectVisitTable.type,
        status: projectVisitTable.status,
        createdAt: projectVisitTable.createdAt,
      })
      .from(projectVisitTable)
      .innerJoin(
        projectTable,
        eq(projectVisitTable.currentProjectId, projectTable.id),
      )
      .where(eq(projectTable.track, track)),
  ]);

  const projectIndexById = new Map<string, number>();
  for (let i = 0; i < trackProjects.length; i++) {
    projectIndexById.set(trackProjects[i].id, i);
  }

  const visitedByThisJudge = new Set<string>();
  const completedViewCount = new Map<string, number>();
  const lastCompletedVisitMs = new Map<string, number>();
  const seenPairs = new Set<string>();

  let earliestTrackVisitMs = nowMs;
  let previousProjectId: string | null = null;
  let previousVisitMs = -1;

  const judgeIndexById = new Map<string, number>();
  const visitedByJudgeIdx: number[][] = [];
  const visitedSetByJudgeIdx: Set<number>[] = [];
  const comparisons: TrackComparison[] = [];
  const componentParent = createDisjointSet(trackProjects.length);

  for (const visit of trackVisits) {
    // Any existing visit row for this judge blocks re-visiting due to the unique index.
    if (visit.judgeId === judgeId) {
      visitedByThisJudge.add(visit.currentProjectId);
    }

    if (visit.type !== "TRACK") {
      continue;
    }

    const visitMs = visit.createdAt.getTime();
    if (visitMs < earliestTrackVisitMs) {
      earliestTrackVisitMs = visitMs;
    }

    // Only COMPLETED track visits count as views or comparison edges.
    if (visit.status !== "COMPLETED") {
      continue;
    }

    completedViewCount.set(
      visit.currentProjectId,
      (completedViewCount.get(visit.currentProjectId) ?? 0) + 1,
    );

    const prevLast = lastCompletedVisitMs.get(visit.currentProjectId) ?? -1;
    if (visitMs > prevLast) {
      lastCompletedVisitMs.set(visit.currentProjectId, visitMs);
    }

    if (visit.judgeId === judgeId && visitMs > previousVisitMs) {
      previousVisitMs = visitMs;
      previousProjectId = visit.currentProjectId;
    }

    const currIdx = projectIndexById.get(visit.currentProjectId);
    if (currIdx === undefined) {
      continue;
    }

    // Assign dense 0..J-1 judge indices for the WASM ranking solver.
    let jIdx = judgeIndexById.get(visit.judgeId);
    if (jIdx === undefined) {
      jIdx = judgeIndexById.size;
      judgeIndexById.set(visit.judgeId, jIdx);
      visitedByJudgeIdx.push([]);
      visitedSetByJudgeIdx.push(new Set());
    }
    if (!visitedSetByJudgeIdx[jIdx].has(currIdx)) {
      visitedSetByJudgeIdx[jIdx].add(currIdx);
      visitedByJudgeIdx[jIdx].push(currIdx);
    }

    if (visit.previousProjectId && isComparisonRating(visit.rating)) {
      const prevIdx = projectIndexById.get(visit.previousProjectId);
      if (prevIdx !== undefined && prevIdx !== currIdx) {
        comparisons.push({
          judge: jIdx,
          projectA: currIdx,
          projectB: prevIdx,
          rating: visit.rating,
        });
        seenPairs.add(pairKey(visit.currentProjectId, visit.previousProjectId));
        unionComponents(componentParent, currIdx, prevIdx);
      }
    }
  }

  // Eligible set E_j: non-absent, non-disqualified, not yet visited by this judge, and unlocked (or lock expired).
  const eligible = trackProjects.filter(
    (p) =>
      !(p.isAbsent || p.isDisqualified || visitedByThisJudge.has(p.id)) &&
      (p.currentJudgeId === null ||
        (p.judgeLockExpiresAt !== null && p.judgeLockExpiresAt <= now)),
  );

  if (eligible.length === 0) {
    throw new Error(
      "No eligible projects are currently available in your track. Please try again soon.",
    );
  }

  const tier2Params: Tier2ScoreParams = {
    trackProjects,
    eligible,
    projectIndexById,
    judgeCount: judgeIndexById.size,
    comparisons,
    visitedByJudgeIdx,
    previousProjectId,
    seenPairs,
    seedMs: nowMs,
  };

  let orderedCandidates: ProjectSelect[];

  // Tier 1 (first priority): minimum views floor (v_p < 3).
  const tier1Candidates = eligible.filter(
    (p) => (completedViewCount.get(p.id) ?? 0) < MIN_VIEWS_FLOOR,
  );
  if (tier1Candidates.length > 0) {
    orderedCandidates = await orderTier1Candidates({
      tier1Candidates,
      completedViewCount,
      lastCompletedVisitMs,
      earliestTrackVisitMs,
      nowMs,
      tier2Params,
    });
  } else {
    // Tier 0 (second priority): post-minimum anti-starvation (v_p >= 3 and w_p >= 35 min).
    const tier0Candidates = eligible.filter(
      (p) =>
        getProjectWaitMs(
          p.id,
          lastCompletedVisitMs,
          earliestTrackVisitMs,
          nowMs,
        ) >= ANTI_STARVATION_WAIT_MS,
    );
    if (tier0Candidates.length > 0) {
      orderedCandidates = orderWithNearTieJitter(tier0Candidates, (p) =>
        getProjectWaitMs(
          p.id,
          lastCompletedVisitMs,
          earliestTrackVisitMs,
          nowMs,
        ),
      );
    } else {
      // Tier 2 (third priority): adaptive information value + connectivity bridging.
      orderedCandidates = await orderTier2Candidates({
        eligible,
        projectIndexById,
        previousProjectId,
        componentParent,
        tier2Params,
      });
    }
  }

  const prioritizedOrdered = liftPrioritizedCandidates(
    orderedCandidates,
    (id) => completedViewCount.get(id) ?? 0,
  );

  const locked = await acquireLockAndCreateVisit({
    candidates: prioritizedOrdered,
    judgeId,
    visitType: "TRACK",
    previousProjectId,
  });

  if (!locked) {
    throw new Error(
      "Could not lock an available project right now. Please try again soon.",
    );
  }
  return locked;
}

export type NextProjectResult =
  | {
      success: true;
      status: "ASSIGNED";
      project: ProjectSelect;
    }
  | {
      success: true;
      status: "PODIUM";
    }
  | {
      success: false;
      error: string;
    };

export async function getNextProject(): Promise<NextProjectResult> {
  const judgeInfo = await getAuthenticatedJudge();

  if (!judgeInfo.isPresent) {
    return {
      success: false,
      error: "You must check in before requesting a project.",
    };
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
        error: "Judging configuration not found, please contact a volunteer.",
      };
    }
    if (judgingConfig.isPaused) {
      return {
        success: false,
        error:
          "Judging is currently paused. Please wait for an organizer announcement.",
      };
    }
    if (judgingConfig.phase === "PODIUM") {
      return { success: true, status: "PODIUM" };
    }
    if (
      judgingConfig.phase === "NOT_STARTED" ||
      judgingConfig.phase === "CHECK_IN"
    ) {
      return {
        success: false,
        error:
          "Main expo judging has not started yet. Please press this button once organizers announce that judging has begun.",
      };
    }
    if (judgingConfig.phase !== "MAIN_EXPO") {
      return {
        success: false,
        error:
          "Main expo judging has concluded. Please check with a volunteer for next steps.",
      };
    }

    /*
     * If the judge already holds a project lock, return it immediately when active.
     * If the lease expired but nobody else claimed the table yet, renew it atomically.
     */
    if (
      judgeInfo.currentlyJudgingProject &&
      judgeInfo.currentlyJudgingProject.isDemo === judgingConfig.isRehearsal &&
      !judgeInfo.currentlyJudgingProject.isAbsent &&
      !judgeInfo.currentlyJudgingProject.isDisqualified
    ) {
      const now = new Date();
      const current = judgeInfo.currentlyJudgingProject;
      if (current.judgeLockExpiresAt && current.judgeLockExpiresAt > now) {
        return { success: true, status: "ASSIGNED", project: current };
      }
      const [renewed] = await db
        .update(projectTable)
        .set({
          judgeLockExpiresAt: new Date(
            now.getTime() + constants.judgeLockDuration,
          ),
        })
        .where(
          and(
            eq(projectTable.id, current.id),
            eq(projectTable.currentJudgeId, judgeInfo.id),
            eq(projectTable.isAbsent, false),
            eq(projectTable.isDisqualified, false),
          ),
        )
        .returning();
      if (renewed) {
        return { success: true, status: "ASSIGNED", project: renewed };
      }
    }

    let assignedProject: ProjectSelect;
    if (judgeInfo.track === null) {
      if (judgeInfo.sponsorAssignmentId) {
        assignedProject = await routeSponsorJudge(
          judgeInfo.id,
          judgeInfo.sponsorAssignmentId,
          judgingConfig.isRehearsal,
        );
      } else {
        return {
          success: false,
          error: "Judge does not have a track or sponsor challenge assigned.",
        };
      }
    } else {
      assignedProject = await routeTrackJudge(
        judgeInfo.id,
        judgeInfo.track,
        judgingConfig.isRehearsal,
      );
    }

    revalidatePath("/judging");
    return { success: true, status: "ASSIGNED", project: assignedProject };
  } catch (err) {
    return {
      success: false,
      error:
        err instanceof Error
          ? err.message
          : "Could not assign a project right now. Please try again soon.",
    };
  }
}
