import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";
import {
  type BlupData,
  computeChallengeBlup,
  computeTrackUncertainty,
  fitTrackRanking,
  type TrackComparison,
  type TrackData,
} from "@/lib/judging";

const wasmVariant =
  process.env.NODE_ENV === "development" ? "dev" : "release";
const wasmPath = path.join(
  process.cwd(),
  "native",
  "judging",
  "build",
  wasmVariant,
  "judging.wasm",
);
const hasWasm = existsSync(wasmPath);

function buildClearOrderTrackData(): TrackData {
  // 6 projects with true quality order 0 > 1 > 2 > 3 > 4 > 5
  // 4 judges each visit all 6 projects and compare adjacent pairs in varied orders
  const orders = [
    [0, 1, 2, 3, 4, 5],
    [5, 4, 3, 2, 1, 0],
    [0, 2, 4, 1, 3, 5],
    [5, 3, 1, 4, 2, 0],
  ];
  const comparisons: TrackComparison[] = [];
  for (let judge = 0; judge < orders.length; judge++) {
    const seq = orders[judge];
    for (let i = 1; i < seq.length; i++) {
      const projectA = seq[i];
      const projectB = seq[i - 1];
      const diff = projectB - projectA; // positive means A is better than B
      const rating =
        diff >= 2 ? 2 : diff === 1 ? 1 : diff === -1 ? -1 : -2;
      comparisons.push({ judge, projectA, projectB, rating });
    }
  }
  return {
    projectCount: 6,
    judgeCount: 4,
    comparisons,
    visited: orders,
    podium: [
      [0, 1, 2, 3],
      [0, 1, 2, 3],
      [0, 1, 2, 3],
      [0, 1, 2, 3],
    ],
  };
}

describe("lib/judging", () => {
  describe("JS wrapper validation", () => {
    test("computeTrackUncertainty rejects mismatched fit array lengths", async () => {
      const data = buildClearOrderTrackData();
      const badFit = {
        theta: [0, 0], // expected 6
        gamma: [1, 1, 1, 1],
        tau: [1.2, 1.2, 1.2, 1.2],
        outerIterations: 1,
        beta0: 0,
        logPosterior: -10,
        converged: true,
      };

      await expect(
        computeTrackUncertainty(data, badFit, { seed: 42 }),
      ).rejects.toThrow(
        "fit array lengths must match data.projectCount and data.judgeCount",
      );
    });

    test("computeChallengeBlup rejects mismatched challengeTotalEntrants and theta lengths", async () => {
      const badTotals: BlupData = {
        projectCount: 2,
        judgeCount: 1,
        challengeCount: 2,
        entrants: [{ challenge: 0, project: 0 }],
        observations: [],
        challengeTotalEntrants: [1], // expected 2
      };
      await expect(computeChallengeBlup(badTotals)).rejects.toThrow(
        "challengeTotalEntrants length must match challengeCount",
      );

      const badTheta: BlupData = {
        projectCount: 3,
        judgeCount: 1,
        challengeCount: 1,
        entrants: [{ challenge: 0, project: 0 }],
        observations: [],
        theta: [0.5, 0.2], // expected 3
        challengeTotalEntrants: [1],
      };
      await expect(computeChallengeBlup(badTheta)).rejects.toThrow(
        "theta length must match projectCount",
      );
    });

    test.skipIf(!hasWasm)(
      "fitTrackRanking rejects visited/podium lengths that do not match judgeCount",
      async () => {
        const data: TrackData = {
          projectCount: 3,
          judgeCount: 2,
          comparisons: [],
          visited: [[0, 1]], // expected 2
          podium: [[0], [1]],
        };

        await expect(fitTrackRanking(data)).rejects.toThrow(
          "visited and podium arrays must match judgeCount",
        );
      },
    );
  });

  describe("fitTrackRanking", () => {
    test.skipIf(!hasWasm)(
      "converges and recovers strict project quality ordering with valid judge parameters",
      async () => {
        const data = buildClearOrderTrackData();
        const result = await fitTrackRanking(data);

        expect(result.converged).toBe(true);
        expect(result.theta).toHaveLength(6);
        expect(result.gamma).toHaveLength(4);
        expect(result.tau).toHaveLength(4);
        expect(Number.isFinite(result.beta0)).toBe(true);
        expect(Number.isFinite(result.logPosterior)).toBe(true);

        for (let i = 0; i < 5; i++) {
          expect(result.theta[i]).toBeGreaterThan(result.theta[i + 1]);
        }
        for (const g of result.gamma) {
          expect(g).toBeGreaterThanOrEqual(0);
          expect(g).toBeLessThanOrEqual(1);
        }
        for (const t of result.tau) {
          expect(t).toBeGreaterThan(0);
        }
      },
    );

    test.skipIf(!hasWasm)(
      "Phase 1 snapshot holds gamma = 1 below minObservations while still updating tau, and releases without snapshot",
      async () => {
        // 5 consensus judges + 1 inverted judge (judge 5) with 4 comparisons (< minObservations = 6)
        const base = buildClearOrderTrackData();
        const extraComparisons: TrackComparison[] = base.comparisons
          .filter((c) => c.judge < 2)
          .map((c) => ({ ...c, judge: c.judge + 3 }));
        const invertedComparisons: TrackComparison[] = base.comparisons
          .filter((c) => c.judge === 3)
          .slice(0, 4)
          .map((c) => ({
            ...c,
            judge: 5,
            rating: -c.rating as TrackComparison["rating"],
          }));
        const data: TrackData = {
          projectCount: base.projectCount,
          judgeCount: 6,
          comparisons: [
            ...base.comparisons.filter((c) => c.judge < 3),
            ...extraComparisons,
            ...invertedComparisons,
          ],
          visited: [
            ...base.visited.slice(0, 3),
            ...base.visited.slice(0, 2),
            base.visited[3],
          ],
          podium: [[], [], [], [], [], []],
        };

        const phase1 = await fitTrackRanking(data, { isPhase1Snapshot: true });
        expect(phase1.converged).toBe(true);
        expect(phase1.gamma[5]).toBe(1);
        expect(Math.abs(phase1.tau[5] - 1.2)).toBeGreaterThan(1e-4);

        const full = await fitTrackRanking(data, { isPhase1Snapshot: false });
        expect(full.converged).toBe(true);
        expect(full.gamma[5]).toBeLessThan(0.7);
      },
    );

    test.skipIf(!hasWasm)(
      "downweights an inverted judge relative to consensus judges",
      async () => {
        // 8 projects => 7 comparisons per judge (>= minObservations = 6)
        const seq = [0, 1, 2, 3, 4, 5, 6, 7];
        const comparisons: TrackComparison[] = [];
        for (let judge = 0; judge < 3; judge++) {
          for (let i = 1; i < seq.length; i++) {
            comparisons.push({
              judge,
              projectA: seq[i],
              projectB: seq[i - 1],
              rating: -2,
            });
          }
        }
        for (let i = 1; i < seq.length; i++) {
          comparisons.push({
            judge: 3,
            projectA: seq[i],
            projectB: seq[i - 1],
            rating: 2,
          });
        }

        const result = await fitTrackRanking({
          projectCount: 8,
          judgeCount: 4,
          comparisons,
          visited: [seq, seq, seq, seq],
          podium: [
            [0, 1, 2, 3],
            [0, 1, 2, 3],
            [0, 1, 2, 3],
            [7, 6, 5, 4],
          ],
        });

        expect(result.converged).toBe(true);
        expect(result.gamma[3]).toBeLessThan(0.3);
        expect(result.gamma[3]).toBeLessThan(result.gamma[0]);
      },
    );

    test.skipIf(!hasWasm)(
      "handles boundary rooms: podium-only, N=0, and J=0",
      async () => {
        // Podium-only: orders visited projects by podium; unobserved stays at prior mean 0
        const podiumOnly = await fitTrackRanking({
          projectCount: 5,
          judgeCount: 1,
          comparisons: [],
          visited: [[0, 1, 2]],
          podium: [[2, 0]],
        });
        expect(podiumOnly.converged).toBe(true);
        expect(podiumOnly.theta[2]).toBeGreaterThan(podiumOnly.theta[0]);
        expect(podiumOnly.theta[0]).toBeGreaterThan(podiumOnly.theta[1]);
        expect(Math.abs(podiumOnly.theta[3])).toBeLessThan(1e-12);

        // N = 0: judges stay at prior mode (gamma = 1, tau = 1.2)
        const emptyProjects = await fitTrackRanking({
          projectCount: 0,
          judgeCount: 2,
          comparisons: [],
          visited: [[], []],
          podium: [[], []],
        });
        expect(emptyProjects.theta).toEqual([]);
        expect(emptyProjects.gamma).toEqual([1, 1]);
        expect(emptyProjects.tau[0]).toBeCloseTo(1.2, 12);

        // J = 0: zero projects scored cleanly
        const emptyJudges = await fitTrackRanking({
          projectCount: 3,
          judgeCount: 0,
          comparisons: [],
          visited: [],
          podium: [],
        });
        expect(emptyJudges.theta).toEqual([0, 0, 0]);
        expect(emptyJudges.gamma).toEqual([]);
        expect(emptyJudges.tau).toEqual([]);
      },
    );

    test.skipIf(!hasWasm)(
      "stays finite under extreme small-tau config overrides and rejects invalid inputs/configs",
      async () => {
        const data = buildClearOrderTrackData();

        // Small-tau & weak-regularization stability
        const extreme = await fitTrackRanking(data, {
          config: { lambda: 1e-4, aTau: 1.01, bTau: 100.0 },
        });
        expect(Number.isFinite(extreme.logPosterior)).toBe(true);
        expect(extreme.tau.every((t) => Number.isFinite(t) && t > 1e-9)).toBe(
          true,
        );

        // Invalid config: aTau <= 1
        await expect(
          fitTrackRanking(data, { config: { aTau: 1.0 } }),
        ).rejects.toThrow("track_fit failed");

        // Invalid data: podium project outside visited set
        const badPodium: TrackData = {
          projectCount: 3,
          judgeCount: 1,
          comparisons: [],
          visited: [[0, 1]],
          podium: [[2]],
        };
        await expect(fitTrackRanking(badPodium)).rejects.toThrow(
          "track_fit failed",
        );

        // Invalid data: duplicate visited project
        const dupVisited: TrackData = {
          projectCount: 3,
          judgeCount: 1,
          comparisons: [],
          visited: [[0, 0]],
          podium: [[]],
        };
        await expect(fitTrackRanking(dupVisited)).rejects.toThrow(
          "track_fit failed",
        );

        // Invalid data: rating 0
        const badRating: TrackData = {
          ...data,
          comparisons: [
            {
              judge: 0,
              projectA: 1,
              projectB: 0,
              rating: 0 as unknown as TrackComparison["rating"],
            },
          ],
        };
        await expect(fitTrackRanking(badRating)).rejects.toThrow(
          "track_fit failed",
        );
      },
    );
  });

  describe("computeTrackUncertainty", () => {
    test.skipIf(!hasWasm)(
      "is deterministic per seed, varies across seeds, and satisfies probability, covariance, and shortlist invariants",
      async () => {
        const data = buildClearOrderTrackData();
        const fit = await fitTrackRanking(data);

        const first = await computeTrackUncertainty(data, fit, {
          seed: 12345n,
        });
        const second = await computeTrackUncertainty(data, fit, {
          seed: 12345n,
        });
        const otherSeed = await computeTrackUncertainty(data, fit, {
          seed: 999n,
        });

        expect(first).toEqual(second);
        expect(otherSeed.topKProbabilities).not.toEqual(
          first.topKProbabilities,
        );

        // Top-3 probabilities sum to 3.0 and order is sorted descending by q
        const probSum = first.topKProbabilities.reduce((a, b) => a + b, 0);
        expect(probSum).toBeCloseTo(3, 10);
        for (let i = 1; i < first.order.length; i++) {
          expect(
            first.topKProbabilities[first.order[i - 1]],
          ).toBeGreaterThanOrEqual(first.topKProbabilities[first.order[i]]);
        }

        // Covariance matrix is N x N, symmetric, with positive diagonal
        const n = data.projectCount;
        expect(first.sigma).toHaveLength(n * n);
        for (let i = 0; i < n; i++) {
          expect(first.sigma[i * n + i]).toBeGreaterThan(0);
          for (let j = i + 1; j < n; j++) {
            expect(first.sigma[i * n + j]).toBeCloseTo(
              first.sigma[j * n + i],
              10,
            );
          }
        }

        // Shortlist size, capture formula, and 5th-finalist threshold rule
        expect(first.phi).toBeGreaterThanOrEqual(1.0);
        expect(first.phi).toBeLessThanOrEqual(2.5);
        expect(first.shortlistSize).toBeGreaterThanOrEqual(4);
        expect(first.shortlistSize).toBeLessThanOrEqual(5);
        expect(first.shortlist).toEqual(
          first.order.slice(0, first.shortlistSize),
        );
        const expectedCapture =
          first.shortlist.reduce(
            (sum, p) => sum + first.topKProbabilities[p],
            0,
          ) / 3;
        expect(first.capture).toBeCloseTo(expectedCapture, 10);
        if (first.shortlistSize === 5) {
          const cap4 =
            first.order
              .slice(0, 4)
              .reduce((sum, p) => sum + first.topKProbabilities[p], 0) / 3;
          expect(cap4).toBeLessThan(0.95);
        }
        expect(first.shortlist).toContain(0);
        expect(first.shortlist).toContain(1);
        expect(first.shortlist).toContain(2);
      },
    );

    test.skipIf(!hasWasm)(
      "skips variance inflation when computePhi is false and clamps inflated phi at phiMax under correlated judge taste",
      async () => {
        const base = buildClearOrderTrackData();
        const baseFit = await fitTrackRanking(base);
        const noPhi = await computeTrackUncertainty(base, baseFit, {
          seed: 99,
          computePhi: false,
        });
        expect(noPhi.phi).toBe(1);
        expect(noPhi.phiNumerator).toBe(0);

        // Judges with strong opposing persistent preferences across repeated comparisons
        // produce raw phiNumerator / phiDenominator > phiMax and clamp at phiMax.
        const orders = [
          [0, 1, 2, 3, 4, 5],
          [5, 4, 3, 2, 1, 0],
          [0, 2, 4, 1, 3, 5],
          [5, 3, 1, 4, 2, 0],
        ];
        const comparisons: TrackComparison[] = [];
        const podium: number[][] = [];
        for (let judge = 0; judge < 6; judge++) {
          const seq = orders[judge % orders.length];
          const flip = judge % 2 === 0 ? 1 : -1;
          for (let rep = 0; rep < 3; rep++) {
            for (let i = 1; i < seq.length; i++) {
              const rating = (
                flip * (seq[i - 1] > seq[i] ? 2 : -2)
              ) as TrackComparison["rating"];
              comparisons.push({
                judge,
                projectA: seq[i],
                projectB: seq[i - 1],
                rating,
              });
            }
          }
          podium.push(flip === 1 ? [0, 1, 2, 3] : [5, 4, 3, 2]);
        }
        const polarized: TrackData = {
          projectCount: 6,
          judgeCount: 6,
          comparisons,
          visited: Array.from({ length: 6 }, (_, j) => orders[j % orders.length]),
          podium,
        };
        const polarizedFit = await fitTrackRanking(polarized);
        const clamped = await computeTrackUncertainty(polarized, polarizedFit, {
          seed: 42n,
          config: { phiMax: 1.8 },
        });
        expect(clamped.phiNumerator / clamped.phiDenominator).toBeGreaterThan(
          1.0,
        );
        expect(clamped.phi).toBeGreaterThan(1.0);
        expect(clamped.phi).toBeLessThanOrEqual(1.8);
      },
    );

    test.skipIf(!hasWasm)(
      "handles small (N <= kTop), empty (N = 0), and invalid config/fit edge cases",
      async () => {
        // N = 3 <= kTop: all q = 1, capture = 1, shortlistSize = 3, ties break by theta
        const tiny: TrackData = {
          projectCount: 3,
          judgeCount: 2,
          comparisons: [
            { judge: 0, projectA: 1, projectB: 0, rating: -2 },
            { judge: 0, projectA: 2, projectB: 1, rating: -1 },
            { judge: 1, projectA: 0, projectB: 2, rating: 2 },
          ],
          visited: [
            [0, 1, 2],
            [2, 0, 1],
          ],
          podium: [
            [0, 1, 2],
            [0, 1, 2],
          ],
        };
        const tinyFit = await fitTrackRanking(tiny);
        const tinyUnc = await computeTrackUncertainty(tiny, tinyFit, {
          seed: 7n,
        });
        expect(tinyUnc.shortlistSize).toBe(3);
        expect(tinyUnc.topKProbabilities).toEqual([1, 1, 1]);
        expect(tinyUnc.capture).toBe(1);
        expect(tinyFit.theta[tinyUnc.order[0]]).toBeGreaterThanOrEqual(
          tinyFit.theta[tinyUnc.order[1]],
        );
        expect(tinyFit.theta[tinyUnc.order[1]]).toBeGreaterThanOrEqual(
          tinyFit.theta[tinyUnc.order[2]],
        );

        // N = 0
        const empty: TrackData = {
          projectCount: 0,
          judgeCount: 1,
          comparisons: [],
          visited: [[]],
          podium: [[]],
        };
        const emptyFit = await fitTrackRanking(empty);
        const emptyUnc = await computeTrackUncertainty(empty, emptyFit, {
          seed: 7n,
        });
        expect(emptyUnc.shortlistSize).toBe(0);
        expect(emptyUnc.shortlist).toEqual([]);
        expect(emptyUnc.sigma).toEqual([]);

        // Invalid phiMax < 1
        await expect(
          computeTrackUncertainty(tiny, tinyFit, {
            seed: 1,
            config: { phiMax: 0.5 },
          }),
        ).rejects.toThrow("track_uncertainty failed");

        // Out-of-range gamma > 1
        await expect(
          computeTrackUncertainty(
            tiny,
            { ...tinyFit, gamma: [1.5, 1.0] },
            { seed: 1 },
          ),
        ).rejects.toThrow("track_uncertainty failed");
      },
    );
  });

  describe("computeChallengeBlup", () => {
    test.skipIf(!hasWasm)(
      "ranks entrants by merit, adjusts for judge leniency, and applies size-adaptive advancement",
      async () => {
        // Challenge 0 has 10 total entrants (< 25 -> advance top 2)
        // Challenge 1 has 30 total entrants (>= 25 -> advance top 3)
        const data: BlupData = {
          projectCount: 4,
          judgeCount: 2,
          challengeCount: 2,
          entrants: [
            { challenge: 0, project: 0 },
            { challenge: 0, project: 1 },
            { challenge: 0, project: 2 },
            { challenge: 0, project: 3 },
            { challenge: 1, project: 0 },
            { challenge: 1, project: 1 },
            { challenge: 1, project: 2 },
            { challenge: 1, project: 3 },
          ],
          observations: [
            // Judge 0 (generous)
            { judge: 0, challenge: 0, project: 0, integration: 3, execution: 3 },
            { judge: 0, challenge: 0, project: 1, integration: 2, execution: 3 },
            { judge: 0, challenge: 0, project: 2, integration: 2, execution: 1 },
            { judge: 0, challenge: 0, project: 3, integration: 1, execution: 1 },
            { judge: 0, challenge: 1, project: 0, integration: 3, execution: 3 },
            { judge: 0, challenge: 1, project: 1, integration: 2, execution: 3 },
            { judge: 0, challenge: 1, project: 2, integration: 2, execution: 2 },
            { judge: 0, challenge: 1, project: 3, integration: 1, execution: 1 },
            // Judge 1 (harsher)
            { judge: 1, challenge: 0, project: 0, integration: 2, execution: 3 },
            { judge: 1, challenge: 0, project: 1, integration: 2, execution: 2 },
            { judge: 1, challenge: 0, project: 2, integration: 1, execution: 1 },
            { judge: 1, challenge: 0, project: 3, integration: 0, execution: 1 },
            { judge: 1, challenge: 1, project: 0, integration: 2, execution: 3 },
            { judge: 1, challenge: 1, project: 1, integration: 2, execution: 2 },
            { judge: 1, challenge: 1, project: 2, integration: 1, execution: 1 },
            { judge: 1, challenge: 1, project: 3, integration: 0, execution: 1 },
          ],
          theta: [1.5, 0.8, 0.1, -1.0],
          challengeTotalEntrants: [10, 30],
        };

        const result = await computeChallengeBlup(data);

        expect(result.judgeLeniency[0]).toBeGreaterThan(
          result.judgeLeniency[1],
        );
        expect(result.advanceCount).toEqual([2, 3]);
        expect(result.rank[0]).toBe(1);
        expect(result.rank[1]).toBe(2);
        expect(result.advanced).toEqual([
          true,
          true,
          false,
          false,
          true,
          true,
          true,
          false,
        ]);
      },
    );

    test.skipIf(!hasWasm)(
      "enforces tie-breaking cascade (visited > merit > meanExecution > theta > project asc) and handles inactive challenges/judges",
      async () => {
        // Challenge 0 (total = 25 -> advances 3):
        //   e0 (I=1,X=3 -> y=4, meanX=3) beats e1,e2 (I=3,X=1 -> y=4, meanX=1) on meanExecution
        //   e2 (theta=0.9) beats e1 (theta=0.2) on theta
        //   e3 (visited, y=0 -> v<0) still ranks ahead of unvisited e4 (v=0, theta=10.0)
        // Challenge 1 (0 obs, 1 entrant, total = 10 -> advances min(2, 1) = 1):
        //   inactive challenge gets mu=0; zero-obs judge 1 gets u=0
        const data: BlupData = {
          projectCount: 5,
          judgeCount: 2,
          challengeCount: 2,
          entrants: [
            { challenge: 0, project: 0 },
            { challenge: 0, project: 1 },
            { challenge: 0, project: 2 },
            { challenge: 0, project: 3 },
            { challenge: 0, project: 4 },
            { challenge: 1, project: 0 },
          ],
          observations: [
            { judge: 0, challenge: 0, project: 0, integration: 1, execution: 3 },
            { judge: 0, challenge: 0, project: 1, integration: 3, execution: 1 },
            { judge: 0, challenge: 0, project: 2, integration: 3, execution: 1 },
            { judge: 0, challenge: 0, project: 3, integration: 0, execution: 0 },
          ],
          theta: [0.0, 0.2, 0.9, 5.0, 10.0],
          challengeTotalEntrants: [25, 10],
        };

        const withTheta = await computeChallengeBlup(data);
        expect(withTheta.challengeIntercepts[1]).toBe(0);
        expect(withTheta.judgeLeniency[1]).toBe(0);
        expect(withTheta.entrantMerit[3]).toBeLessThan(0);
        expect(withTheta.entrantMerit[4]).toBe(0);
        expect(withTheta.observationCount[4]).toBe(0);
        expect(withTheta.activeChallengeCount).toBe(1);
        expect(withTheta.activeEntrantCount).toBe(4);
        expect(withTheta.advanceCount).toEqual([3, 1]);
        expect(
          withTheta.order.slice(
            withTheta.challengeOffsets[0],
            withTheta.challengeOffsets[1],
          ),
        ).toEqual([0, 2, 1, 3, 4]);

        // Without theta, ties between e1 and e2 fall back to ascending project index
        const withoutTheta = await computeChallengeBlup({
          ...data,
          theta: null,
        });
        expect(
          withoutTheta.order.slice(
            withoutTheta.challengeOffsets[0],
            withoutTheta.challengeOffsets[1],
          ),
        ).toEqual([0, 1, 2, 3, 4]);
      },
    );

    test.skipIf(!hasWasm)(
      "handles an empty room and rejects invalid observations or duplicate entrants",
      async () => {
        const empty = await computeChallengeBlup({
          projectCount: 0,
          judgeCount: 0,
          challengeCount: 0,
          entrants: [],
          observations: [],
          challengeTotalEntrants: [],
        });
        expect(empty.activeChallengeCount).toBe(0);
        expect(empty.activeEntrantCount).toBe(0);
        expect(empty.order).toEqual([]);

        // Observation targeting a non-entrant
        await expect(
          computeChallengeBlup({
            projectCount: 2,
            judgeCount: 1,
            challengeCount: 1,
            entrants: [{ challenge: 0, project: 0 }],
            observations: [
              {
                judge: 0,
                challenge: 0,
                project: 1,
                integration: 2,
                execution: 2,
              },
            ],
            challengeTotalEntrants: [1],
          }),
        ).rejects.toThrow("challenge_blup failed");

        // Rubric score exceeding rubricMax (default 3)
        await expect(
          computeChallengeBlup({
            projectCount: 1,
            judgeCount: 1,
            challengeCount: 1,
            entrants: [{ challenge: 0, project: 0 }],
            observations: [
              {
                judge: 0,
                challenge: 0,
                project: 0,
                integration: 4,
                execution: 2,
              },
            ],
            challengeTotalEntrants: [1],
          }),
        ).rejects.toThrow("challenge_blup failed");

        // Duplicate (challenge, project) entrant pair
        await expect(
          computeChallengeBlup({
            projectCount: 1,
            judgeCount: 1,
            challengeCount: 1,
            entrants: [
              { challenge: 0, project: 0 },
              { challenge: 0, project: 0 },
            ],
            observations: [],
            challengeTotalEntrants: [1],
          }),
        ).rejects.toThrow("challenge_blup failed");
      },
    );
  });
});
