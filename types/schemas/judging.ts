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
