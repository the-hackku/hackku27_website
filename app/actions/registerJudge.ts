"use server";

import { headers } from "next/headers";
import { auth } from "@/lib/auth/auth";
import { prisma } from "@/lib/prisma";
import type { JudgeRegistrationData } from "@/types/schemas/judge";

export async function registerJudge(
  data: JudgeRegistrationData,
  resumeUrl?: string,
) {
  // Authenticate the user.
  const session = await auth.api.getSession({
    headers: await headers(),
  });
  if (!session?.session.userId) {
    throw new Error("User not authenticated");
  }

  const user = await prisma.user.findUnique({
    where: { id: session.session.userId },
  });
  if (!user) {
    throw new Error("User not found");
  }

  if (user.isRegistered) {
    throw new Error("User is already registered");
  }

  await prisma.$transaction([
    prisma.judgeInfo.create({
      data: {
        userId: user.id,
        firstName: data.firstName,
        lastName: data.lastName,
        email: data.email,
        discordUsername: data.discordUsername ?? "",
        company: data.company ?? "",
        tShirtSize: data.tShirtSize,
        dietaryRestrictions: data.dietaryRestrictions ?? "",
        specialAccommodations: data.specialAccommodations ?? "",
        resumeUrl: resumeUrl ?? "",
        agreeHackKUCode: data.agreeHackKUCode,
        agreeMLHCode: data.agreeMLHCode,
        shareWithMLH: data.shareWithMLH,
        photoWaiver: data.photoWaiver,
      },
    }),
    prisma.user.update({
      where: { id: user.id },
      data: { isRegistered: true, role: "JUDGE" },
    }),
  ]);

  return { success: true };
}
