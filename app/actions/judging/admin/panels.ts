"use server";

import { and, eq, inArray, ne } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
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
import { getValidationErrorMap } from "@/lib/i18n-validation";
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
  const [session, t, validationErrorMap] = await Promise.all([
    getAuthorizedSession({ skipCache: true }, { judging: ["manage"] }),
    getTranslations("admin.judging"),
    getValidationErrorMap(),
  ]);

  try {
    const parsed = createPanelInputSchema.safeParse(input, {
      error: validationErrorMap,
    });
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message ?? t("panels.invalidInput"),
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
          error: t("panels.membersMissing"),
        };
      }

      if (allChallenges.length !== challengeIds.length) {
        return { error: t("panels.challengesMissing") };
      }
      const sponsorChallenge = allChallenges.find((c) => c.isSponsor);
      if (sponsorChallenge) {
        return {
          error: t("panels.sponsorChallengeNotAllowed", {
            challengeName: sponsorChallenge.name,
          }),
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
              error: t("panels.trackAlreadyAssigned", {
                trackLabel:
                  track === "GENERAL"
                    ? t("common.generalTrack")
                    : t("common.themeTrack"),
              }),
            };
          }
        }
        const otherChallengeIds = new Set(getPanelChallengeIds(other));
        for (const challengeId of challengeIds) {
          if (otherChallengeIds.has(challengeId)) {
            const name =
              challengeNameById.get(challengeId) ?? t("common.thisChallenge");
            return {
              error: t("panels.challengeAlreadyAssigned", {
                challengeName: name,
              }),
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
      return { success: false, error: t("panels.createFailed") };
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
      error: getErrorMessage(error, t("panels.createFailed")),
    };
  }
}

export async function updateJudgingPanel(
  input: UpdatePanelInput,
): Promise<AdminActionResult<{ panel: JudgeInfoSelect }>> {
  const [session, t, validationErrorMap] = await Promise.all([
    getAuthorizedSession({ skipCache: true }, { judging: ["manage"] }),
    getTranslations("admin.judging"),
    getValidationErrorMap(),
  ]);

  try {
    const parsed = updatePanelInputSchema.safeParse(input, {
      error: validationErrorMap,
    });
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message ?? t("panels.invalidUpdate"),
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
        return { error: t("panels.notFound") };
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
        return { error: t("panels.membersMissing") };
      }

      if (targetChallenges.length !== challengeIds.length) {
        return { error: t("panels.challengesMissing") };
      }
      const sponsorChallenge = targetChallenges.find((c) => c.isSponsor);
      if (sponsorChallenge) {
        return {
          error: t("panels.sponsorChallengeNotAllowed", {
            challengeName: sponsorChallenge.name,
          }),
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
              error: t("panels.trackAlreadyAssigned", {
                trackLabel:
                  track === "GENERAL"
                    ? t("common.generalTrack")
                    : t("common.themeTrack"),
              }),
            };
          }
        }
        const otherChallengeIds = new Set(getPanelChallengeIds(other));
        for (const challengeId of challengeIds) {
          if (otherChallengeIds.has(challengeId)) {
            const name =
              challengeNameById.get(challengeId) ?? t("common.thisChallenge");
            return {
              error: t("panels.challengeAlreadyAssigned", {
                challengeName: name,
              }),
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
      return { success: false, error: t("panels.updateFailed") };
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
      error: getErrorMessage(error, t("panels.updateFailed")),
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
  const [session, t, validationErrorMap] = await Promise.all([
    getAuthorizedSession({ skipCache: true }, { judging: ["manage"] }),
    getTranslations("admin.judging"),
    getValidationErrorMap(),
  ]);

  try {
    const parsed = finalsPanelIdInputSchema.safeParse(input, {
      error: validationErrorMap,
    });
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message ?? t("panels.invalidId"),
      };
    }

    const config = await getOrCreateJudgingConfig();
    if (config.phase !== "FINALS") {
      return {
        success: false,
        error: t("panels.forceAdvanceOnlyFinals"),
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
      error: getErrorMessage(error, t("panels.forceAdvanceFailed")),
    };
  }
}
