import { z } from "zod";

const VERCEL_BLOB_HOST_REGEX =
  /^[a-z0-9-]+\.public\.blob\.vercel-storage\.com$/i;

function checkAllowedResumeUrl(value: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }

  if (
    parsed.protocol === "https:" &&
    VERCEL_BLOB_HOST_REGEX.test(parsed.hostname) &&
    parsed.pathname.length > 1
  ) {
    return true;
  }

  if (
    process.env.NODE_ENV === "development" &&
    parsed.protocol === "http:" &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") &&
    parsed.port.length > 0 &&
    parsed.pathname.length > 1
  ) {
    return true;
  }

  return false;
}

const resumeUrlValidator = z
  .url({ message: "Resume URL must be a valid URL." })
  .refine(checkAllowedResumeUrl, {
    message: "Resume URL must point to a valid uploaded resume.",
  });

const emailValidator = z.email({
  message: "Please enter a valid email address.",
});

const e164Validator = z.e164({
  message: "Please enter a valid phone number in E.164 format.",
});

const participantRoleInfoFields = {
  phoneNumber: z.e164(),
  age: z.coerce
    .number()
    .int()
    .min(14, "You must be at least 14 years old.")
    .max(100, "You must be at most 100 years old."),
  genderIdentity: z
    .enum(["Male", "Female", "Non-binary", "Other", "Prefer not to Answer"])
    .optional(),
  race: z.array(z.string()).min(1, "Select at least one option"),
  hispanicOrLatino: z.enum(["Yes", "No", "Prefer not to answer"]),
  countryOfResidence: z.string().min(2, "Please enter a valid country."),
  currentSchool: z
    .string()
    .trim()
    .min(3, "School name must be at least 3 characters."),
  otherSchool: z.string().optional(),
  levelOfStudy: z.enum(["High School", "Undergraduate", "Graduate", "Other"]),
  major: z.array(z.string()).optional(),
  minor: z.array(z.string()).optional(),
  previousHackathons: z.coerce
    .number()
    .int("Must be a whole number.")
    .min(0, "Must be 0 or greater."),
  chaperoneFirstName: z.string().optional(),
  chaperoneLastName: z.string().optional(),
  chaperoneEmail: z.string().optional(),
  chaperonePhoneNumber: z.string().optional(),
  shareWithMLH: z.boolean().refine((value) => value === true, {
    message: "You must agree to share your data with MLH and DEV.",
  }),
  receiveEmails: z.boolean().optional(),
  shareEmailWithSponsors: z.boolean().optional(),
};

function validateParticipantRoleInfo(
  data: {
    levelOfStudy: string;
    chaperoneFirstName?: string;
    chaperoneLastName?: string;
    chaperoneEmail?: string;
    chaperonePhoneNumber?: string;
    currentSchool: string;
    otherSchool?: string;
  },
  ctx: z.RefinementCtx,
) {
  if (data.levelOfStudy === "High School") {
    if (!data.chaperoneFirstName?.trim()) {
      ctx.addIssue({
        code: "custom",
        path: ["chaperoneFirstName"],
        message: "Chaperone first name is required for high school students.",
      });
    }
    if (!data.chaperoneLastName?.trim()) {
      ctx.addIssue({
        code: "custom",
        path: ["chaperoneLastName"],
        message: "Chaperone last name is required for high school students.",
      });
    }
    if (!data.chaperoneEmail?.trim()) {
      ctx.addIssue({
        code: "custom",
        path: ["chaperoneEmail"],
        message: "Chaperone email is required for high school students.",
      });
    } else if (!emailValidator.safeParse(data.chaperoneEmail.trim()).success) {
      ctx.addIssue({
        code: "custom",
        path: ["chaperoneEmail"],
        message: "Please enter a valid chaperone email address.",
      });
    }
    if (!data.chaperonePhoneNumber?.trim()) {
      ctx.addIssue({
        code: "custom",
        path: ["chaperonePhoneNumber"],
        message: "Chaperone phone number is required for high school students.",
      });
    } else if (
      !e164Validator.safeParse(data.chaperonePhoneNumber.trim()).success
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["chaperonePhoneNumber"],
        message: "Please enter a valid chaperone phone number.",
      });
    }
  }
  if (data.currentSchool === "Other" && !data.otherSchool?.trim()) {
    ctx.addIssue({
      code: "custom",
      path: ["otherSchool"],
      message: "Please specify your school.",
    });
  }
}

export const isAllowedResumeUrl = checkAllowedResumeUrl;
export const resumeUrlSchema = resumeUrlValidator;

export const registrationRoleValues = [
  "hacker",
  "mentor",
  "judge",
  "visitor",
] as const;
export const registrationRoleSchema = z.enum(registrationRoleValues);
export type RegisterableRole = z.infer<typeof registrationRoleSchema>;

export const tShirtSizeValues = ["S", "M", "L", "XL", "XXL", "XXXL"] as const;
export const tShirtSizeSchema = z.enum(tShirtSizeValues);

export const baseRegistrationSchema = z.object({
  firstName: z.string().min(2, {
    message: "First name must be at least 2 characters.",
  }),
  lastName: z.string().min(2, {
    message: "Last name must be at least 2 characters.",
  }),
  resumeUrl: resumeUrlSchema.optional(),
  tShirtSize: tShirtSizeSchema,
  dietaryRestrictions: z.string().optional(),
  specialAccommodations: z.string().optional(),
  agreeHackKUCode: z.boolean().refine((value) => value === true, {
    message: "You must agree to the HackKU Code of Conduct.",
  }),
  agreeMLHCode: z.boolean().refine((value) => value === true, {
    message: "You must agree to the MLH Code of Conduct.",
  }),
  photoWaiver: z.boolean().refine((value) => value === true, {
    message: "You must agree to the photo waiver.",
  }),
});

export const hackerRoleInfoSchema = z
  .object(participantRoleInfoFields)
  .superRefine(validateParticipantRoleInfo);

// TODO: Define mentor-specific registration fields when mentor form requirements are finalized.
export const mentorRoleInfoSchema = z.object({});

// TODO: Define judge-specific registration fields when judge form requirements are finalized.
export const judgeRoleInfoSchema = z.object({});

export const visitorRoleInfoSchema = z.object({});

export const visitorRegistrationSchema = z.object({
  firstName: z.string().trim().min(1, {
    message: "First name is required.",
  }),
  lastName: z.string().trim().min(1, {
    message: "Last name is required.",
  }),
  agreeHackKUCode: z.boolean().refine((value) => value === true, {
    message: "You must agree to the HackKU Code of Conduct.",
  }),
  agreeMLHCode: z.boolean().refine((value) => value === true, {
    message: "You must agree to the MLH Code of Conduct.",
  }),
  photoWaiver: z.boolean().refine((value) => value === true, {
    message: "You must agree to the photo waiver.",
  }),
});

export const participantRegistrationSchema = baseRegistrationSchema
  .extend(participantRoleInfoFields)
  .superRefine(validateParticipantRoleInfo);

/** Client-side registration schema that allows a local `File` before `/api/upload` runs. */
export const clientParticipantRegistrationSchema = baseRegistrationSchema
  .extend({
    ...participantRoleInfoFields,
    resumeUrl: z
      .union([
        z.custom<File>(
          (val) => typeof File !== "undefined" && val instanceof File,
        ),
        resumeUrlSchema,
      ])
      .optional(),
  })
  .superRefine(validateParticipantRoleInfo);

export const mentorRegistrationSchema = baseRegistrationSchema.extend(
  mentorRoleInfoSchema.shape,
);

export const judgeRegistrationSchema = baseRegistrationSchema.extend(
  judgeRoleInfoSchema.shape,
);

export const registrationInfoSchema = z.discriminatedUnion("role", [
  z.object({
    role: z.literal("hacker"),
    roleInfo: hackerRoleInfoSchema,
  }),
  z.object({
    role: z.literal("mentor"),
    roleInfo: mentorRoleInfoSchema,
  }),
  z.object({
    role: z.literal("judge"),
    roleInfo: judgeRoleInfoSchema,
  }),
  z.object({
    role: z.literal("visitor"),
    roleInfo: visitorRoleInfoSchema,
  }),
]);

export type BaseRegistrationData = z.infer<typeof baseRegistrationSchema>;
export type HackerRoleInfo = z.infer<typeof hackerRoleInfoSchema>;
export type MentorRoleInfo = z.infer<typeof mentorRoleInfoSchema>;
export type JudgeRoleInfo = z.infer<typeof judgeRoleInfoSchema>;
export type VisitorRoleInfo = z.infer<typeof visitorRoleInfoSchema>;
export type ParticipantRegistrationData = z.infer<
  typeof participantRegistrationSchema
>;
export type MentorRegistrationData = z.infer<typeof mentorRegistrationSchema>;
export type JudgeRegistrationData = z.infer<typeof judgeRegistrationSchema>;
export type VisitorRegistrationData = z.infer<typeof visitorRegistrationSchema>;
export type RegistrationInfoData = z.infer<typeof registrationInfoSchema>;
export type RegistrationRoleInfo = RegistrationInfoData["roleInfo"];
export type AnyRegistrationData =
  | ParticipantRegistrationData
  | MentorRegistrationData
  | JudgeRegistrationData
  | VisitorRegistrationData;
