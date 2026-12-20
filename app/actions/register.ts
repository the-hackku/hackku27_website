"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getUserActiveStudentGroup } from "@/app/actions/groupRegistration/helpers";
import {
  registrationInfo as registrationInfoTable,
  user as userTable,
} from "@/db/schema";
import { getAuthorizedSession } from "@/lib/auth/auth";
import { db } from "@/lib/db";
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

  // For non-visitor roles, verify role ownership before hitting the database.
  if (validatedRole !== "visitor" && session.session.role !== validatedRole) {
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

  const existingRegistration = await db.query.registrationInfo.findFirst({
    where: { userId: session.session.userId },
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
    const activeGroup = await getUserActiveStudentGroup(session.session.userId);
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

    const { firstName, lastName, agreeHackKUCode, agreeMLHCode, photoWaiver } =
      parsedVisitor.data;

    await db.transaction(async (tx) => {
      await tx.insert(registrationInfoTable).values({
        userId: session.session.userId,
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
        .where(eq(userTable.id, session.session.userId));
    });

    revalidatePath("/register");
    revalidatePath("/profile");

    return { success: true };
  }

  // For hacker registrations, enforce any locked prefilledQuestions from a participating group server-side.
  let lockedPrefilledFields: Record<string, unknown> = {};
  if (validatedRole === "hacker") {
    const activeGroup = await getUserActiveStudentGroup(session.session.userId);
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
      lockedPrefilledFields = Object.fromEntries(
        Object.entries(activeGroup.metadata.prefilledQuestions).filter(
          ([, value]) => value !== undefined,
        ),
      );
    }
  }

  // Runtime validation against the role-specific schema (with locked group fields enforced).
  const dataWithResume = data as Record<string, unknown>;
  const payload = {
    ...dataWithResume,
    ...lockedPrefilledFields,
    resumeUrl: resumeUrl || dataWithResume.resumeUrl || undefined,
  };
  const schema = getSchemaForRole(validatedRole);
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    const flattened = z.flattenError(parsed.error);
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid registration data.",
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

  await db.transaction(async (tx) => {
    await tx.insert(registrationInfoTable).values({
      userId: session.session.userId,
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
      .where(eq(userTable.id, session.session.userId));
  });

  revalidatePath("/register");
  revalidatePath("/profile");

  return { success: true };
}

/**
 * Updates an existing user's registration record.
 * Enforces any group-locked `prefilledQuestions` server-side for participating group members.
 */
export async function updateRegistration(
  data: AnyRegistrationData,
  resumeUrl?: string,
): Promise<RegisterUserResult> {
  const session = await getAuthorizedSession({ skipCache: true });
  const { userId } = session.session;

  const existingRegistration = await db.query.registrationInfo.findFirst({
    where: { userId },
    columns: { id: true, role: true, resumeUrl: true },
  });
  if (!existingRegistration) {
    return {
      success: false,
      error: "No existing registration found to update.",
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

    const { firstName, lastName, agreeHackKUCode, agreeMLHCode, photoWaiver } =
      parsedVisitor.data;

    await db
      .update(registrationInfoTable)
      .set({
        firstName,
        lastName,
        agreeHackKUCode,
        agreeMLHCode,
        photoWaiver,
      })
      .where(eq(registrationInfoTable.id, existingRegistration.id));

    revalidatePath("/register");
    revalidatePath("/profile");

    return { success: true };
  }

  let lockedPrefilledFields: Record<string, unknown> = {};
  if (existingRegistration.role === "hacker") {
    const activeGroup = await getUserActiveStudentGroup(userId);
    if (
      activeGroup?.metadata.registrationType === "participating" &&
      activeGroup.metadata.prefilledQuestions
    ) {
      lockedPrefilledFields = Object.fromEntries(
        Object.entries(activeGroup.metadata.prefilledQuestions).filter(
          ([, value]) => value !== undefined,
        ),
      );
    }
  }

  const dataWithResume = data as Record<string, unknown>;
  const payload = {
    ...dataWithResume,
    ...lockedPrefilledFields,
    resumeUrl:
      resumeUrl ||
      dataWithResume.resumeUrl ||
      existingRegistration.resumeUrl ||
      undefined,
  };
  const schema = getSchemaForRole(existingRegistration.role);
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    const flattened = z.flattenError(parsed.error);
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid registration data.",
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

  await db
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

  revalidatePath("/register");
  revalidatePath("/profile");

  return { success: true };
}
