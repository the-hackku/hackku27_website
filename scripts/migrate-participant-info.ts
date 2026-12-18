import { eq } from "drizzle-orm";
import {
  type ParticipantInfoSelect,
  type RegistrationInfoInsert,
  registrationInfo as registrationInfoTable,
  type TShirtSize,
  user as userTable,
} from "@/db/schema";
import { db } from "@/lib/db";
import {
  participantRegistrationSchema,
  type RegistrationRoleInfo,
  tShirtSizeSchema,
} from "@/types/schemas/participantForm";

const TSHIRT_ALIASES: Record<string, TShirtSize> = {
  "2XL": "XXL",
  "3XL": "XXXL",
};

function normalizeOptionalString(
  value: string | null | undefined,
): string | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function splitCsv(value: string | null | undefined): string[] {
  if (!value) {
    return [];
  }
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function splitOptionalCsv(
  value: string | null | undefined,
): string[] | undefined {
  const items = splitCsv(value);
  return items.length > 0 ? items : undefined;
}

function coerceTShirtSize(raw: string): TShirtSize {
  const normalized = raw.trim().toUpperCase();
  const aliased = TSHIRT_ALIASES[normalized] ?? normalized;
  const parsed = tShirtSizeSchema.safeParse(aliased);
  return parsed.success ? parsed.data : "M";
}

export interface MappedMigrationRecord {
  insertRow: RegistrationInfoInsert;
  validationIssues: string[];
}

export function mapParticipantInfoToRegistration(
  row: ParticipantInfoSelect,
): MappedMigrationRecord {
  const candidate = {
    firstName: row.firstName,
    lastName: row.lastName,
    resumeUrl: normalizeOptionalString(row.resumeUrl),
    tShirtSize: row.tShirtSize,
    dietaryRestrictions: normalizeOptionalString(row.dietaryRestrictions),
    specialAccommodations: normalizeOptionalString(row.specialAccommodations),
    agreeHackKUCode: row.agreeHackKUCode,
    agreeMLHCode: row.agreeMLHCode,
    // Legacy participantInfo did not store photoWaiver, though it was required on the form.
    photoWaiver: true,
    phoneNumber: row.phoneNumber,
    age: row.age,
    genderIdentity: normalizeOptionalString(row.genderIdentity),
    race: splitCsv(row.race),
    hispanicOrLatino: row.hispanicOrLatino,
    countryOfResidence: row.countryOfResidence,
    currentSchool: row.currentSchool ?? "",
    levelOfStudy:
      normalizeOptionalString(row.levelOfStudy) ??
      (row.isHighSchoolStudent ? "High School" : undefined),
    major: splitOptionalCsv(row.major),
    minor: splitOptionalCsv(row.minor),
    previousHackathons: row.previousHackathons ?? 0,
    chaperoneFirstName: normalizeOptionalString(row.chaperoneFirstName),
    chaperoneLastName: normalizeOptionalString(row.chaperoneLastName),
    chaperoneEmail: normalizeOptionalString(row.chaperoneEmail),
    chaperonePhoneNumber: normalizeOptionalString(row.chaperonePhoneNumber),
    shareWithMLH: row.shareWithMLH,
    receiveEmails: row.receiveEmails,
    shareEmailWithSponsors: row.shareEmailWithSponsors,
  };

  const parsed = participantRegistrationSchema.safeParse(candidate);

  if (parsed.success) {
    const {
      firstName,
      lastName,
      resumeUrl,
      tShirtSize,
      dietaryRestrictions,
      specialAccommodations,
      agreeHackKUCode,
      agreeMLHCode,
      photoWaiver,
      ...roleInfo
    } = parsed.data;

    return {
      insertRow: {
        userId: row.userId,
        role: "hacker",
        firstName,
        lastName,
        resumeUrl: resumeUrl ?? null,
        tShirtSize,
        dietaryRestrictions: dietaryRestrictions ?? null,
        specialAccommodations: specialAccommodations ?? null,
        agreeHackKUCode,
        agreeMLHCode,
        photoWaiver,
        roleInfo,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      },
      validationIssues: [],
    };
  }

  const validationIssues = parsed.error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
    return `${path}: ${issue.message}`;
  });

  const {
    firstName,
    lastName,
    resumeUrl,
    tShirtSize,
    dietaryRestrictions,
    specialAccommodations,
    agreeHackKUCode,
    agreeMLHCode,
    photoWaiver,
    ...fallbackRoleInfo
  } = candidate;

  return {
    insertRow: {
      userId: row.userId,
      role: "hacker",
      firstName,
      lastName,
      resumeUrl: resumeUrl ?? null,
      tShirtSize: coerceTShirtSize(tShirtSize),
      dietaryRestrictions: dietaryRestrictions ?? null,
      specialAccommodations: specialAccommodations ?? null,
      agreeHackKUCode,
      agreeMLHCode,
      photoWaiver,
      roleInfo: fallbackRoleInfo as unknown as RegistrationRoleInfo,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    },
    validationIssues,
  };
}

export async function migrateParticipantInfo({
  dryRun = false,
}: {
  dryRun?: boolean;
} = {}) {
  console.log(
    dryRun
      ? "[DRY RUN] Starting ParticipantInfo -> RegistrationInfo migration..."
      : "Starting ParticipantInfo -> RegistrationInfo migration...",
  );

  const [participants, existingRegistrations, users] = await Promise.all([
    db.query.participantInfo.findMany(),
    db.query.registrationInfo.findMany({
      columns: { userId: true },
    }),
    db.query.user.findMany({
      columns: { id: true, role: true, isRegistered: true },
    }),
  ]);

  const migratedUserIds = new Set(
    existingRegistrations.map((record) => record.userId),
  );
  const usersById = new Map(users.map((u) => [u.id, u]));

  const rowsToInsert: RegistrationInfoInsert[] = [];
  const userUpdates: Array<{
    id: string;
    isRegistered: boolean;
    role: string;
  }> = [];

  let skippedCount = 0;
  let warningCount = 0;

  for (const participant of participants) {
    const userRecord = usersById.get(participant.userId);
    if (!userRecord) {
      console.warn(
        `[WARN] Skipping participantInfo ${participant.id}: referenced user ${participant.userId} does not exist.`,
      );
      skippedCount += 1;
      continue;
    }

    const normalizedRole = userRecord.role.toLowerCase();
    if (!userRecord.isRegistered || userRecord.role !== normalizedRole) {
      userUpdates.push({
        id: userRecord.id,
        isRegistered: true,
        role: normalizedRole,
      });
    }

    if (migratedUserIds.has(participant.userId)) {
      skippedCount += 1;
      continue;
    }

    const { insertRow, validationIssues } =
      mapParticipantInfoToRegistration(participant);

    if (validationIssues.length > 0) {
      warningCount += 1;
      console.warn(
        `[WARN] Validation issues for participantInfo=${participant.id} userId=${participant.userId} (will migrate anyway):\n  - ${validationIssues.join("\n  - ")}`,
      );
    }

    rowsToInsert.push(insertRow);
    migratedUserIds.add(participant.userId);
  }

  if (dryRun) {
    console.log(
      `[DRY RUN] Found ${participants.length} participantInfo records: would migrate ${rowsToInsert.length}, skip ${skippedCount}, update ${userUpdates.length} user records, with ${warningCount} validation warnings.`,
    );
    return {
      total: participants.length,
      migrated: rowsToInsert.length,
      skipped: skippedCount,
      usersUpdated: userUpdates.length,
      warnings: warningCount,
      dryRun: true,
    };
  }

  await db.transaction(async (tx) => {
    if (rowsToInsert.length > 0) {
      await tx
        .insert(registrationInfoTable)
        .values(rowsToInsert)
        .onConflictDoNothing({ target: registrationInfoTable.userId });
    }

    for (const update of userUpdates) {
      await tx
        .update(userTable)
        .set({
          isRegistered: update.isRegistered,
          role: update.role,
        })
        .where(eq(userTable.id, update.id));
    }
  });

  console.log(
    `Migration complete: ${participants.length} participantInfo records processed, ${rowsToInsert.length} migrated, ${skippedCount} skipped, ${userUpdates.length} user records updated, ${warningCount} validation warnings.`,
  );

  return {
    total: participants.length,
    migrated: rowsToInsert.length,
    skipped: skippedCount,
    usersUpdated: userUpdates.length,
    warnings: warningCount,
    dryRun: false,
  };
}

if (import.meta.main) {
  const dryRun = process.argv.includes("--dry-run");
  migrateParticipantInfo({ dryRun })
    .then(() => {
      process.exit(0);
    })
    .catch((error) => {
      console.error("Migration failed:", error);
      process.exit(1);
    });
}
