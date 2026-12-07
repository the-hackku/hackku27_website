"use server";

import { and, eq, inArray, ne } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import {
  getErrorMessage,
  getJudgingAuditLogType,
  getOrCreateJudgingConfig,
} from "@/app/actions/judging/admin/analysis";
import {
  challenge as challengeTable,
  type JudgeInfoSelect,
  judgeInfo as judgeInfoTable,
  user as userTable,
} from "@/db/schema";
import { logAuditEvent } from "@/lib/auditLog";
import { auth, hasPermissions } from "@/lib/auth/auth";
import { db } from "@/lib/db";
import type { AdminActionResult } from "@/types/actions";
import {
  type AssignPanelToChallengeInput,
  type AssignPanelToTrackInput,
  assignPanelToChallengeInputSchema,
  assignPanelToTrackInputSchema,
  type CreatePanelInput,
  createPanelInputSchema,
  type UpdatePanelMembersInput,
  updatePanelMembersInputSchema,
} from "@/types/schemas/judging";

export async function createJudgingPanel(
  input: CreatePanelInput,
): Promise<AdminActionResult<{ panel: JudgeInfoSelect }>> {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["manage"] });

  try {
    const parsed = createPanelInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message ?? "Invalid panel input",
      };
    }
    const config = await getOrCreateJudgingConfig();
    const { panelUserIds, track, challengeId } = parsed.data;

    const result = await db.transaction(async (tx) => {
      const existingUsers = await tx
        .select({ id: userTable.id })
        .from(userTable)
        .where(inArray(userTable.id, panelUserIds));

      if (existingUsers.length !== panelUserIds.length) {
        return {
          error: "One or more selected panel members do not exist",
        };
      }

      if (track) {
        const existingTrackPanel = await tx.query.judgeInfo.findFirst({
          where: {
            isPanel: true,
            isDemo: config.isRehearsal,
            panelType: track,
          },
        });
        if (existingTrackPanel) {
          return { error: `Track ${track} already has an assigned panel` };
        }
      }

      if (challengeId) {
        const [targetChallenge] = await tx
          .select()
          .from(challengeTable)
          .where(eq(challengeTable.id, challengeId))
          .limit(1);
        if (!targetChallenge) {
          return { error: "Challenge not found" };
        }
        if (targetChallenge.isSponsor) {
          return {
            error: "Sponsor challenges cannot be assigned a finals panel",
          };
        }

        const existingChallengePanel = await tx.query.judgeInfo.findFirst({
          where: {
            isPanel: true,
            isDemo: config.isRehearsal,
            panelChallengeId: challengeId,
          },
        });
        if (existingChallengePanel) {
          return { error: "This challenge already has an assigned panel" };
        }
      }

      const [created] = await tx
        .insert(judgeInfoTable)
        .values({
          userId: null,
          isPanel: true,
          isDemo: config.isRehearsal,
          isPresent: true,
          panelType: track ? track : challengeId ? "CHALLENGE" : null,
          track: track ?? null,
          panelChallengeId: challengeId ?? null,
          panelUserIds,
        })
        .returning();

      return { panel: created };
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
      actorId: session?.session.userId,
      targetType: "panel",
      targetId: result.panel.id,
      summary: `Created finals panel (${track ?? (challengeId ? "Challenge" : "Unassigned")}) with ${panelUserIds.length} member${panelUserIds.length === 1 ? "" : "s"}`,
    });

    revalidatePath("/admin/judging");
    return { success: true, panel: result.panel };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Failed to create panel"),
    };
  }
}

export async function assignPanelToTrack(
  input: AssignPanelToTrackInput,
): Promise<AdminActionResult<{ panel: JudgeInfoSelect }>> {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["manage"] });

  try {
    const parsed = assignPanelToTrackInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message ?? "Invalid track assignment",
      };
    }
    const { panelId, track } = parsed.data;

    const result = await db.transaction(async (tx) => {
      const [panel] = await tx
        .select({ id: judgeInfoTable.id })
        .from(judgeInfoTable)
        .where(
          and(eq(judgeInfoTable.id, panelId), eq(judgeInfoTable.isPanel, true)),
        )
        .limit(1);
      if (!panel) {
        return { error: "Panel not found" };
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
        return { error: `Track ${track} already has an assigned panel` };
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

      return { panel: row };
    });

    if ("error" in result && result.error) {
      return { success: false, error: result.error };
    }
    if (!("panel" in result && result.panel)) {
      return { success: false, error: "Failed to assign panel to track" };
    }

    await logAuditEvent({
      type: await getJudgingAuditLogType(),
      action: "ASSIGN_PANEL",
      actorId: session?.session.userId,
      targetType: "panel",
      targetId: result.panel.id,
      summary: `Assigned finals panel to ${track} track`,
    });

    revalidatePath("/admin/judging");
    return { success: true, panel: result.panel };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Failed to assign panel to track"),
    };
  }
}

export async function assignPanelToChallenge(
  input: AssignPanelToChallengeInput,
): Promise<AdminActionResult<{ panel: JudgeInfoSelect }>> {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["manage"] });

  try {
    const parsed = assignPanelToChallengeInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error:
          parsed.error.issues[0]?.message ?? "Invalid challenge assignment",
      };
    }
    const { panelId, challengeId } = parsed.data;

    const result = await db.transaction(async (tx) => {
      const [panelRows, targetChallenges] = await Promise.all([
        tx
          .select({ id: judgeInfoTable.id })
          .from(judgeInfoTable)
          .where(
            and(
              eq(judgeInfoTable.id, panelId),
              eq(judgeInfoTable.isPanel, true),
            ),
          )
          .limit(1),
        tx
          .select()
          .from(challengeTable)
          .where(eq(challengeTable.id, challengeId))
          .limit(1),
      ]);

      const [targetChallenge] = targetChallenges;
      if (panelRows.length === 0) {
        return { error: "Panel not found" };
      }
      if (!targetChallenge) {
        return { error: "Challenge not found" };
      }
      if (targetChallenge.isSponsor) {
        return {
          error: "Sponsor challenges cannot be assigned a finals panel",
        };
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
        return { error: "This challenge already has an assigned panel" };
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

      return { panel: row };
    });

    if ("error" in result && result.error) {
      return { success: false, error: result.error };
    }
    if (!("panel" in result && result.panel)) {
      return { success: false, error: "Failed to assign panel to challenge" };
    }

    await logAuditEvent({
      type: await getJudgingAuditLogType(),
      action: "ASSIGN_PANEL",
      actorId: session?.session.userId,
      targetType: "panel",
      targetId: result.panel.id,
      summary: "Assigned finals panel to challenge",
      metadata: { challengeId },
    });

    revalidatePath("/admin/judging");
    revalidatePath("/judging");
    return { success: true, panel: result.panel };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Failed to assign panel to challenge"),
    };
  }
}

export async function updateJudgingPanelMembers(
  input: UpdatePanelMembersInput,
): Promise<AdminActionResult<{ panel: JudgeInfoSelect }>> {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["manage"] });

  try {
    const parsed = updatePanelMembersInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message ?? "Invalid panel members",
      };
    }
    const { panelId, panelUserIds } = parsed.data;

    const result = await db.transaction(async (tx) => {
      const [existingPanel] = await tx
        .select({ id: judgeInfoTable.id })
        .from(judgeInfoTable)
        .where(
          and(eq(judgeInfoTable.id, panelId), eq(judgeInfoTable.isPanel, true)),
        )
        .limit(1);
      if (!existingPanel) {
        return { error: "Panel not found" };
      }

      const existingUsers = await tx
        .select({ id: userTable.id })
        .from(userTable)
        .where(inArray(userTable.id, panelUserIds));
      if (existingUsers.length !== panelUserIds.length) {
        return { error: "One or more selected panel members do not exist" };
      }

      const [updated] = await tx
        .update(judgeInfoTable)
        .set({ panelUserIds })
        .where(
          and(eq(judgeInfoTable.id, panelId), eq(judgeInfoTable.isPanel, true)),
        )
        .returning();

      return { panel: updated };
    });

    if ("error" in result && result.error) {
      return { success: false, error: result.error };
    }
    if (!("panel" in result && result.panel)) {
      return { success: false, error: "Failed to update panel members" };
    }

    await logAuditEvent({
      type: await getJudgingAuditLogType(),
      action: "UPDATE_PANEL_MEMBERS",
      actorId: session?.session.userId,
      targetType: "panel",
      targetId: result.panel.id,
      summary: `Updated finals panel members (${panelUserIds.length} member${panelUserIds.length === 1 ? "" : "s"})`,
    });

    revalidatePath("/admin/judging");
    revalidatePath("/judging");
    return { success: true, panel: result.panel };
  } catch (error) {
    return {
      success: false,
      error: getErrorMessage(error, "Failed to update panel members"),
    };
  }
}
