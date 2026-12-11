import { and, eq, isNull, lte, or } from "drizzle-orm";
import { forbidden } from "next/navigation";
import type { RoomAndChallengeAnalysis } from "@/app/actions/judging/admin/analysis";
import { judging } from "@/constants";
import {
  type EventTrack,
  type JudgingConfigSelect,
  judgeInfo as judgeInfoTable,
  project as projectTable,
  projectVisit as projectVisitTable,
} from "@/db/schema";
import { logAuditEvent } from "@/lib/auditLog";
import { getAuthorizedSession } from "@/lib/auth/auth";
import { db } from "@/lib/db";
import {
  type JudgingProjectDTO,
  toJudgingProjectDTO,
} from "@/types/components/judging";

function hashStringFNV1a(input: string): number {
  let hash = 0x81_1c_9d_c5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01_00_01_93);
  }
  return hash >>> 0;
}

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

export async function getAuthenticatedJudgingUser() {
  const session = await getAuthorizedSession(
    { skipCache: true },
    { judging: ["participate"] },
  );

  const { userId } = session.session;
  const [judgeInfo, config] = await Promise.all([
    db.query.judgeInfo.findFirst({
      where: { userId },
      with: {
        currentlyJudgingProject: true,
        sponsorAssignment: true,
      },
    }),
    getOrCreateJudgingConfig(),
  ]);

  if (!judgeInfo || (!config.isRehearsal && judgeInfo?.isDemo)) {
    forbidden();
  }

  return { userId, judgeInfo, config };
}

export interface PanelAssignmentFields {
  panelTracks?: EventTrack[] | null;
  panelChallengeIds?: string[] | null;
  panelType?: "GENERAL" | "THEME" | "CHALLENGE" | null;
  panelChallengeId?: string | null;
}

export function getPanelTracks(panel: PanelAssignmentFields): EventTrack[] {
  if (panel.panelTracks && panel.panelTracks.length > 0) {
    return panel.panelTracks;
  }
  if (panel.panelType === "GENERAL" || panel.panelType === "THEME") {
    return [panel.panelType];
  }
  return [];
}

export function getPanelChallengeIds(panel: PanelAssignmentFields): string[] {
  if (panel.panelChallengeIds && panel.panelChallengeIds.length > 0) {
    return panel.panelChallengeIds;
  }
  if (panel.panelChallengeId) {
    return [panel.panelChallengeId];
  }
  return [];
}

export function formatPanelLabel(
  tracks: readonly EventTrack[],
  challengeIds: readonly string[],
  challengeNameById: Map<string, string>,
): string {
  const parts: string[] = [];
  for (const track of tracks) {
    parts.push(track === "GENERAL" ? "General Track" : "Theme Track");
  }
  for (const id of challengeIds) {
    parts.push(challengeNameById.get(id) ?? "Challenge");
  }
  return parts.length > 0 ? parts.join(" · ") : "Unassigned Panel";
}

export function deterministicShuffle<T>(
  seed: string,
  items: readonly T[],
  getKey: (item: T) => string,
): T[] {
  return [...items]
    .map((item) => ({
      item,
      sortKey: hashStringFNV1a(`${seed}:${getKey(item)}`),
    }))
    .sort((a, b) => a.sortKey - b.sortKey)
    .map((entry) => entry.item);
}

export function getFinalistIdsForAssignments(
  tracks: readonly EventTrack[],
  challengeIds: readonly string[],
  analysis: RoomAndChallengeAnalysis,
): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];

  for (const track of tracks) {
    for (const p of analysis.tracks[track].shortlist) {
      if (!seen.has(p.projectId)) {
        seen.add(p.projectId);
        ordered.push(p.projectId);
      }
    }
  }

  for (const challengeId of challengeIds) {
    const challenge = analysis.challenges.find(
      (c) => c.challengeId === challengeId,
    );
    if (!challenge) {
      continue;
    }
    for (const p of [
      ...challenge.rooms.GENERAL.finalists,
      ...challenge.rooms.THEME.finalists,
    ]) {
      if (!seen.has(p.projectId)) {
        seen.add(p.projectId);
        ordered.push(p.projectId);
      }
    }
  }

  return ordered;
}

export async function advanceFinalsPanelToNextProject(params: {
  panelId: string;
  actorId: string;
  config: JudgingConfigSelect;
  analysis: RoomAndChallengeAnalysis;
  challengeNameById: Map<string, string>;
  auditAction: "FINALS_START_VISIT" | "FORCE_ADVANCE_PANEL";
}): Promise<
  | {
      success: true;
      nextProject: JudgingProjectDTO | null;
      completedAll: boolean;
      message: string;
    }
  | { success: false; error: string }
> {
  const { panelId, actorId, config, analysis, challengeNameById, auditAction } =
    params;

  const allPanels = await db.query.judgeInfo.findMany({
    where: {
      isPanel: true,
      isDemo: config.isRehearsal,
    },
  });

  const targetPanel = allPanels.find((p) => p.id === panelId);
  if (!targetPanel) {
    return { success: false, error: "Finals panel not found" };
  }

  const targetTracks = getPanelTracks(targetPanel);
  const targetChallengeIds = getPanelChallengeIds(targetPanel);
  const panelLabel = formatPanelLabel(
    targetTracks,
    targetChallengeIds,
    challengeNameById,
  );

  // 1. Complete any active BUSY visit for this panel, release its table lock, and clear ready check-offs.
  await db.transaction(async (tx) => {
    const activeVisits = await tx
      .select({
        id: projectVisitTable.id,
        currentProjectId: projectVisitTable.currentProjectId,
      })
      .from(projectVisitTable)
      .where(
        and(
          eq(projectVisitTable.judgeId, targetPanel.id),
          eq(projectVisitTable.type, "FINALS"),
          eq(projectVisitTable.status, "BUSY"),
        ),
      );

    for (const activeVisit of activeVisits) {
      await tx
        .update(projectVisitTable)
        .set({ status: "COMPLETED" })
        .where(eq(projectVisitTable.id, activeVisit.id));

      await tx
        .update(projectTable)
        .set({
          currentJudgeId: null,
          judgeLockExpiresAt: null,
        })
        .where(
          and(
            eq(projectTable.id, activeVisit.currentProjectId),
            eq(projectTable.currentJudgeId, targetPanel.id),
          ),
        );
    }

    // Also clear any stray lock held by this panel
    await tx
      .update(projectTable)
      .set({
        currentJudgeId: null,
        judgeLockExpiresAt: null,
      })
      .where(eq(projectTable.currentJudgeId, targetPanel.id));

    await tx
      .update(judgeInfoTable)
      .set({ panelReadyUserIds: [] })
      .where(eq(judgeInfoTable.id, targetPanel.id));
  });

  // 2. Find and acquire the next available unvisited finalist for this panel.
  const [allFinalsVisits, scopedProjects] = await Promise.all([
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
  const targetFinalistIds = getFinalistIdsForAssignments(
    targetTracks,
    targetChallengeIds,
    analysis,
  );

  if (targetFinalistIds.length === 0) {
    return {
      success: true,
      nextProject: null,
      completedAll: false,
      message: "No finalists are assigned to this panel yet.",
    };
  }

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
      success: true,
      nextProject: null,
      completedAll: true,
      message:
        "All finalists for this panel have been visited! You can now select winners.",
    };
  }

  // Most-constrained-first heuristic: prioritize finalists needed by other panels too, with random tie-break.
  const demandByProjectId = new Map<string, number>();
  for (const panel of allPanels) {
    const pFinalists = getFinalistIdsForAssignments(
      getPanelTracks(panel),
      getPanelChallengeIds(panel),
      analysis,
    );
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

  const now = new Date();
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
      success: true,
      nextProject: null,
      completedAll: false,
      message:
        "All remaining finalists are currently being visited by other panels. Check ready again once a table opens up.",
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
          action: auditAction,
          actorId,
          targetType: "project",
          targetId: project.id,
          summary:
            auditAction === "FORCE_ADVANCE_PANEL"
              ? `Admin force-advanced ${panelLabel} to "${project.name}"`
              : `${panelLabel} moved to "${project.name}"`,
          metadata: { panelId: targetPanel.id, projectId: project.id },
        },
        tx,
      );

      return locked;
    });

    if (acquired) {
      return {
        success: true,
        nextProject: toJudgingProjectDTO(acquired),
        completedAll: false,
        message: `Moved to ${acquired.name} (Table ${acquired.location ?? "TBD"})`,
      };
    }
  }

  return {
    success: true,
    nextProject: null,
    completedAll: false,
    message:
      "Another panel just claimed the available table. Please try advancing again.",
  };
}
