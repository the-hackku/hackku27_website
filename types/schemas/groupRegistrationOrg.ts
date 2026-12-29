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
 * Excludes personal identity fields, personal preferences (t-shirt, dietary,
 * accommodations, email/sponsor/MLH sharing), and personal legal waivers.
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
    major: participantShape.major,
    minor: participantShape.minor,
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
  major: "Major",
  minor: "Minor",
};

export const PREFILLED_SHARED_COLUMN_KEYS = new Set<PrefilledQuestionKey>([]);

export const groupRegistrationMetadataSchema = z
  .object({
    type: z.literal(GROUP_REGISTRATION_METADATA_TYPE),
    registrationType: groupRegistrationTypeSchema,
    requiredSignInProvider: supportedSignInProviderSchema.optional(),
    allowedEmailDomain: allowedEmailDomainSchema.optional(),
    prefilledQuestions: prefilledQuestionsSchema.optional(),
    visitStartTime: z.iso.datetime({ offset: true }).optional(),
    headCount: headCountSchema.optional(),
    requireApproval: z.boolean().optional(),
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
    requireApproval: z.boolean().optional(),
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
    requireApproval: z.boolean().optional(),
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
  allowedEmailDomain?: string;
  isClosed?: boolean;
  isFull?: boolean;
}

export interface OverwriteFieldPreview {
  field: PrefilledQuestionKey;
  label: string;
  currentValue: string;
  newValue: string;
}

export interface GroupJoinDetails {
  headCount?: number;
  memberCount: number;
  visitStartTime?: string;
  requireApproval: boolean;
}

export type GroupJoinEvaluation =
  | { status: "not_found" }
  | { status: "closed"; groupName: string; groupDetails?: GroupJoinDetails }
  | { status: "full"; groupName: string; groupDetails?: GroupJoinDetails }
  | {
      status: "already_member";
      groupName: string;
      registrationType: GroupRegistrationMetadata["registrationType"];
      isRegistered: boolean;
      groupDetails?: GroupJoinDetails;
    }
  | {
      status: "already_manager";
      groupName: string;
      groupDetails?: GroupJoinDetails;
    }
  | {
      status: "wrong_provider";
      groupName: string;
      requiredSignInProvider: SupportedSignInProvider;
      groupDetails?: GroupJoinDetails;
    }
  | {
      status: "wrong_domain";
      groupName: string;
      allowedEmailDomain: string;
      userEmail: string;
      groupDetails?: GroupJoinDetails;
    }
  | {
      status: "in_other_group";
      groupName: string;
      currentGroupName: string;
      groupDetails?: GroupJoinDetails;
    }
  | {
      status: "conflict_hacker_to_visiting";
      groupName: string;
      groupDetails?: GroupJoinDetails;
    }
  | {
      status: "conflict_visitor_to_participating";
      groupName: string;
      currentGroupName?: string;
      groupDetails?: GroupJoinDetails;
    }
  | {
      status: "conflict_incompatible_role";
      groupName: string;
      currentRole: string;
      groupDetails?: GroupJoinDetails;
    }
  | {
      status: "approval_required";
      groupName: string;
      registrationType: GroupRegistrationMetadata["registrationType"];
      groupDetails?: GroupJoinDetails;
    }
  | {
      status: "approval_pending";
      groupName: string;
      groupDetails?: GroupJoinDetails;
    }
  | {
      status: "approval_rejected";
      groupName: string;
      groupDetails?: GroupJoinDetails;
    }
  | {
      status: "approval_blocked";
      groupName: string;
      groupDetails?: GroupJoinDetails;
    }
  | {
      status: "join_failed";
      groupName: string;
      error: string;
      groupDetails?: GroupJoinDetails;
    }
  | {
      status: "ready_implicit_join";
      groupName: string;
      registrationType: GroupRegistrationMetadata["registrationType"];
      groupDetails?: GroupJoinDetails;
    }
  | {
      status: "ready_consent_new";
      groupName: string;
      registrationType: GroupRegistrationMetadata["registrationType"];
      groupDetails?: GroupJoinDetails;
    }
  | {
      status: "ready_consent_overwrite";
      groupName: string;
      registrationType: GroupRegistrationMetadata["registrationType"];
      overwrittenFields: OverwriteFieldPreview[];
      groupDetails?: GroupJoinDetails;
    };

export const GROUP_PROGRESS_STEPS = [
  { id: "sign_in", label: "Sign In" },
  { id: "approval", label: "Approval" },
  { id: "join_group", label: "Join Group" },
  { id: "registration", label: "Registration" },
  { id: "complete", label: "Complete" },
] as const;

export type GroupProgressStepId = (typeof GROUP_PROGRESS_STEPS)[number]["id"];

export type GroupProgressStepState =
  | "completed"
  | "current"
  | "upcoming"
  | "blocked";

export interface GroupProgressStepStatus {
  id: GroupProgressStepId;
  label: string;
  state: GroupProgressStepState;
}

export type GroupProgressStage =
  | "sign_in"
  | "approval_required"
  | "approval_pending"
  | "approval_rejected"
  | "blocked"
  | "join_group"
  | "registration"
  | "complete";

export const GROUP_PROGRESS_STAGE_LABELS: Record<GroupProgressStage, string> = {
  sign_in: "Sign In",
  approval_required: "Needs Approval Request",
  approval_pending: "Awaiting Approval",
  approval_rejected: "Approval Declined",
  blocked: "Action Required",
  join_group: "Confirm Join",
  registration: "Completing Form",
  complete: "Registered",
};

/**
 * Computes the 5-step checkpoint state for a student going through a group
 * registration flow. The Approval checkpoint is always shown; when a group
 * does not require approval, it is automatically treated as completed once
 * the user has signed in.
 */
export function computeGroupProgressSteps(
  stage: GroupProgressStage,
  options?: { requireApproval?: boolean },
): GroupProgressStepStatus[] {
  const requireApproval = Boolean(options?.requireApproval);

  const states: Record<GroupProgressStepId, GroupProgressStepState> = {
    sign_in: "upcoming",
    approval: "upcoming",
    join_group: "upcoming",
    registration: "upcoming",
    complete: "upcoming",
  };

  switch (stage) {
    case "sign_in":
      states.sign_in = "current";
      break;
    case "approval_required":
    case "approval_pending":
      states.sign_in = "completed";
      states.approval = "current";
      break;
    case "approval_rejected":
      states.sign_in = "completed";
      states.approval = "blocked";
      break;
    case "blocked":
      states.sign_in = "completed";
      states.approval = requireApproval ? "upcoming" : "completed";
      states.join_group = "blocked";
      break;
    case "join_group":
      states.sign_in = "completed";
      states.approval = "completed";
      states.join_group = "current";
      break;
    case "registration":
      states.sign_in = "completed";
      states.approval = "completed";
      states.join_group = "completed";
      states.registration = "current";
      break;
    case "complete":
      states.sign_in = "completed";
      states.approval = "completed";
      states.join_group = "completed";
      states.registration = "completed";
      states.complete = "completed";
      break;
  }

  return GROUP_PROGRESS_STEPS.map((step) => ({
    id: step.id,
    label: step.label,
    state: states[step.id],
  }));
}

export function getGroupProgressStageFromEvaluation(
  evaluation: GroupJoinEvaluation,
): GroupProgressStage | null {
  switch (evaluation.status) {
    case "not_found":
      return null;
    case "approval_required":
      return "approval_required";
    case "approval_pending":
      return "approval_pending";
    case "approval_rejected":
      return "approval_rejected";
    case "ready_implicit_join":
    case "ready_consent_new":
    case "ready_consent_overwrite":
      return "join_group";
    case "already_member":
      return evaluation.isRegistered ? "complete" : "registration";
    case "already_manager":
      return null;
    case "closed":
    case "full":
    case "wrong_provider":
    case "wrong_domain":
    case "in_other_group":
    case "conflict_hacker_to_visiting":
    case "conflict_visitor_to_participating":
    case "conflict_incompatible_role":
    case "approval_blocked":
    case "join_failed":
      return "blocked";
  }
}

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

export interface PendingApprovalRequest {
  invitationId: string;
  userId: string | null;
  name: string;
  email: string;
  requestedAt: string;
}

export interface BlockedGroupUser {
  invitationId: string;
  userId: string | null;
  name: string;
  email: string;
  blockedAt: string;
}

export interface GroupRegistrationSummary {
  id: string;
  name: string;
  slug: string;
  metadata: GroupRegistrationMetadata;
  createdAt: string;
  members: GroupMemberSummary[];
  managers: GroupMemberSummary[];
  pendingRequests: PendingApprovalRequest[];
  blockedUsers?: BlockedGroupUser[];
}

export function splitPrefilledQuestions(prefilled: PrefilledQuestions): {
  sharedColumns: Record<string, never>;
  roleInfoPatch: Record<string, unknown>;
} {
  const roleInfoPatch: Record<string, unknown> = {};

  for (const [rawKey, value] of Object.entries(prefilled)) {
    if (value === undefined) {
      continue;
    }
    roleInfoPatch[rawKey] = value;
  }

  return { sharedColumns: {}, roleInfoPatch };
}
