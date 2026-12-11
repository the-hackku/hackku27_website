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

export const projectFlagTypeSchema = z.enum([
  "ABSENT",
  "INAPPROPRIATE",
  "SUSPECTED_CHEATING",
  "TABLE_OCCUPIED",
  "CHALLENGE_MISMATCH",
]);

export const flagProjectInputSchema = z.object({
  projectId: z.string().min(1, "Project ID is required"),
  type: projectFlagTypeSchema,
  reason: z.string().trim().max(1000).nullable().optional(),
});

export const clearProjectFlagInputSchema = z.object({
  flagId: z.string().min(1, "Flag ID is required"),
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
export type ProjectFlagTypeInput = z.infer<typeof projectFlagTypeSchema>;
export type FlagProjectInput = z.infer<typeof flagProjectInputSchema>;
export type ClearProjectFlagInput = z.infer<typeof clearProjectFlagInputSchema>;
export type JudgeProjectInput = z.infer<typeof judgeProjectInputSchema>;
export type UpdateJudgePodiumInput = z.infer<
  typeof updateJudgePodiumInputSchema
>;

export const eventTrackSchema = z.enum(["GENERAL", "THEME"]);

export const judgingPhaseSchema = z.enum([
  "NOT_STARTED",
  "CHECK_IN",
  "MAIN_EXPO",
  "PODIUM",
  "FINALS",
  "ENDED",
]);

export const transitionJudgingPhaseInputSchema = z.object({
  phase: z.enum(["CHECK_IN", "MAIN_EXPO", "PODIUM", "FINALS", "ENDED"]),
});

export const createChallengeInputSchema = z.object({
  name: z.string().trim().min(1, "Challenge name is required").max(120),
  description: z.string().trim().max(500).nullable().optional(),
  isSponsor: z.boolean(),
});

export const updateChallengeInputSchema = z.object({
  challengeId: z.string().min(1, "Challenge ID is required"),
  name: z.string().trim().min(1, "Challenge name is required").max(120),
  description: z.string().trim().max(500).nullable().optional(),
  isSponsor: z.boolean(),
});

export const deleteChallengeInputSchema = z.object({
  challengeId: z.string().min(1, "Challenge ID is required"),
});

export const judgeInfoIdInputSchema = z.object({
  judgeInfoId: z.string().min(1, "Judge ID is required"),
});

export const removeProjectFromChallengeInputSchema = z.object({
  projectId: z.string().min(1, "Project ID is required"),
  challengeId: z.string().min(1, "Challenge ID is required"),
});

export const setJudgePresenceInputSchema = z.object({
  judgeInfoId: z.string().min(1, "Judge ID is required"),
  isPresent: z.boolean(),
});

export const setupJudgeInfoInputSchema = z
  .object({
    userId: z.string().min(1, "User ID is required"),
    track: eventTrackSchema.nullable().optional(),
    sponsorAssignmentId: z.string().min(1).nullable().optional(),
    isPresent: z.boolean().optional(),
  })
  .refine((v) => Boolean(v.track) !== Boolean(v.sponsorAssignmentId), {
    message: "Select either a track or a sponsor challenge",
  });

export const setProjectPriorityInputSchema = z
  .object({
    projectId: z.string().min(1, "Project ID is required"),
    mode: z.enum(["NONE", "PERMANENT", "LIMITED"]),
    visitLimit: z.number().int().min(1).max(50).nullable().optional(),
  })
  .refine(
    (v) =>
      v.mode !== "LIMITED" ||
      (typeof v.visitLimit === "number" && v.visitLimit >= 1),
    {
      message: "Specify a visit limit of at least 1",
    },
  );

export const updateProjectLocationInputSchema = z.object({
  projectId: z.string().min(1, "Project ID is required"),
  location: z.string().trim().max(50).nullable(),
});

export const batchProjectIdsInputSchema = z.object({
  projectIds: z.array(z.string().min(1)).min(1, "Select at least one project"),
});

export const batchDisqualifyProjectsInputSchema = z.object({
  projectIds: z.array(z.string().min(1)).min(1, "Select at least one project"),
  reason: z.string().max(1000).nullable().optional(),
});

export const batchSetJudgePresenceInputSchema = z.object({
  judgeInfoIds: z.array(z.string().min(1)).min(1, "Select at least one judge"),
  isPresent: z.boolean(),
});

export const batchSetupJudgeInfoInputSchema = z
  .object({
    userIds: z.array(z.string().min(1)).min(1, "Select at least one user"),
    track: eventTrackSchema.nullable().optional(),
    sponsorAssignmentId: z.string().min(1).nullable().optional(),
    isPresent: z.boolean().optional(),
  })
  .refine((v) => Boolean(v.track) !== Boolean(v.sponsorAssignmentId), {
    message: "Select either a track or a sponsor challenge",
  });

export const updateJudgeAssignmentInputSchema = z
  .object({
    judgeInfoId: z.string().min(1, "Judge ID is required"),
    track: eventTrackSchema.nullable().optional(),
    sponsorAssignmentId: z.string().min(1).nullable().optional(),
  })
  .refine((v) => Boolean(v.track) !== Boolean(v.sponsorAssignmentId), {
    message: "Select either a track or a sponsor challenge",
  });

export const startRehearsalInputSchema = z.object({
  keepRehearsalLogs: z.boolean(),
});

export const disqualifyProjectInputSchema = z.object({
  projectId: z.string().min(1, "Project ID is required"),
  reason: z.string().max(1000).nullable().optional(),
});

export const createPanelInputSchema = z.object({
  panelUserIds: z
    .array(z.string().min(1))
    .min(1, "At least one panel member is required")
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "Panel members must be unique",
    }),
  tracks: z
    .array(eventTrackSchema)
    .refine((tracks) => new Set(tracks).size === tracks.length, {
      message: "Assigned tracks must be unique",
    })
    .default([]),
  challengeIds: z
    .array(z.string().min(1))
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "Assigned challenges must be unique",
    })
    .default([]),
});

export const updatePanelInputSchema = z.object({
  panelId: z.string().min(1, "Panel ID is required"),
  panelUserIds: z
    .array(z.string().min(1))
    .min(1, "A panel must have at least one member")
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "Panel members must be unique",
    }),
  tracks: z
    .array(eventTrackSchema)
    .refine((tracks) => new Set(tracks).size === tracks.length, {
      message: "Assigned tracks must be unique",
    }),
  challengeIds: z
    .array(z.string().min(1))
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "Assigned challenges must be unique",
    }),
});

export type EventTrackInput = z.infer<typeof eventTrackSchema>;
export type JudgingPhaseInput = z.infer<typeof judgingPhaseSchema>;
export type TransitionJudgingPhaseInput = z.infer<
  typeof transitionJudgingPhaseInputSchema
>;
export type DisqualifyProjectInput = z.infer<
  typeof disqualifyProjectInputSchema
>;
export type CreatePanelInput = z.input<typeof createPanelInputSchema>;
export type UpdatePanelInput = z.infer<typeof updatePanelInputSchema>;
export type CreateChallengeInput = z.infer<typeof createChallengeInputSchema>;
export type UpdateChallengeInput = z.infer<typeof updateChallengeInputSchema>;
export type DeleteChallengeInput = z.infer<typeof deleteChallengeInputSchema>;
export type JudgeInfoIdInput = z.infer<typeof judgeInfoIdInputSchema>;
export type RemoveProjectFromChallengeInput = z.infer<
  typeof removeProjectFromChallengeInputSchema
>;
export type SetJudgePresenceInput = z.infer<typeof setJudgePresenceInputSchema>;
export type SetupJudgeInfoInput = z.infer<typeof setupJudgeInfoInputSchema>;
export type SetProjectPriorityInput = z.infer<
  typeof setProjectPriorityInputSchema
>;
export type UpdateProjectLocationInput = z.infer<
  typeof updateProjectLocationInputSchema
>;
export type BatchProjectIdsInput = z.infer<typeof batchProjectIdsInputSchema>;
export type BatchDisqualifyProjectsInput = z.infer<
  typeof batchDisqualifyProjectsInputSchema
>;
export type BatchSetJudgePresenceInput = z.infer<
  typeof batchSetJudgePresenceInputSchema
>;
export type BatchSetupJudgeInfoInput = z.infer<
  typeof batchSetupJudgeInfoInputSchema
>;
export type UpdateJudgeAssignmentInput = z.infer<
  typeof updateJudgeAssignmentInputSchema
>;
export type StartRehearsalInput = z.infer<typeof startRehearsalInputSchema>;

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

export const finalsPanelIdInputSchema = z.object({
  panelId: z.string().min(1, "Panel ID is required"),
});

export const completeFinalsVisitInputSchema = z.object({
  panelId: z.string().min(1, "Panel ID is required"),
  projectId: z.string().min(1, "Project ID is required"),
  status: z.enum(["COMPLETED", "ABSENT"]),
});

export const toggleFinalsPanelReadyInputSchema = z.object({
  panelId: z.string().min(1, "Panel ID is required"),
  ready: z.boolean(),
});

export const submitFinalsWinnersInputSchema = z
  .object({
    panelId: z.string().min(1, "Panel ID is required"),
    track: eventTrackSchema.nullable().optional(),
    challengeId: z.string().min(1).nullable().optional(),
    projectIds: z
      .array(z.string().min(1))
      .min(1, "Select at least one winner")
      .max(3, "At most 3 placements can be submitted")
      .refine((ids) => new Set(ids).size === ids.length, {
        message: "Winner projects must be unique",
      }),
  })
  .refine((v) => Boolean(v.track) !== Boolean(v.challengeId), {
    message: "Specify either a track or a challenge for winner submission",
  });

export const setSponsorWinnerInputSchema = z.object({
  projectId: z.string().min(1, "Project ID is required"),
});

export const handleExpiredLockVisitInputSchema = z.object({
  projectId: z.string().min(1, "Project ID is required"),
  challengeRatings: z
    .record(z.string().min(1), challengeRubricSchema)
    .nullable()
    .optional(),
});

export type FinalsPanelIdInput = z.infer<typeof finalsPanelIdInputSchema>;
export type CompleteFinalsVisitInput = z.infer<
  typeof completeFinalsVisitInputSchema
>;
export type ToggleFinalsPanelReadyInput = z.infer<
  typeof toggleFinalsPanelReadyInputSchema
>;
export type SubmitFinalsWinnersInput = z.infer<
  typeof submitFinalsWinnersInputSchema
>;
export type SetSponsorWinnerInput = z.infer<typeof setSponsorWinnerInputSchema>;
export type HandleExpiredLockVisitInput = z.infer<
  typeof handleExpiredLockVisitInputSchema
>;
