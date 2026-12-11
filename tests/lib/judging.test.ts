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
  describe("input validation", () => {
    test("computeTrackUncertainty rejects mismatched fit array lengths", async () => {
      const data = buildClearOrderTrackData();
      const badFit = {
        theta: [0, 0], // wrong length (expected 6)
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

    test("computeChallengeBlup rejects mismatched challengeTotalEntrants length", async () => {
      const data: BlupData = {
        projectCount: 2,
        judgeCount: 1,
        challengeCount: 2,
        entrants: [{ challenge: 0, project: 0 }],
        observations: [],
        challengeTotalEntrants: [1], // expected 2
      };

      await expect(computeChallengeBlup(data)).rejects.toThrow(
        "challengeTotalEntrants length must match challengeCount",
      );
    });

    test("computeChallengeBlup rejects mismatched theta length", async () => {
      const data: BlupData = {
        projectCount: 3,
        judgeCount: 1,
        challengeCount: 1,
        entrants: [{ challenge: 0, project: 0 }],
        observations: [],
        theta: [0.5, 0.2], // expected 3
        challengeTotalEntrants: [1],
      };

      await expect(computeChallengeBlup(data)).rejects.toThrow(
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

  describe("fitTrackRanking (WASM)", () => {
    test.skipIf(!hasWasm)(
      "converges and recovers clear project quality ordering",
      async () => {
        const data = buildClearOrderTrackData();
        const result = await fitTrackRanking(data);

        expect(result.converged).toBe(true);
        expect(result.theta).toHaveLength(6);
        expect(result.gamma).toHaveLength(4);
        expect(result.tau).toHaveLength(4);
        expect(Number.isFinite(result.beta0)).toBe(true);
        expect(Number.isFinite(result.logPosterior)).toBe(true);

        // Strict quality ordering 0 > 1 > 2 > 3 > 4 > 5
        for (let i = 0; i < 5; i++) {
          expect(result.theta[i]).toBeGreaterThan(result.theta[i + 1]);
        }
        // Judge parameters within domain bounds: gamma in [0, 1], tau > 0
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
      "holds gamma = 1.0 during Phase 1 snapshots for judges below minObservations",
      async () => {
        const data = buildClearOrderTrackData(); // 5 comparisons per judge (< default 6)
        const result = await fitTrackRanking(data, { isPhase1Snapshot: true });

        expect(result.converged).toBe(true);
        for (const g of result.gamma) {
          expect(g).toBe(1);
        }
      },
    );

    test.skipIf(!hasWasm)(
      "downweights an inverted judge relative to consensus judges",
      async () => {
        // 8 projects so each judge has 7 comparisons (>= minObservations=6)
        const seq = [0, 1, 2, 3, 4, 5, 6, 7];
        const comparisons: TrackComparison[] = [];
        // Judges 0, 1, 2 agree on 0 > 1 > ... > 7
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
        // Judge 3 is completely inverted
        for (let i = 1; i < seq.length; i++) {
          comparisons.push({
            judge: 3,
            projectA: seq[i],
            projectB: seq[i - 1],
            rating: 2,
          });
        }

        const data: TrackData = {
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
        };

        const result = await fitTrackRanking(data);
        expect(result.converged).toBe(true);
        expect(result.gamma[3]).toBeLessThan(result.gamma[0]);
        expect(result.gamma[3]).toBeLessThan(result.gamma[1]);
        expect(result.gamma[3]).toBeLessThan(result.gamma[2]);
      },
    );

    test.skipIf(!hasWasm)(
      "handles a room with zero comparisons cleanly",
      async () => {
        const data: TrackData = {
          projectCount: 4,
          judgeCount: 2,
          comparisons: [],
          visited: [[], []],
          podium: [[], []],
        };

        const result = await fitTrackRanking(data);
        expect(result.converged).toBe(true);
        expect(result.theta).toEqual([0, 0, 0, 0]);
        expect(result.beta0).toBe(0);
      },
    );
  });

  describe("computeTrackUncertainty (WASM)", () => {
    test.skipIf(!hasWasm)(
      "is deterministic for a given seed and produces valid probabilities, covariance, and shortlist",
      async () => {
        const data = buildClearOrderTrackData();
        const fit = await fitTrackRanking(data);

        const first = await computeTrackUncertainty(data, fit, { seed: 12345n });
        const second = await computeTrackUncertainty(data, fit, {
          seed: 12345n,
        });

        expect(first).toEqual(second);

        // Top-3 probabilities sum to 3.0 and are in [0, 1]
        const probSum = first.topKProbabilities.reduce((a, b) => a + b, 0);
        expect(probSum).toBeCloseTo(3, 1);
        for (const p of first.topKProbabilities) {
          expect(p).toBeGreaterThanOrEqual(0);
          expect(p).toBeLessThanOrEqual(1);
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

        // Phi is clamped to [1.0, 2.5]
        expect(first.phi).toBeGreaterThanOrEqual(1.0);
        expect(first.phi).toBeLessThanOrEqual(2.5);

        // Shortlist is 4 or 5 projects and matches top of order
        expect(first.shortlistSize).toBeGreaterThanOrEqual(4);
        expect(first.shortlistSize).toBeLessThanOrEqual(5);
        expect(first.shortlist).toEqual(
          first.order.slice(0, first.shortlistSize),
        );
        // Top 3 true projects (0, 1, 2) should be on the shortlist
        expect(first.shortlist).toContain(0);
        expect(first.shortlist).toContain(1);
        expect(first.shortlist).toContain(2);
      },
    );

    test.skipIf(!hasWasm)(
      "sets phi = 1.0 when computePhi is false",
      async () => {
        const data = buildClearOrderTrackData();
        const fit = await fitTrackRanking(data);
        const result = await computeTrackUncertainty(data, fit, {
          seed: 99,
          computePhi: false,
        });

        expect(result.phi).toBe(1);
      },
    );
  });

  describe("computeChallengeBlup (WASM)", () => {
    test.skipIf(!hasWasm)(
      "ranks entrants by merit, adjusts for judge leniency, and applies size-adaptive advancement",
      async () => {
        // 4 projects in 2 challenges:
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
            // Judge 0 (generous: +1 higher across the board)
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

        // Generous judge 0 has higher leniency than harsher judge 1
        expect(result.judgeLeniency[0]).toBeGreaterThan(
          result.judgeLeniency[1],
        );

        // Size-adaptive advancement: 2 for challenge 0 (< 25), 3 for challenge 1 (>= 25)
        expect(result.advanceCount).toEqual([2, 3]);

        // Challenge 0 top 2 are projects 0 and 1
        expect(result.rank[0]).toBe(1);
        expect(result.rank[1]).toBe(2);
        expect(result.advanced[0]).toBe(true);
        expect(result.advanced[1]).toBe(true);
        expect(result.advanced[2]).toBe(false);
        expect(result.advanced[3]).toBe(false);

        // Challenge 1 top 3 are projects 0, 1, and 2
        expect(result.advanced[4]).toBe(true);
        expect(result.advanced[5]).toBe(true);
        expect(result.advanced[6]).toBe(true);
        expect(result.advanced[7]).toBe(false);
      },
    );

    test.skipIf(!hasWasm)(
      "flags entrants receiving zero integration from multiple judges",
      async () => {
        const data: BlupData = {
          projectCount: 2,
          judgeCount: 2,
          challengeCount: 1,
          entrants: [
            { challenge: 0, project: 0 },
            { challenge: 0, project: 1 },
          ],
          observations: [
            { judge: 0, challenge: 0, project: 0, integration: 3, execution: 3 },
            { judge: 1, challenge: 0, project: 0, integration: 3, execution: 3 },
            { judge: 0, challenge: 0, project: 1, integration: 0, execution: 3 },
            { judge: 1, challenge: 0, project: 1, integration: 0, execution: 3 },
          ],
          challengeTotalEntrants: [2],
        };

        const result = await computeChallengeBlup(data);

        expect(result.zeroIntegrationJudges[0]).toBe(0);
        expect(result.flagged[0]).toBe(false);
        expect(result.zeroIntegrationJudges[1]).toBe(2);
        expect(result.flagged[1]).toBe(true);
      },
    );
  });
});
