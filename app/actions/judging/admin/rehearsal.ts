"use server";

import { createId } from "@paralleldrive/cuid2";
import { and, eq, isNotNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import {
  getErrorMessage,
  getOrCreateJudgingConfig,
} from "@/app/actions/judging/admin/analysis";
import {
  auditLog as auditLogTable,
  challenge as challengeTable,
  type EventTrack,
  judgeInfo as judgeInfoTable,
  judgePodium as judgePodiumTable,
  judgingConfig as judgingConfigTable,
  judgingResult as judgingResultTable,
  project as projectTable,
  projectVisit as projectVisitTable,
} from "@/db/schema";
import { logAuditEvent } from "@/lib/auditLog";
import { auth, hasPermissions } from "@/lib/auth/auth";
import { db } from "@/lib/db";
import {
  type SetupJudgeInfoInput,
  type StartRehearsalInput,
  setupJudgeInfoInputSchema,
  startRehearsalInputSchema,
} from "@/types/schemas/judging";

const DEMO_ADJECTIVES = [
  "Atlas",
  "Beacon",
  "Cobalt",
  "Crimson",
  "Echo",
  "Ember",
  "Flux",
  "Helix",
  "Jayhawk",
  "Kinetic",
  "Lumen",
  "Meridian",
  "Nebula",
  "Nova",
  "Orbit",
  "Prism",
];

const DEMO_NOUNS = [
  "Bridge",
  "Canvas",
  "Compass",
  "Craft",
  "Engine",
  "Flow",
  "Forge",
  "Grid",
  "Harbor",
  "Hub",
  "Lens",
  "Matrix",
  "Navigator",
  "Pilot",
  "Scout",
  "Sync",
];

function shuffleArray<T>(items: readonly T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export async function startRehearsalMode(
  input: StartRehearsalInput,
): Promise<
  | { success: true; demoProjectCount: number }
  | { success: false; error: string }
> {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["manage"] });

  const parsed = startRehearsalInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid rehearsal options",
    };
  }

  try {
    const current = await getOrCreateJudgingConfig();
    if (current.isRehearsal) {
      return { success: false, error: "Rehearsal mode is already active" };
    }
    if (current.phase !== "NOT_STARTED" && current.phase !== "CHECK_IN") {
      return {
        success: false,
        error:
          "Rehearsal mode can only be started before Main Expo begins (Not Started or Check-In)",
      };
    }

    const [existingComparison] = await db
      .select({ id: projectVisitTable.id })
      .from(projectVisitTable)
      .where(isNotNull(projectVisitTable.rating))
      .limit(1);
    if (existingComparison) {
      return {
        success: false,
        error:
          "Rehearsal mode cannot be started after comparisons have already been made",
      };
    }

    const { keepRehearsalLogs } = parsed.data;
    const existingChallenges = await db.select().from(challengeTable);

    // Seed 32 synthetic demo projects (16 GENERAL, 16 THEME).
    const demoProjects: Array<{
      id: string;
      name: string;
      description: string;
      repoURL: string;
      location: string;
      track: EventTrack;
      challengeIds: string[];
      isAbsent: boolean;
      isDisqualified: boolean;
      isDemo: boolean;
    }> = [];

    for (let i = 0; i < 16; i++) {
      const adj = DEMO_ADJECTIVES[i % DEMO_ADJECTIVES.length];
      const noun = DEMO_NOUNS[i % DEMO_NOUNS.length];
      demoProjects.push({
        id: createId(),
        name: `[Demo] ${adj} ${noun}`,
        description: `Synthetic rehearsal project #${i + 1} in the General Track.`,
        repoURL: `https://github.com/hackku-demo/general-${i + 1}`,
        location: `DEMO-G${i + 1}`,
        track: "GENERAL",
        challengeIds: [],
        isAbsent: false,
        isDisqualified: false,
        isDemo: true,
      });
    }

    for (let i = 0; i < 16; i++) {
      const adj = DEMO_ADJECTIVES[(i + 5) % DEMO_ADJECTIVES.length];
      const noun = DEMO_NOUNS[(i + 7) % DEMO_NOUNS.length];
      demoProjects.push({
        id: createId(),
        name: `[Demo] ${adj} ${noun}`,
        description: `Synthetic rehearsal project #${i + 1} in the Theme Track.`,
        repoURL: `https://github.com/hackku-demo/theme-${i + 1}`,
        location: `DEMO-T${i + 1}`,
        track: "THEME",
        challengeIds: [],
        isAbsent: false,
        isDisqualified: false,
        isDemo: true,
      });
    }

    // Randomly enter demo projects into existing challenges so some qualify for Top 3 (>= 25)
    // and others only qualify for Top 2 (< 25) per room.
    for (let cIdx = 0; cIdx < existingChallenges.length; cIdx++) {
      const challenge = existingChallenges[cIdx];
      const targetEntrants =
        cIdx % 2 === 0
          ? 26 + Math.floor(Math.random() * 5) // 26-30 entrants -> Top 3 per room
          : 10 + Math.floor(Math.random() * 9); // 10-18 entrants -> Top 2 per room

      const chosen = shuffleArray(demoProjects).slice(
        0,
        Math.min(targetEntrants, demoProjects.length),
      );
      for (const proj of chosen) {
        proj.challengeIds.push(challenge.id);
      }
    }

    await db.transaction(async (tx) => {
      // Clean any stale demo rows first just in case.
      await tx.delete(projectTable).where(eq(projectTable.isDemo, true));
      await tx.delete(judgeInfoTable).where(eq(judgeInfoTable.isDemo, true));

      await tx.insert(projectTable).values(demoProjects);

      await tx
        .insert(judgingConfigTable)
        .values({
          id: "singleton",
          phase: "NOT_STARTED",
          isPaused: false,
          isRehearsal: true,
          keepRehearsalLogs,
          startedAt: null,
          phaseStartedAt: null,
          endedAt: null,
        })
        .onConflictDoUpdate({
          target: judgingConfigTable.id,
          set: {
            isRehearsal: true,
            keepRehearsalLogs,
          },
        });

      await logAuditEvent(
        {
          type: "judging_rehearsal",
          action: "START_REHEARSAL",
          actorId: session?.session.userId,
          targetType: "config",
          targetId: "singleton",
          summary: `Started rehearsal mode with ${demoProjects.length} demo projects (${keepRehearsalLogs ? "keeping" : "discarding"} logs on exit)`,
          metadata: {
            demoProjectCount: demoProjects.length,
            keepRehearsalLogs,
          },
        },
        tx,
      );
    });

    revalidatePath("/admin/judging");
    revalidatePath("/judging");
    revalidatePath("/judging/checkin");
    return { success: true, demoProjectCount: demoProjects.length };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Failed to start rehearsal mode"),
    };
  }
}

export async function addRehearsalJudge(
  input: SetupJudgeInfoInput,
): Promise<
  { success: true; judgeInfoId: string } | { success: false; error: string }
> {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["manage"] });

  const parsed = setupJudgeInfoInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid rehearsal judge input",
    };
  }

  try {
    const config = await getOrCreateJudgingConfig();
    if (!config.isRehearsal) {
      return {
        success: false,
        error: "Rehearsal judges can only be added while in Rehearsal Mode",
      };
    }

    const { userId, track, sponsorAssignmentId, isPresent } = parsed.data;
    const [targetUser, existingJudge] = await Promise.all([
      db.query.user.findFirst({
        where: { id: userId },
        columns: { id: true, name: true },
      }),
      db.query.judgeInfo.findFirst({
        where: { userId },
        columns: { id: true },
      }),
    ]);

    if (!targetUser) {
      return { success: false, error: "User not found" };
    }
    if (existingJudge) {
      return {
        success: false,
        error: "This user already has a judge profile",
      };
    }

    if (sponsorAssignmentId) {
      const challenge = await db.query.challenge.findFirst({
        where: { id: sponsorAssignmentId },
        columns: { id: true, isSponsor: true },
      });
      if (!challenge?.isSponsor) {
        return { success: false, error: "Invalid sponsor challenge" };
      }
    }

    const [created] = await db
      .insert(judgeInfoTable)
      .values({
        userId,
        track: track ?? null,
        sponsorAssignmentId: sponsorAssignmentId ?? null,
        isPresent: isPresent ?? true,
        isPanel: false,
        isDemo: true,
      })
      .returning({ id: judgeInfoTable.id });

    await logAuditEvent({
      type: "judging_rehearsal",
      action: "ADD_REHEARSAL_JUDGE",
      actorId: session?.session.userId,
      targetType: "judge",
      targetId: created.id,
      summary: `Added rehearsal judge "${targetUser.name}" (${track ?? "Sponsor"})`,
      metadata: { userId, track, sponsorAssignmentId },
    });

    revalidatePath("/admin/judging");
    revalidatePath("/judging");
    revalidatePath("/judging/checkin");
    return { success: true, judgeInfoId: created.id };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Failed to add rehearsal judge"),
    };
  }
}

export async function simulateRehearsalVisits(): Promise<
  { success: true; visitsCreated: number } | { success: false; error: string }
> {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["manage"] });

  try {
    const config = await getOrCreateJudgingConfig();
    if (!config.isRehearsal) {
      return {
        success: false,
        error: "Visit simulation is only available in Rehearsal Mode",
      };
    }

    const [demoProjects, allJudges, hackathonChallenges] = await Promise.all([
      db
        .select()
        .from(projectTable)
        .where(
          and(
            eq(projectTable.isDemo, true),
            eq(projectTable.isDisqualified, false),
          ),
        ),
      db.select().from(judgeInfoTable).where(eq(judgeInfoTable.isPanel, false)),
      db
        .select({ id: challengeTable.id })
        .from(challengeTable)
        .where(eq(challengeTable.isSponsor, false)),
    ]);

    const hackathonChallengeSet = new Set(hackathonChallenges.map((c) => c.id));
    const ratings = [-2, -1, 1, 2] as const;

    const visitInserts: Array<typeof projectVisitTable.$inferInsert> = [];
    const podiumInserts: Array<typeof judgePodiumTable.$inferInsert> = [];

    for (const track of ["GENERAL", "THEME"] as const) {
      const roomProjects = demoProjects.filter((p) => p.track === track);
      if (roomProjects.length === 0) {
        continue;
      }

      const presentJudges = allJudges.filter(
        (j) => j.track === track && j.isPresent,
      );
      const roomJudges =
        presentJudges.length > 0
          ? presentJudges
          : allJudges.filter((j) => j.track === track).slice(0, 6);

      // Assign synthetic latent quality so rankings have a realistic spread.
      const qualityByProjectId = new Map<string, number>();
      roomProjects.forEach((p, idx) => {
        qualityByProjectId.set(p.id, idx / Math.max(1, roomProjects.length));
      });

      for (const judge of roomJudges) {
        const visited = shuffleArray(roomProjects).slice(
          0,
          Math.min(6, roomProjects.length),
        );
        let prevProjectId: string | null = null;

        visited.forEach((proj, step) => {
          let rating: number | null = null;
          if (prevProjectId !== null) {
            const diff =
              (qualityByProjectId.get(proj.id) ?? 0.5) -
              (qualityByProjectId.get(prevProjectId) ?? 0.5);
            if (diff > 0.25) {
              rating = 2;
            } else if (diff >= 0) {
              rating = 1;
            } else if (diff > -0.25) {
              rating = -1;
            } else {
              rating = -2;
            }
          } else {
            rating = null;
          }

          const challengeRatings: Record<
            string,
            { integration: number; execution: number }
          > = {};
          for (const cid of proj.challengeIds ?? []) {
            if (hackathonChallengeSet.has(cid)) {
              const q = qualityByProjectId.get(proj.id) ?? 0.5;
              challengeRatings[cid] = {
                integration: Math.min(
                  3,
                  Math.max(0, Math.round(q * 2.5 + Math.random() * 0.8)),
                ),
                execution: Math.min(
                  3,
                  Math.max(0, Math.round(q * 2.5 + Math.random() * 0.8)),
                ),
              };
            }
          }

          visitInserts.push({
            previousProjectId: prevProjectId,
            currentProjectId: proj.id,
            judgeId: judge.id,
            rating:
              prevProjectId !== null
                ? (rating ?? ratings[step % ratings.length])
                : null,
            comment: `Simulated rehearsal note for ${proj.name}.`,
            challengeRatings:
              Object.keys(challengeRatings).length > 0
                ? challengeRatings
                : null,
            type: "TRACK",
            status: "COMPLETED",
            createdAt: new Date(Date.now() - (visited.length - step) * 60_000),
          });
          prevProjectId = proj.id;
        });

        const topVisited = [...visited]
          .sort(
            (a, b) =>
              (qualityByProjectId.get(b.id) ?? 0) -
              (qualityByProjectId.get(a.id) ?? 0),
          )
          .slice(0, Math.min(4, visited.length));

        topVisited.forEach((proj, idx) => {
          podiumInserts.push({
            projectId: proj.id,
            judgeId: judge.id,
            rank: idx + 1,
          });
        });
      }
    }

    if (visitInserts.length === 0) {
      return {
        success: false,
        error:
          "No track judges available to simulate visits. Add or check in at least one track judge first.",
      };
    }

    await db.transaction(async (tx) => {
      await tx
        .insert(projectVisitTable)
        .values(visitInserts)
        .onConflictDoNothing();
      if (podiumInserts.length > 0) {
        await tx
          .insert(judgePodiumTable)
          .values(podiumInserts)
          .onConflictDoNothing();
      }

      await logAuditEvent(
        {
          type: "judging_rehearsal",
          action: "SIMULATE_REHEARSAL_VISITS",
          actorId: session?.session.userId,
          targetType: "config",
          targetId: "singleton",
          summary: `Simulated ${visitInserts.length} rehearsal project visits and ${podiumInserts.length} podium entries`,
        },
        tx,
      );
    });

    revalidatePath("/admin/judging");
    return { success: true, visitsCreated: visitInserts.length };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Failed to simulate rehearsal visits"),
    };
  }
}

export async function resetAndExitRehearsalMode(): Promise<
  { success: true } | { success: false; error: string }
> {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["manage"] });

  try {
    const current = await getOrCreateJudgingConfig();
    if (!current.isRehearsal) {
      return { success: false, error: "Rehearsal mode is not active" };
    }

    await db.transaction(async (tx) => {
      // 1. Delete all demo judging results and demo projects (cascades visits, podiums, and flags).
      await tx
        .delete(judgingResultTable)
        .where(eq(judgingResultTable.isDemo, true));
      await tx.delete(projectTable).where(eq(projectTable.isDemo, true));

      // 2. Delete all temporary rehearsal judges and demo Finals panels.
      await tx.delete(judgeInfoTable).where(eq(judgeInfoTable.isDemo, true));

      // 3. Reset presence & podium lock on remaining real judges (keeping their assignments).
      await tx
        .update(judgeInfoTable)
        .set({
          isPresent: false,
          isPodiumLocked: false,
        })
        .where(eq(judgeInfoTable.isPanel, false));

      // 4. Reset judgingConfig back to NOT_STARTED.
      await tx
        .update(judgingConfigTable)
        .set({
          phase: "NOT_STARTED",
          isPaused: false,
          isRehearsal: false,
          keepRehearsalLogs: true,
          startedAt: null,
          phaseStartedAt: null,
          endedAt: null,
        })
        .where(eq(judgingConfigTable.id, "singleton"));

      // 5. Keep or discard rehearsal audit logs per admin choice.
      if (!current.keepRehearsalLogs) {
        await tx
          .delete(auditLogTable)
          .where(eq(auditLogTable.type, "judging_rehearsal"));
      } else {
        await logAuditEvent(
          {
            type: "judging_rehearsal",
            action: "END_REHEARSAL",
            actorId: session?.session.userId,
            targetType: "config",
            targetId: "singleton",
            summary: "Ended rehearsal mode and reset demo data",
          },
          tx,
        );
      }
    });

    revalidatePath("/admin/judging");
    revalidatePath("/judging");
    revalidatePath("/judging/checkin");
    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Failed to exit rehearsal mode"),
    };
  }
}
