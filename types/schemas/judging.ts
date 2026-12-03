import { z } from "zod";

export const comparisonRatingSchema = z.union([
  z.literal(-2),
  z.literal(-1),
  z.literal(1),
  z.literal(2),
]);

export const challengeRubricSchema = z.object({
  integration: z.number().int().min(0).max(3),
  execution: z.number().int().min(0).max(3),
});

export const projectIdInputSchema = z.object({
  projectId: z.string().min(1, "Project ID is required"),
});

export const judgeProjectInputSchema = z.object({
  currentProjectId: z.string().min(1, "Current project ID is required"),
  rating: comparisonRatingSchema.nullable(),
  comment: z.string().max(2000).nullable().optional(),
  challengeRatings: z
    .record(z.string().min(1), challengeRubricSchema)
    .nullable()
    .optional(),
});

export const updateJudgePodiumInputSchema = z.object({
  projectIds: z
    .array(z.string().min(1))
    .min(1, "At least one project is required")
    .max(4, "Podium can contain at most 4 projects")
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "Podium projects must be unique",
    }),
});

export type ComparisonRatingInput = z.infer<typeof comparisonRatingSchema>;

export function isComparisonRating(
  value: number | null,
): value is ComparisonRatingInput {
  return value === -2 || value === -1 || value === 1 || value === 2;
}
export type ChallengeRubricInput = z.infer<typeof challengeRubricSchema>;
export type ProjectIdInput = z.infer<typeof projectIdInputSchema>;
export type JudgeProjectInput = z.infer<typeof judgeProjectInputSchema>;
export type UpdateJudgePodiumInput = z.infer<
  typeof updateJudgePodiumInputSchema
>;

export const eventTrackSchema = z.enum(["GENERAL", "THEME"]);

export const judgingPhaseSchema = z.enum([
  "NOT_STARTED",
  "MAIN_EXPO",
  "PODIUM",
  "FINALS",
  "WRAP_UP",
  "ENDED",
]);

export const transitionJudgingPhaseInputSchema = z.object({
  phase: z.enum(["MAIN_EXPO", "PODIUM", "FINALS", "WRAP_UP", "ENDED"]),
});

export const disqualifyProjectInputSchema = z.object({
  projectId: z.string().min(1, "Project ID is required"),
  reason: z.string().max(1000).nullable().optional(),
});

export const createPanelInputSchema = z
  .object({
    panelUserIds: z
      .array(z.string().min(1))
      .min(1, "At least one panel member is required")
      .refine((ids) => new Set(ids).size === ids.length, {
        message: "Panel members must be unique",
      }),
    track: eventTrackSchema.nullable().optional(),
    challengeId: z.string().min(1).nullable().optional(),
  })
  .refine((v) => !(v.track && v.challengeId), {
    message: "A panel cannot be assigned to both a track and a challenge",
  });

export const assignPanelToTrackInputSchema = z.object({
  panelId: z.string().min(1, "Panel ID is required"),
  track: eventTrackSchema,
});

export const assignPanelToChallengeInputSchema = z.object({
  panelId: z.string().min(1, "Panel ID is required"),
  challengeId: z.string().min(1, "Challenge ID is required"),
});

export type EventTrackInput = z.infer<typeof eventTrackSchema>;
export type JudgingPhaseInput = z.infer<typeof judgingPhaseSchema>;
export type TransitionJudgingPhaseInput = z.infer<
  typeof transitionJudgingPhaseInputSchema
>;
export type DisqualifyProjectInput = z.infer<
  typeof disqualifyProjectInputSchema
>;
export type CreatePanelInput = z.infer<typeof createPanelInputSchema>;
export type AssignPanelToTrackInput = z.infer<
  typeof assignPanelToTrackInputSchema
>;
export type AssignPanelToChallengeInput = z.infer<
  typeof assignPanelToChallengeInputSchema
>;

export interface TrackEvaluationFormValues {
  rating: ComparisonRatingInput | null;
  challengeRatings: Record<
    string,
    { integration?: number; execution?: number }
  >;
  comment: string;
}

export function createTrackEvaluationFormSchema(
  hasPreviousProject: boolean,
  requiredChallengeIds: readonly string[],
) {
  const partialChallengeRubricSchema = z.object({
    integration: z.number().int().min(0).max(3).optional(),
    execution: z.number().int().min(0).max(3).optional(),
  });

  return z
    .object({
      rating: comparisonRatingSchema.nullable(),
      challengeRatings: z.record(z.string(), partialChallengeRubricSchema),
      comment: z.string().max(2000, "Note must be 2000 characters or fewer"),
    })
    .superRefine((values, ctx) => {
      if (hasPreviousProject && !isComparisonRating(values.rating)) {
        ctx.addIssue({
          code: "custom",
          path: ["rating"],
          message: "Select how this project compares to your previous project",
        });
      }
      if (!hasPreviousProject && values.rating !== null) {
        ctx.addIssue({
          code: "custom",
          path: ["rating"],
          message: "First project cannot have a comparison rating",
        });
      }

      for (const challengeId of requiredChallengeIds) {
        const rubric = values.challengeRatings[challengeId];
        if (
          rubric?.integration === undefined ||
          !Number.isInteger(rubric.integration) ||
          rubric.integration < 0 ||
          rubric.integration > 3
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["challengeRatings", challengeId, "integration"],
            message: "Select an Integration score (0-3)",
          });
        }
        if (
          rubric?.execution === undefined ||
          !Number.isInteger(rubric.execution) ||
          rubric.execution < 0 ||
          rubric.execution > 3
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["challengeRatings", challengeId, "execution"],
            message: "Select an Execution score (0-3)",
          });
        }
      }
    });
}
