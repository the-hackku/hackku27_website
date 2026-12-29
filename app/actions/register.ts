"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  member as memberTable,
  registrationInfo as registrationInfoTable,
  user as userTable,
} from "@/db/schema";
import { getAuthorizedSession } from "@/lib/auth/auth";
import { db } from "@/lib/db";
import { getUserActiveStudentGroup } from "@/lib/registration/groupQueries";
import { isRegistrationClosed } from "@/lib/registration/groupValidation";
import { acquireGroupAndUserLocks } from "@/lib/registration/locks";
import {
  resolveOtherSchool,
  resolvePrefilledQuestionsPatch,
} from "@/lib/registration/prefilledQuestions";
import {
  TURNSTILE_ACTIONS,
  type TurnstileAction,
  verifyTurnstileToken,
} from "@/lib/turnstile";
import {
  type AnyRegistrationData,
  judgeRegistrationSchema,
  mentorRegistrationSchema,
  participantRegistrationSchema,
  type RegisterableRole,
  type RegistrationRoleInfo,
  registrationRoleSchema,
  visitorRegistrationSchema,
} from "@/types/schemas/participantForm";

function getSchemaForRole(role: Exclude<RegisterableRole, "visitor">) {
  switch (role) {
    case "hacker":
      return participantRegistrationSchema;
    case "mentor":
      return mentorRegistrationSchema;
    case "judge":
      return judgeRegistrationSchema;
  }
}

function getTurnstileActionForRole(role: RegisterableRole): TurnstileAction {
  switch (role) {
    case "hacker":
      return TURNSTILE_ACTIONS.registerParticipant;
    case "visitor":
      return TURNSTILE_ACTIONS.registerVisitor;
    case "mentor":
      return TURNSTILE_ACTIONS.registerMentor;
    case "judge":
      return TURNSTILE_ACTIONS.registerJudge;
  }
}

function isUniqueConstraintError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const err = error as { code?: unknown; cause?: { code?: unknown } };
  return err.code === "23505" || err.cause?.code === "23505";
}

function resolveSchoolOverride(
  payload: Record<string, unknown>,
  lockedFields: Record<string, unknown>,
): Record<string, unknown> {
  return resolveOtherSchool({
    ...payload,
    ...lockedFields,
  });
}

export type RegisterUserResult =
  | { success: true }
  | {
      success: false;
      error: string;
      fieldErrors?: Record<string, string[] | undefined>;
    };

export async function registerUser(
  data: AnyRegistrationData,
  resumeUrl?: string,
  role: RegisterableRole = "hacker",
  turnstileToken?: string,
): Promise<RegisterUserResult> {
  // Authenticate the user (bypass cookie cache for state-changing write).
  const session = await getAuthorizedSession({ skipCache: true });

  if (isRegistrationClosed()) {
    return {
      success: false,
      error: "Registration is closed.",
    };
  }

  // Validate that the requested role is registerable (rejects "volunteer", "admin", etc.).
  const parsedRole = registrationRoleSchema.safeParse(role);
  if (!parsedRole.success) {
    return {
      success: false,
      error: `Role "${String(role)}" is not eligible for registration.`,
    };
  }
  const validatedRole = parsedRole.data;

  // Reject duplicate registrations early before hitting the database.
  if (session.session.isRegistered) {
    return {
      success: false,
      error: "User is already registered.",
    };
  }

  // Verify role eligibility:
  // - Visitor registration is restricted to accounts with role "hacker" or "visitor".
  // - All other roles require exact role ownership.
  if (validatedRole === "visitor") {
    if (
      session.session.role !== "hacker" &&
      session.session.role !== "visitor"
    ) {
      return {
        success: false,
        error: `Accounts with role "${session.session.role}" are not eligible for visitor registration.`,
      };
    }
  } else if (session.session.role !== validatedRole) {
    return {
      success: false,
      error: `You do not hold the "${validatedRole}" role required for this registration.`,
    };
  }

  const turnstileResult = await verifyTurnstileToken({
    token: turnstileToken,
    expectedAction: getTurnstileActionForRole(validatedRole),
  });
  if (!turnstileResult.success) {
    return {
      success: false,
      error: turnstileResult.error,
    };
  }

  const { userId } = session.session;

  let txResult: RegisterUserResult;
  try {
    txResult = await db.transaction(async (tx): Promise<RegisterUserResult> => {
      await acquireGroupAndUserLocks(tx, { userIds: [userId] });

      const existingRegistration = await tx.query.registrationInfo.findFirst({
        where: { userId },
        columns: { id: true },
      });
      if (existingRegistration) {
        return {
          success: false,
          error: "User is already registered.",
        };
      }

      // Visiting group registration flow: verifies visiting group membership and assigns global "visitor" role.
      if (validatedRole === "visitor") {
        const activeGroup = await getUserActiveStudentGroup(userId, tx);
        if (activeGroup?.metadata.registrationType !== "visiting") {
          return {
            success: false,
            error:
              "You must belong to a visiting group registration to submit the visitor registration form.",
          };
        }

        const parsedVisitor = visitorRegistrationSchema.safeParse(data);
        if (!parsedVisitor.success) {
          const flattened = z.flattenError(parsedVisitor.error);
          return {
            success: false,
            error:
              parsedVisitor.error.issues[0]?.message ??
              "Invalid visitor registration data.",
            fieldErrors: flattened.fieldErrors,
          };
        }

        const {
          firstName,
          lastName,
          agreeHackKUCode,
          agreeMLHCode,
          photoWaiver,
        } = parsedVisitor.data;

        await tx.insert(registrationInfoTable).values({
          userId,
          role: "visitor",
          firstName,
          lastName,
          resumeUrl: null,
          tShirtSize: null,
          dietaryRestrictions: null,
          specialAccommodations: null,
          agreeHackKUCode,
          agreeMLHCode,
          photoWaiver,
          roleInfo: {} as RegistrationRoleInfo,
        });

        await tx
          .update(userTable)
          .set({ isRegistered: true, role: "visitor" })
          .where(eq(userTable.id, userId));

        return { success: true };
      }

      // For hacker registrations, enforce any locked prefilledQuestions from a participating group server-side.
      const dataWithResume = data as Record<string, unknown>;
      let lockedPrefilledFields: Record<string, unknown> = {};
      if (validatedRole === "hacker") {
        const activeGroup = await getUserActiveStudentGroup(userId, tx);
        if (activeGroup?.metadata.registrationType === "visiting") {
          return {
            success: false,
            error:
              "Your group is registered as a visiting group. Please complete the visitor registration form instead.",
          };
        }
        if (
          activeGroup?.metadata.registrationType === "participating" &&
          activeGroup.metadata.prefilledQuestions
        ) {
          lockedPrefilledFields = resolvePrefilledQuestionsPatch(
            activeGroup.metadata.prefilledQuestions,
            activeGroup.name,
            dataWithResume,
          );
        }
      }

      // Runtime validation against the role-specific schema (with locked group fields enforced).
      const payload = {
        ...resolveSchoolOverride(dataWithResume, lockedPrefilledFields),
        resumeUrl: resumeUrl || dataWithResume.resumeUrl || undefined,
      };
      const schema = getSchemaForRole(validatedRole);
      const parsed = schema.safeParse(payload);
      if (!parsed.success) {
        const flattened = z.flattenError(parsed.error);
        return {
          success: false,
          error:
            parsed.error.issues[0]?.message ?? "Invalid registration data.",
          fieldErrors: flattened.fieldErrors,
        };
      }

      const {
        firstName,
        lastName,
        resumeUrl: validatedResumeUrl,
        tShirtSize,
        dietaryRestrictions,
        specialAccommodations,
        agreeHackKUCode,
        agreeMLHCode,
        photoWaiver,
        ...roleInfo
      } = parsed.data;

      await tx.insert(registrationInfoTable).values({
        userId,
        role: validatedRole,
        firstName,
        lastName,
        resumeUrl: validatedResumeUrl ?? null,
        tShirtSize,
        dietaryRestrictions: dietaryRestrictions ?? null,
        specialAccommodations: specialAccommodations ?? null,
        agreeHackKUCode,
        agreeMLHCode,
        photoWaiver,
        roleInfo: roleInfo as RegistrationRoleInfo,
      });

      await tx
        .update(userTable)
        .set({ isRegistered: true })
        .where(eq(userTable.id, userId));

      return { success: true };
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      return {
        success: false,
        error: "User is already registered.",
      };
    }
    throw error;
  }

  if (txResult.success) {
    revalidatePath("/register");
    revalidatePath("/profile");
  }

  return txResult;
}

/**
 * Updates an existing user's registration record.
 * Enforces `event.endDate` cutoff, role matching, and any group-locked `prefilledQuestions`.
 * Passing `resumeUrl: null` or `""` explicitly clears the stored resume URL.
 */
export async function updateRegistration(
  data: AnyRegistrationData,
  resumeUrl?: string | null,
): Promise<RegisterUserResult> {
  const session = await getAuthorizedSession({ skipCache: true });

  if (isRegistrationClosed()) {
    return {
      success: false,
      error: "Registration is closed.",
    };
  }

  const { userId } = session.session;

  const txResult = await db.transaction(
    async (tx): Promise<RegisterUserResult> => {
      await acquireGroupAndUserLocks(tx, { userIds: [userId] });

      const existingRegistration = await tx.query.registrationInfo.findFirst({
        where: { userId },
        columns: { id: true, role: true, resumeUrl: true },
      });
      if (!existingRegistration) {
        return {
          success: false,
          error: "No existing registration found to update.",
        };
      }

      if (session.session.role !== existingRegistration.role) {
        return {
          success: false,
          error:
            "Your account role does not match your existing registration role.",
        };
      }

      if (existingRegistration.role === "visitor") {
        const parsedVisitor = visitorRegistrationSchema.safeParse(data);
        if (!parsedVisitor.success) {
          const flattened = z.flattenError(parsedVisitor.error);
          return {
            success: false,
            error:
              parsedVisitor.error.issues[0]?.message ??
              "Invalid visitor registration data.",
            fieldErrors: flattened.fieldErrors,
          };
        }

        const {
          firstName,
          lastName,
          agreeHackKUCode,
          agreeMLHCode,
          photoWaiver,
        } = parsedVisitor.data;

        await tx
          .update(registrationInfoTable)
          .set({
            firstName,
            lastName,
            agreeHackKUCode,
            agreeMLHCode,
            photoWaiver,
          })
          .where(eq(registrationInfoTable.id, existingRegistration.id));

        return { success: true };
      }

      const dataWithResume = data as Record<string, unknown>;
      let lockedPrefilledFields: Record<string, unknown> = {};
      if (existingRegistration.role === "hacker") {
        const activeGroup = await getUserActiveStudentGroup(userId, tx);
        if (
          activeGroup?.metadata.registrationType === "participating" &&
          activeGroup.metadata.prefilledQuestions
        ) {
          lockedPrefilledFields = resolvePrefilledQuestionsPatch(
            activeGroup.metadata.prefilledQuestions,
            activeGroup.name,
            dataWithResume,
          );
        }
      }

      let resolvedResumeUrl: string | undefined;
      if (resumeUrl === null || resumeUrl === "") {
        resolvedResumeUrl = undefined;
      } else if (typeof resumeUrl === "string") {
        resolvedResumeUrl = resumeUrl;
      } else if (
        dataWithResume.resumeUrl === null ||
        dataWithResume.resumeUrl === ""
      ) {
        resolvedResumeUrl = undefined;
      } else if (typeof dataWithResume.resumeUrl === "string") {
        resolvedResumeUrl = dataWithResume.resumeUrl;
      } else {
        resolvedResumeUrl = existingRegistration.resumeUrl ?? undefined;
      }

      const payload = {
        ...resolveSchoolOverride(dataWithResume, lockedPrefilledFields),
        resumeUrl: resolvedResumeUrl,
      };
      const schema = getSchemaForRole(existingRegistration.role);
      const parsed = schema.safeParse(payload);
      if (!parsed.success) {
        const flattened = z.flattenError(parsed.error);
        return {
          success: false,
          error:
            parsed.error.issues[0]?.message ?? "Invalid registration data.",
          fieldErrors: flattened.fieldErrors,
        };
      }

      const {
        firstName,
        lastName,
        resumeUrl: validatedResumeUrl,
        tShirtSize,
        dietaryRestrictions,
        specialAccommodations,
        agreeHackKUCode,
        agreeMLHCode,
        photoWaiver,
        ...roleInfo
      } = parsed.data;

      await tx
        .update(registrationInfoTable)
        .set({
          firstName,
          lastName,
          resumeUrl: validatedResumeUrl ?? null,
          tShirtSize,
          dietaryRestrictions: dietaryRestrictions ?? null,
          specialAccommodations: specialAccommodations ?? null,
          agreeHackKUCode,
          agreeMLHCode,
          photoWaiver,
          roleInfo: roleInfo as RegistrationRoleInfo,
        })
        .where(eq(registrationInfoTable.id, existingRegistration.id));

      return { success: true };
    },
  );

  if (txResult.success) {
    revalidatePath("/register");
    revalidatePath("/profile");
  }

  return txResult;
}

/**
 * Deletes the authenticated user's registration record.
 * Resets `user.isRegistered = false` (and resets `role` to `"hacker"` + cleans up
 * any visiting-group membership if the deleted registration was a `"visitor"`).
 */
export async function deleteRegistration(): Promise<RegisterUserResult> {
  const session = await getAuthorizedSession({ skipCache: true });

  if (isRegistrationClosed()) {
    return {
      success: false,
      error: "Registration is closed.",
    };
  }

  const { userId } = session.session;

  const txResult = await db.transaction(
    async (tx): Promise<RegisterUserResult> => {
      await acquireGroupAndUserLocks(tx, { userIds: [userId] });

      const existingRegistration = await tx.query.registrationInfo.findFirst({
        where: { userId },
        columns: { id: true, role: true },
      });
      if (!existingRegistration) {
        return {
          success: false,
          error: "No existing registration found to delete.",
        };
      }

      if (session.session.role !== existingRegistration.role) {
        return {
          success: false,
          error:
            "Your account role does not match your existing registration role.",
        };
      }

      await tx
        .delete(registrationInfoTable)
        .where(eq(registrationInfoTable.id, existingRegistration.id));

      if (existingRegistration.role === "visitor") {
        await tx
          .update(userTable)
          .set({ isRegistered: false, role: "hacker" })
          .where(eq(userTable.id, userId));

        const activeGroup = await getUserActiveStudentGroup(userId, tx);
        if (activeGroup?.metadata.registrationType === "visiting") {
          await tx
            .delete(memberTable)
            .where(eq(memberTable.id, activeGroup.memberId));
        }
      } else {
        await tx
          .update(userTable)
          .set({ isRegistered: false })
          .where(eq(userTable.id, userId));
      }

      return { success: true };
    },
  );

  if (txResult.success) {
    revalidatePath("/register");
    revalidatePath("/profile");
  }

  return txResult;
}
