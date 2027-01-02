"use server";

import { getTranslations } from "next-intl/server";
import {
  type RoomTheme,
  reservationRequest as reservationRequestTable,
  type TimeSlot,
  themedRoomReservation as themedRoomReservationTable,
  type UserSelect,
} from "@/db/schema";
import { getAuthorizedSession } from "@/lib/auth/auth";
import { db } from "@/lib/db";

// import {
//   exportReservationRequestToGoogleSheet,
//   exportThemedRoomReservationToGoogleSheet,
// } from "@/scripts/googleSheetsExport";

export async function createReservationRequest(input: {
  teamName: string;
  teamMembers: string; // e.g. "id1, id2, id3"
  memberEmails: string; // e.g. "email1@example.com, email2@example.com"
  outOfState: boolean;
}) {
  try {
    const session = await getAuthorizedSession(
      { skipCache: true },
      { room_reservations: ["create"] },
    );
    const user = (await db.query.user.findFirst({
      where: { id: session.session.userId },
    })) as UserSelect; // Guaranteed to exist due to the authorization check above

    const reservation = await db.insert(reservationRequestTable).values({
      userId: session.session.userId,
      teamName: input.teamName,
      memberEmails: `${user.email}, ${input.memberEmails}`,
      outOfState: input.outOfState,
    });

    // await exportReservationRequestToGoogleSheet(reservation);

    return reservation;
  } catch (error: unknown) {
    const t = await getTranslations("reservations");
    if (error instanceof Error) {
      // e.g., user already has a reservation (unique constraint), or other DB error
      throw new Error(error.message || t("errors.createFailed"), {
        cause: error,
      });
    }
    throw new Error(t("errors.createFailed"), { cause: error });
  }
}

export async function createThemedRoomReservation(data: {
  teamName: string;
  memberEmails: string[];
  timeSlot: TimeSlot;
  theme: RoomTheme;
}) {
  const session = await getAuthorizedSession(
    { skipCache: true },
    { room_reservations: ["create"] },
  );

  const existing = await db.query.themedRoomReservation.findFirst({
    where: {
      theme: data.theme,
      timeSlot: data.timeSlot,
    },
  });

  const t = await getTranslations("reservations");

  if (existing) {
    throw new Error(t("errors.slotTaken"));
  }
  const user = await db.query.user.findFirst({
    where: { id: session.session.userId },
  });
  if (!user) {
    throw new Error(t("errors.userNotFound"));
  }
  const aggEmails = `${user.email}, ${data.memberEmails}`;
  const reservation = await db.insert(themedRoomReservationTable).values({
    teamName: data.teamName,
    memberEmails: aggEmails,
    timeSlot: data.timeSlot,
    theme: data.theme,
    userId: session.session.userId,
  });
  //await exportThemedRoomReservationToGoogleSheet(reservation);
}

export async function getTakenThemeTimeCombos() {
  const reservations = await db.query.themedRoomReservation.findMany({
    columns: {
      theme: true,
      timeSlot: true,
    },
  });

  return reservations;
}
