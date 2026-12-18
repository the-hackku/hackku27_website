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
