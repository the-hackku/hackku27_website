import { and, eq, inArray } from "drizzle-orm";
import {
  member as memberTable,
  registrationInfo as registrationInfoTable,
} from "@/db/schema";
import { isOrgManagerRole } from "@/lib/auth/permissions";
import type { db } from "@/lib/db";
import {
  type PrefilledQuestions,
  splitPrefilledQuestions,
} from "@/types/schemas/groupRegistrationOrg";
import type { RegistrationRoleInfo } from "@/types/schemas/participantForm";

export const GROUP_CHAPERONE_FALLBACK_PHONE = "+10000000000";
export const GROUP_CHAPERONE_FALLBACK_EMAIL = "chaperone@group.hackku.org";
export const GROUP_CHAPERONE_FALLBACK_LAST_NAME = "Group Chaperone";

/**
 * Resolves `currentSchool === "Other"` when a non-empty `otherSchool` is provided,
 * replacing `currentSchool` with the trimmed custom school name and clearing `otherSchool`.
 */
export function resolveOtherSchool(
  fields: Record<string, unknown>,
): Record<string, unknown> {
  if (
    fields.currentSchool === "Other" &&
    typeof fields.otherSchool === "string" &&
    fields.otherSchool.trim().length > 0
  ) {
    return {
      ...fields,
      currentSchool: fields.otherSchool.trim(),
      otherSchool: undefined,
    };
  }
  return fields;
}

/**
 * Resolves group `prefilledQuestions` into concrete field overrides:
 * - Resolves `currentSchool: "Other"` + `otherSchool` to the concrete school name.
 * - When `levelOfStudy === "High School"`, fills missing chaperone fields with
 *   valid group-level defaults (unless explicitly set in `prefilled` or already
 *   present in `fallbackValues`).
 */
export function resolvePrefilledQuestionsPatch(
  prefilled: PrefilledQuestions | undefined,
  groupName: string,
  fallbackValues?: Record<string, unknown>,
): Record<string, unknown> {
  if (!prefilled) {
    return {};
  }

  let patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(prefilled)) {
    if (value !== undefined) {
      patch[key] = value;
    }
  }

  patch = resolveOtherSchool(patch);

  const effectiveLevelOfStudy =
    patch.levelOfStudy ?? fallbackValues?.levelOfStudy;

  if (effectiveLevelOfStudy === "High School") {
    const pickText = (field: string): string => {
      const fromPatch = patch[field];
      if (typeof fromPatch === "string" && fromPatch.trim().length > 0) {
        return fromPatch.trim();
      }
      const fromFallback = fallbackValues?.[field];
      if (typeof fromFallback === "string" && fromFallback.trim().length > 0) {
        return fromFallback.trim();
      }
      return "";
    };

    if (!pickText("chaperoneFirstName")) {
      patch.chaperoneFirstName = groupName.trim() || "School";
    }
    if (!pickText("chaperoneLastName")) {
      patch.chaperoneLastName = GROUP_CHAPERONE_FALLBACK_LAST_NAME;
    }
    if (!pickText("chaperonePhoneNumber")) {
      patch.chaperonePhoneNumber = GROUP_CHAPERONE_FALLBACK_PHONE;
    }
    if (!pickText("chaperoneEmail")) {
      patch.chaperoneEmail = GROUP_CHAPERONE_FALLBACK_EMAIL;
    }
  }

  return patch;
}

export async function applyPrefilledQuestionsToUserRegistration(
  tx: Pick<typeof db, "query" | "update">,
  userId: string,
  prefilled: PrefilledQuestions,
  groupName: string,
): Promise<boolean> {
  const entries = Object.entries(prefilled).filter(
    ([, value]) => value !== undefined,
  );
  if (entries.length === 0) {
    return false;
  }

  const existing = await tx.query.registrationInfo.findFirst({
    where: { userId },
    columns: { id: true, role: true, roleInfo: true },
  });
  if (existing?.role !== "hacker") {
    return false;
  }

  const existingRoleInfo = existing.roleInfo as Record<string, unknown>;
  const resolvedPatch = resolvePrefilledQuestionsPatch(
    prefilled,
    groupName,
    existingRoleInfo,
  );
  const { sharedColumns, roleInfoPatch } = splitPrefilledQuestions(
    resolvedPatch as PrefilledQuestions,
  );
  const mergedRoleInfo = {
    ...existingRoleInfo,
    ...roleInfoPatch,
  } as RegistrationRoleInfo;

  await tx
    .update(registrationInfoTable)
    .set({
      ...sharedColumns,
      roleInfo: mergedRoleInfo,
    })
    .where(eq(registrationInfoTable.id, existing.id));

  return true;
}

export async function propagatePrefilledQuestionsToMembers(
  tx: Pick<typeof db, "select" | "update">,
  organizationId: string,
  prefilled: PrefilledQuestions,
  groupName: string,
): Promise<number> {
  const entries = Object.entries(prefilled).filter(
    ([, value]) => value !== undefined,
  );
  if (entries.length === 0) {
    return 0;
  }

  const orgMembers = await tx
    .select({
      userId: memberTable.userId,
      role: memberTable.role,
    })
    .from(memberTable)
    .where(eq(memberTable.organizationId, organizationId));

  const studentUserIds = orgMembers
    .filter((m) => !isOrgManagerRole(m.role))
    .map((m) => m.userId);

  if (studentUserIds.length === 0) {
    return 0;
  }

  const registrations = await tx
    .select({
      id: registrationInfoTable.id,
      roleInfo: registrationInfoTable.roleInfo,
    })
    .from(registrationInfoTable)
    .where(
      and(
        inArray(registrationInfoTable.userId, studentUserIds),
        eq(registrationInfoTable.role, "hacker"),
      ),
    );

  await Promise.all(
    registrations.map((reg) => {
      const existingRoleInfo = reg.roleInfo as Record<string, unknown>;
      const resolvedPatch = resolvePrefilledQuestionsPatch(
        prefilled,
        groupName,
        existingRoleInfo,
      );
      const { sharedColumns, roleInfoPatch } = splitPrefilledQuestions(
        resolvedPatch as PrefilledQuestions,
      );
      const mergedRoleInfo = {
        ...existingRoleInfo,
        ...roleInfoPatch,
      } as RegistrationRoleInfo;

      return tx
        .update(registrationInfoTable)
        .set({
          ...sharedColumns,
          roleInfo: mergedRoleInfo,
        })
        .where(eq(registrationInfoTable.id, reg.id));
    }),
  );

  return registrations.length;
}
