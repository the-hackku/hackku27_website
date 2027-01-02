"use server";

import { eq } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import {
  participantInfo as participantInfoTable,
  user as userTable,
} from "@/db/schema";
import { getAuthorizedSession } from "@/lib/auth/auth";
import { db } from "@/lib/db";
import type { RegistrationData } from "@/types/schemas/participantForm";

export async function registerUser(data: RegistrationData, resumeUrl?: string) {
  // Authenticate the user.
  const session = await getAuthorizedSession({ skipCache: true });

  if (session.session.isRegistered) {
    const t = await getTranslations("register");
    throw new Error(t("errors.alreadyRegistered"));
  }

  await db.transaction(async (tx) => {
    await tx.insert(participantInfoTable).values({
      userId: session.session.userId,
      firstName: data.firstName,
      lastName: data.lastName,
      phoneNumber: data.phoneNumber,
      age: data.age,
      resumeUrl: resumeUrl ?? "",
      genderIdentity: data.genderIdentity ?? "",
      race: data.race.join(", ") ?? "",
      hispanicOrLatino: data.hispanicOrLatino ?? "",
      countryOfResidence: data.countryOfResidence ?? "",
      tShirtSize: data.tShirtSize,
      dietaryRestrictions: data.dietaryRestrictions ?? "",
      specialAccommodations: data.specialAccommodations ?? "",
      currentSchool: data.currentSchool ?? "",
      levelOfStudy: data.levelOfStudy ?? "",
      major: data.major?.join(", ") ?? "",
      minor: data.minor?.join(", ") ?? "",
      previousHackathons: data.previousHackathons ?? 0,
      chaperoneFirstName: data.chaperoneFirstName ?? "",
      chaperoneLastName: data.chaperoneLastName ?? "",
      chaperoneEmail: data.chaperoneEmail ?? "",
      chaperonePhoneNumber: data.chaperonePhoneNumber ?? "",
      agreeHackKUCode: data.agreeHackKUCode,
      agreeMLHCode: data.agreeMLHCode,
      shareWithMLH: data.shareWithMLH ?? false,
      receiveEmails: data.receiveEmails ?? false,
      shareEmailWithSponsors: data.shareEmailWithSponsors ?? false,
      isHighSchoolStudent: data.levelOfStudy === "High School",
    });
    await tx
      .update(userTable)
      .set({ isRegistered: true })
      .where(eq(userTable.id, session.session.userId));
  });
  return { success: true };
}
