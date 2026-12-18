import { z } from "zod";
import { participantRegistrationSchema } from "@/types/schemas/participantForm";

const EMAIL_DOMAIN_REGEX =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

const SLUG_NON_ALNUM_REGEX = /[^a-z0-9]+/g;
const SLUG_TRIM_DASH_REGEX = /^-+|-+$/g;

const participantShape = participantRegistrationSchema.shape;

const headCountSchema = z.coerce
  .number()
  .int("Head count must be a whole number.")
  .positive("Head count must be at least 1.");

export const GROUP_REGISTRATION_METADATA_TYPE = "group_registration" as const;

export const groupRegistrationTypeValues = [
  "participating",
  "visiting",
] as const;
export const groupRegistrationTypeSchema = z.enum(groupRegistrationTypeValues);
export type GroupRegistrationType = z.infer<typeof groupRegistrationTypeSchema>;

export const supportedSignInProviderValues = [
  "google",
  "github",
  "discord",
  "mymlh",
  "email",
] as const;
export const supportedSignInProviderSchema = z.enum(
  supportedSignInProviderValues,
);
export type SupportedSignInProvider = z.infer<
  typeof supportedSignInProviderSchema
>;

export const SIGN_IN_PROVIDER_LABELS: Record<SupportedSignInProvider, string> =
  {
    google: "Google",
    github: "GitHub",
    discord: "Discord",
    mymlh: "MyMLH",
    email: "Email",
  };

export const allowedEmailDomainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    EMAIL_DOMAIN_REGEX,
    "Enter a valid domain without '@' (e.g., ku.edu or home.ku.edu).",
  );

/**
 * Participant registration fields that a group leader may prefill and lock
 * for all members of a `participating` group registration.
 * Excludes personal identity fields (firstName, lastName, resumeUrl) and
 * personal legal consent checkboxes (agreeHackKUCode, agreeMLHCode, photoWaiver).
 */
export const prefilledQuestionsSchema = z
  .object({
    currentSchool: participantShape.currentSchool,
    otherSchool: participantShape.otherSchool,
    levelOfStudy: participantShape.levelOfStudy,
    countryOfResidence: participantShape.countryOfResidence,
    chaperoneFirstName: participantShape.chaperoneFirstName,
    chaperoneLastName: participantShape.chaperoneLastName,
    chaperoneEmail: participantShape.chaperoneEmail,
    chaperonePhoneNumber: participantShape.chaperonePhoneNumber,
    tShirtSize: participantShape.tShirtSize,
    major: participantShape.major,
    minor: participantShape.minor,
    dietaryRestrictions: participantShape.dietaryRestrictions,
    specialAccommodations: participantShape.specialAccommodations,
    shareWithMLH: participantShape.shareWithMLH,
    receiveEmails: participantShape.receiveEmails,
    shareEmailWithSponsors: participantShape.shareEmailWithSponsors,
  })
  .partial()
  .strict();

export type PrefilledQuestions = z.infer<typeof prefilledQuestionsSchema>;
export type PrefilledQuestionKey = keyof PrefilledQuestions;

export const PREFILLED_QUESTION_LABELS: Record<PrefilledQuestionKey, string> = {
  currentSchool: "Current School",
  otherSchool: "Other School",
  levelOfStudy: "Level of Study",
  countryOfResidence: "Country of Residence",
  chaperoneFirstName: "Chaperone First Name",
  chaperoneLastName: "Chaperone Last Name",
  chaperoneEmail: "Chaperone Email",
  chaperonePhoneNumber: "Chaperone Phone Number",
  tShirtSize: "T-Shirt Size",
  major: "Major",
  minor: "Minor",
  dietaryRestrictions: "Dietary Restrictions",
  specialAccommodations: "Special Accommodations",
  shareWithMLH: "Share with MLH",
  receiveEmails: "Receive HackKU Emails",
  shareEmailWithSponsors: "Share Email with Sponsors",
};

export const PREFILLED_SHARED_COLUMN_KEYS = new Set<PrefilledQuestionKey>([
  "tShirtSize",
  "dietaryRestrictions",
  "specialAccommodations",
]);

export const groupRegistrationMetadataSchema = z
  .object({
    type: z.literal(GROUP_REGISTRATION_METADATA_TYPE),
    registrationType: groupRegistrationTypeSchema,
    requiredSignInProvider: supportedSignInProviderSchema.optional(),
    allowedEmailDomain: allowedEmailDomainSchema.optional(),
    prefilledQuestions: prefilledQuestionsSchema.optional(),
    visitStartTime: z.iso.datetime({ offset: true }).optional(),
    headCount: headCountSchema.optional(),
  })
  .superRefine((val, ctx) => {
    if (
      val.registrationType === "visiting" &&
      val.prefilledQuestions &&
      Object.keys(val.prefilledQuestions).length > 0
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["prefilledQuestions"],
        message:
          "Prefilled questions are only allowed for participating groups.",
      });
    }
  });

export type GroupRegistrationMetadata = z.infer<
  typeof groupRegistrationMetadataSchema
>;

export type OrganizationMetadata =
  | GroupRegistrationMetadata
  | Record<string, unknown>;

export const createGroupRegistrationInputSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, "Group name must be at least 2 characters.")
      .max(120, "Group name must be at most 120 characters."),
    registrationType: groupRegistrationTypeSchema.default("participating"),
    requiredSignInProvider: supportedSignInProviderSchema.optional(),
    allowedEmailDomain: allowedEmailDomainSchema.optional(),
    prefilledQuestions: prefilledQuestionsSchema.optional(),
    visitStartTime: z.iso.datetime({ offset: true }).optional(),
    headCount: headCountSchema.optional(),
  })
  .superRefine((val, ctx) => {
    if (
      val.registrationType === "visiting" &&
      val.prefilledQuestions &&
      Object.keys(val.prefilledQuestions).length > 0
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["prefilledQuestions"],
        message:
          "Prefilled questions are only allowed for participating groups.",
      });
    }
  });

export type CreateGroupRegistrationInput = z.infer<
  typeof createGroupRegistrationInputSchema
>;

export const updateGroupRegistrationInputSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, "Group name must be at least 2 characters.")
      .max(120, "Group name must be at most 120 characters.")
      .optional(),
    registrationType: groupRegistrationTypeSchema,
    requiredSignInProvider: supportedSignInProviderSchema.nullable().optional(),
    allowedEmailDomain: allowedEmailDomainSchema.nullable().optional(),
    prefilledQuestions: prefilledQuestionsSchema.nullable().optional(),
    visitStartTime: z.iso.datetime({ offset: true }).nullable().optional(),
    headCount: headCountSchema.nullable().optional(),
  })
  .superRefine((val, ctx) => {
    if (
      val.registrationType === "visiting" &&
      val.prefilledQuestions &&
      Object.keys(val.prefilledQuestions).length > 0
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["prefilledQuestions"],
        message:
          "Prefilled questions are only allowed for participating groups.",
      });
    }
  });

export type UpdateGroupRegistrationInput = z.infer<
  typeof updateGroupRegistrationInputSchema
>;

export function isGroupRegistrationMetadata(
  metadata: unknown,
): metadata is GroupRegistrationMetadata {
  if (!metadata || typeof metadata !== "object") {
    return false;
  }
  return (
    (metadata as { type?: unknown }).type === GROUP_REGISTRATION_METADATA_TYPE
  );
}

export function parseGroupRegistrationMetadata(
  metadata: unknown,
): GroupRegistrationMetadata | null {
  const raw =
    typeof metadata === "string"
      ? (() => {
          try {
            return JSON.parse(metadata) as unknown;
          } catch {
            return null;
          }
        })()
      : metadata;
  const parsed = groupRegistrationMetadataSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function matchesAllowedEmailDomain(
  email: string,
  allowedDomain: string,
): boolean {
  const parts = email.trim().toLowerCase().split("@");
  if (parts.length !== 2) {
    return false;
  }
  return parts[1] === allowedDomain.trim().toLowerCase();
}

export function isGroupCutoffPassed(
  visitStartTime?: string | null,
  now: Date = new Date(),
): boolean {
  if (!visitStartTime) {
    return false;
  }
  const cutoff = new Date(visitStartTime);
  if (Number.isNaN(cutoff.getTime())) {
    return false;
  }
  return now.getTime() >= cutoff.getTime();
}

export function slugifyGroupName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(SLUG_NON_ALNUM_REGEX, "-")
    .replace(SLUG_TRIM_DASH_REGEX, "")
    .slice(0, 32);
  return base || "group";
}

export function generateGroupJoinCode(name: string): string {
  // biome-ignore lint/security/noSecrets: Alphanumeric character set for random join code suffix
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let suffix = "";
  for (const byte of bytes) {
    suffix += alphabet[byte % alphabet.length];
  }
  return `${slugifyGroupName(name)}-${suffix}`;
}

export interface PublicGroupInfo {
  exists: boolean;
  name?: string;
  requiredSignInProvider?: SupportedSignInProvider;
  isClosed?: boolean;
  isFull?: boolean;
}

export interface OverwriteFieldPreview {
  field: PrefilledQuestionKey;
  label: string;
  currentValue: string;
  newValue: string;
}

export type GroupJoinEvaluation =
  | { status: "not_found" }
  | { status: "closed"; groupName: string }
  | { status: "full"; groupName: string }
  | {
      status: "already_member";
      groupName: string;
      registrationType: GroupRegistrationMetadata["registrationType"];
      isRegistered: boolean;
    }
  | {
      status: "wrong_provider";
      groupName: string;
      requiredSignInProvider: SupportedSignInProvider;
    }
  | {
      status: "wrong_domain";
      groupName: string;
      allowedEmailDomain: string;
      userEmail: string;
    }
  | {
      status: "in_other_group";
      groupName: string;
      currentGroupName: string;
    }
  | { status: "conflict_hacker_to_visiting"; groupName: string }
  | { status: "conflict_visitor_to_participating"; groupName: string }
  | {
      status: "conflict_incompatible_role";
      groupName: string;
      currentRole: string;
    }
  | {
      status: "ready_implicit_join";
      groupName: string;
      registrationType: GroupRegistrationMetadata["registrationType"];
    }
  | {
      status: "ready_consent_new";
      groupName: string;
      registrationType: GroupRegistrationMetadata["registrationType"];
    }
  | {
      status: "ready_consent_overwrite";
      groupName: string;
      registrationType: GroupRegistrationMetadata["registrationType"];
      overwrittenFields: OverwriteFieldPreview[];
    };

export type ActionResult<T = undefined> =
  | ({ success: true } & (T extends undefined ? object : { data: T }))
  | {
      success: false;
      error: string;
      fieldErrors?: Record<string, string[] | undefined>;
    };

export interface GroupMemberSummary {
  memberId: string;
  userId: string;
  name: string;
  email: string;
  orgRole: string;
  globalRole: string;
  isRegistered: boolean;
  joinedAt: string;
}

export interface GroupRegistrationSummary {
  id: string;
  name: string;
  slug: string;
  metadata: GroupRegistrationMetadata;
  createdAt: string;
  members: GroupMemberSummary[];
  managers: GroupMemberSummary[];
}

export function splitPrefilledQuestions(prefilled: PrefilledQuestions): {
  sharedColumns: Partial<{
    tShirtSize: PrefilledQuestions["tShirtSize"];
    dietaryRestrictions: string | null;
    specialAccommodations: string | null;
  }>;
  roleInfoPatch: Record<string, unknown>;
} {
  const sharedColumns: Partial<{
    tShirtSize: PrefilledQuestions["tShirtSize"];
    dietaryRestrictions: string | null;
    specialAccommodations: string | null;
  }> = {};
  const roleInfoPatch: Record<string, unknown> = {};

  for (const [rawKey, value] of Object.entries(prefilled)) {
    if (value === undefined) {
      continue;
    }
    const key = rawKey as PrefilledQuestionKey;
    if (PREFILLED_SHARED_COLUMN_KEYS.has(key)) {
      if (key === "tShirtSize") {
        sharedColumns.tShirtSize = value as PrefilledQuestions["tShirtSize"];
      } else if (key === "dietaryRestrictions") {
        sharedColumns.dietaryRestrictions = (value as string | null) ?? null;
      } else if (key === "specialAccommodations") {
        sharedColumns.specialAccommodations = (value as string | null) ?? null;
      }
    } else {
      roleInfoPatch[key] = value;
    }
  }

  return { sharedColumns, roleInfoPatch };
}
