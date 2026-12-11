"use server";

import { and, eq, inArray, ne } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { getJudgingAuditLogType } from "@/app/actions/judging/admin/adminJudging";
import { computeRoomAndChallengeAnalysis } from "@/app/actions/judging/admin/analysis";
import {
  advanceFinalsPanelToNextProject,
  formatPanelLabel,
  getErrorMessage,
  getOrCreateJudgingConfig,
  getPanelChallengeIds,
  getPanelTracks,
} from "@/app/actions/judging/judging";
import {
  challenge as challengeTable,
  type EventTrack,
  type JudgeInfoSelect,
  judgeInfo as judgeInfoTable,
  user as userTable,
} from "@/db/schema";
import { logAuditEvent } from "@/lib/auditLog";
import { getAuthorizedSession } from "@/lib/auth/auth";
import { db } from "@/lib/db";
import type { AdminActionResult } from "@/types/actions";
import type { JudgingProjectDTO } from "@/types/components/judging";
import {
  type CreatePanelInput,
  createPanelInputSchema,
  type FinalsPanelIdInput,
  finalsPanelIdInputSchema,
  type UpdatePanelInput,
  updatePanelInputSchema,
} from "@/types/schemas/judging";

function buildLegacyPanelFields(
  tracks: readonly EventTrack[],
  challengeIds: readonly string[],
): {
  panelType: "GENERAL" | "THEME" | "CHALLENGE" | null;
  track: EventTrack | null;
  panelChallengeId: string | null;
} {
  if (tracks.length === 1 && challengeIds.length === 0) {
    return {
      panelType: tracks[0],
      track: tracks[0],
      panelChallengeId: null,
    };
  }
  if (tracks.length === 0 && challengeIds.length === 1) {
    return {
      panelType: "CHALLENGE",
      track: null,
      panelChallengeId: challengeIds[0],
    };
  }
  return {
    panelType: null,
    track: null,
    panelChallengeId: null,
  };
}

export async function createJudgingPanel(
  input: CreatePanelInput,
): Promise<AdminActionResult<{ panel: JudgeInfoSelect }>> {
  const session = await getAuthorizedSession(
    { skipCache: true },
    { judging: ["manage"] },
  );

  try {
    const parsed = createPanelInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message ?? "Invalid panel input",
      };
    }
    const config = await getOrCreateJudgingConfig();
    const { panelUserIds, tracks, challengeIds } = parsed.data;

    const result = await db.transaction(async (tx) => {
      const [existingUsers, allChallenges, existingPanels] = await Promise.all([
        tx
          .select({ id: userTable.id })
          .from(userTable)
          .where(inArray(userTable.id, panelUserIds)),
        challengeIds.length > 0
          ? tx
              .select({
                id: challengeTable.id,
                name: challengeTable.name,
                isSponsor: challengeTable.isSponsor,
              })
              .from(challengeTable)
              .where(inArray(challengeTable.id, challengeIds))
          : Promise.resolve([]),
        tx.query.judgeInfo.findMany({
          where: {
            isPanel: true,
            isDemo: config.isRehearsal,
          },
        }),
      ]);

      if (existingUsers.length !== panelUserIds.length) {
        return {
          error: "One or more selected panel members do not exist",
        };
      }

      if (allChallenges.length !== challengeIds.length) {
        return { error: "One or more selected challenges do not exist" };
      }
      const sponsorChallenge = allChallenges.find((c) => c.isSponsor);
      if (sponsorChallenge) {
        return {
          error: `Sponsor challenge "${sponsorChallenge.name}" cannot be assigned to a finals panel`,
        };
      }

      const challengeNameById = new Map(
        allChallenges.map((c) => [c.id, c.name]),
      );

      for (const other of existingPanels) {
        const otherTracks = new Set(getPanelTracks(other));
        for (const track of tracks) {
          if (otherTracks.has(track)) {
            return {
              error: `${track === "GENERAL" ? "General Track" : "Theme Track"} is already assigned to another panel`,
            };
          }
        }
        const otherChallengeIds = new Set(getPanelChallengeIds(other));
        for (const challengeId of challengeIds) {
          if (otherChallengeIds.has(challengeId)) {
            const name = challengeNameById.get(challengeId) ?? "This challenge";
            return {
              error: `"${name}" is already assigned to another panel`,
            };
          }
        }
      }

      const legacy = buildLegacyPanelFields(tracks, challengeIds);
      const [created] = await tx
        .insert(judgeInfoTable)
        .values({
          userId: null,
          isPanel: true,
          isDemo: config.isRehearsal,
          isPresent: true,
          panelType: legacy.panelType,
          track: legacy.track,
          panelChallengeId: legacy.panelChallengeId,
          panelTracks: tracks,
          panelChallengeIds: challengeIds,
          panelReadyUserIds: [],
          panelUserIds,
        })
        .returning();

      return {
        panel: created,
        label: formatPanelLabel(tracks, challengeIds, challengeNameById),
      };
    });

    if ("error" in result && result.error) {
      return { success: false, error: result.error };
    }
    if (!("panel" in result && result.panel)) {
      return { success: false, error: "Failed to create panel" };
    }

    await logAuditEvent({
      type: config.isRehearsal ? "judging_rehearsal" : "judging",
      action: "CREATE_PANEL",
      actorId: session.session.userId,
      targetType: "panel",
      targetId: result.panel.id,
      summary: `Created finals panel (${result.label}) with ${panelUserIds.length} member${panelUserIds.length === 1 ? "" : "s"}`,
    });

    revalidatePath("/admin/judging");
    revalidatePath("/judging");
    return { success: true, panel: result.panel };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Failed to create panel"),
    };
  }
}

export async function updateJudgingPanel(
  input: UpdatePanelInput,
): Promise<AdminActionResult<{ panel: JudgeInfoSelect }>> {
  const session = await getAuthorizedSession(
    { skipCache: true },
    { judging: ["manage"] },
  );

  try {
    const parsed = updatePanelInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message ?? "Invalid panel update",
      };
    }
    const { panelId, panelUserIds, tracks, challengeIds } = parsed.data;

    const result = await db.transaction(async (tx) => {
      const [existingPanel] = await tx
        .select()
        .from(judgeInfoTable)
        .where(
          and(eq(judgeInfoTable.id, panelId), eq(judgeInfoTable.isPanel, true)),
        )
        .limit(1);

      if (!existingPanel) {
        return { error: "Panel not found" };
      }

      const [existingUsers, targetChallenges, otherPanels] = await Promise.all([
        tx
          .select({ id: userTable.id })
          .from(userTable)
          .where(inArray(userTable.id, panelUserIds)),
        challengeIds.length > 0
          ? tx
              .select({
                id: challengeTable.id,
                name: challengeTable.name,
                isSponsor: challengeTable.isSponsor,
              })
              .from(challengeTable)
              .where(inArray(challengeTable.id, challengeIds))
          : Promise.resolve([]),
        tx
          .select()
          .from(judgeInfoTable)
          .where(
            and(
              eq(judgeInfoTable.isPanel, true),
              eq(judgeInfoTable.isDemo, existingPanel.isDemo),
              ne(judgeInfoTable.id, panelId),
            ),
          ),
      ]);

      if (existingUsers.length !== panelUserIds.length) {
        return { error: "One or more selected panel members do not exist" };
      }

      if (targetChallenges.length !== challengeIds.length) {
        return { error: "One or more selected challenges do not exist" };
      }
      const sponsorChallenge = targetChallenges.find((c) => c.isSponsor);
      if (sponsorChallenge) {
        return {
          error: `Sponsor challenge "${sponsorChallenge.name}" cannot be assigned to a finals panel`,
        };
      }

      const challengeNameById = new Map(
        targetChallenges.map((c) => [c.id, c.name]),
      );

      for (const other of otherPanels) {
        const otherTracks = new Set(getPanelTracks(other));
        for (const track of tracks) {
          if (otherTracks.has(track)) {
            return {
              error: `${track === "GENERAL" ? "General Track" : "Theme Track"} is already assigned to another panel`,
            };
          }
        }
        const otherChallengeIds = new Set(getPanelChallengeIds(other));
        for (const challengeId of challengeIds) {
          if (otherChallengeIds.has(challengeId)) {
            const name = challengeNameById.get(challengeId) ?? "This challenge";
            return {
              error: `"${name}" is already assigned to another panel`,
            };
          }
        }
      }

      const memberIdSet = new Set(panelUserIds);
      const prunedReadyUserIds = existingPanel.panelReadyUserIds.filter((id) =>
        memberIdSet.has(id),
      );
      const legacy = buildLegacyPanelFields(tracks, challengeIds);

      const [updated] = await tx
        .update(judgeInfoTable)
        .set({
          panelUserIds,
          panelTracks: tracks,
          panelChallengeIds: challengeIds,
          panelReadyUserIds: prunedReadyUserIds,
          panelType: legacy.panelType,
          track: legacy.track,
          panelChallengeId: legacy.panelChallengeId,
        })
        .where(
          and(eq(judgeInfoTable.id, panelId), eq(judgeInfoTable.isPanel, true)),
        )
        .returning();

      return {
        panel: updated,
        label: formatPanelLabel(tracks, challengeIds, challengeNameById),
      };
    });

    if ("error" in result && result.error) {
      return { success: false, error: result.error };
    }
    if (!("panel" in result && result.panel)) {
      return { success: false, error: "Failed to update panel" };
    }

    await logAuditEvent({
      type: await getJudgingAuditLogType(),
      action: "UPDATE_PANEL",
      actorId: session.session.userId,
      targetType: "panel",
      targetId: result.panel.id,
      summary: `Updated finals panel (${result.label}) with ${panelUserIds.length} member${panelUserIds.length === 1 ? "" : "s"}`,
      metadata: { tracks, challengeIds, memberCount: panelUserIds.length },
    });

    revalidatePath("/admin/judging");
    revalidatePath("/judging");
    return { success: true, panel: result.panel };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Failed to update panel"),
    };
  }
}

export async function forceAdvanceFinalsPanel(
  input: FinalsPanelIdInput,
): Promise<
  AdminActionResult<{
    nextProject: JudgingProjectDTO | null;
    completedAll: boolean;
    message: string;
  }>
> {
  const session = await getAuthorizedSession(
    { skipCache: true },
    { judging: ["manage"] },
  );

  try {
    const parsed = finalsPanelIdInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message ?? "Invalid panel ID",
      };
    }

    const config = await getOrCreateJudgingConfig();
    if (config.phase !== "FINALS") {
      return {
        success: false,
        error:
          "Force moving a panel to the next project is only available during the Finals phase",
      };
    }

    const [analysis, allChallenges] = await Promise.all([
      computeRoomAndChallengeAnalysis(config.phase),
      db
        .select({ id: challengeTable.id, name: challengeTable.name })
        .from(challengeTable),
    ]);
    const challengeNameById = new Map(allChallenges.map((c) => [c.id, c.name]));

    const result = await advanceFinalsPanelToNextProject({
      panelId: parsed.data.panelId,
      actorId: session.session.userId,
      config,
      analysis,
      challengeNameById,
      auditAction: "FORCE_ADVANCE_PANEL",
    });

    if (!result.success) {
      return result;
    }

    revalidatePath("/admin/judging");
    revalidatePath("/judging");
    return result;
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(
        error,
        "Failed to advance panel to the next project",
      ),
    };
  }
}
