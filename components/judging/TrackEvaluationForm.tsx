"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { AlertCircleIcon, SendIcon } from "lucide-react";
import { useEffect, useId, useMemo } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { FlagProjectDialog } from "@/components/judging/FlagProjectDialog";
import {
  PitchCountdownTimer,
  type QuestionBankMode,
} from "@/components/judging/PitchCountdownTimer";
import { ProjectSummaryCard } from "@/components/judging/ProjectSummaryCard";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle,
} from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { ProjectFlagType } from "@/db/schema";
import {
  EXECUTION_RUBRIC_OPTIONS,
  type HackathonChallengeDTO,
  INTEGRATION_RUBRIC_OPTIONS,
  type JudgingProjectDTO,
  PAIRWISE_OPTIONS,
} from "@/types/components/judging";
import {
  createTrackEvaluationFormSchema,
  type TrackEvaluationFormValues,
} from "@/types/schemas/judging";

interface TrackEvaluationFormProps {
  currentProject: JudgingProjectDTO;
  previousProject: JudgingProjectDTO | null;
  participatingChallenges: HackathonChallengeDTO[];
  questionMode: QuestionBankMode;
  suppressOvertimeVibrations?: boolean;
  isSubmitting: boolean;
  isFlagging: boolean;
  errorMessage: string | null;
  onChallengeRatingsChange?(
    ratings: TrackEvaluationFormValues["challengeRatings"],
  ): void;
  onSubmitEvaluation(values: TrackEvaluationFormValues): Promise<void>;
  onFlagProject(type: ProjectFlagType, reason: string): Promise<void>;
}

const ACTIVE_TOGGLE_ITEM_CLASSES =
  "min-h-12 h-auto w-full flex-col gap-0.5 px-2.5 py-2 text-center whitespace-normal aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground hover:aria-pressed:bg-primary/90 hover:aria-pressed:text-primary-foreground";

const HACKATHON_CHALLENGE_BADGE = (
  <Badge variant="secondary">Hackathon Challenge</Badge>
);
const INTEGRATION_TITLE = <FieldTitle>Integration (0–3)</FieldTitle>;
const EXECUTION_TITLE = <FieldTitle>Execution (0–3)</FieldTitle>;

export function TrackEvaluationForm({
  currentProject,
  previousProject,
  participatingChallenges,
  questionMode,
  suppressOvertimeVibrations = false,
  isSubmitting,
  isFlagging,
  errorMessage,
  onChallengeRatingsChange,
  onSubmitEvaluation,
  onFlagProject,
}: TrackEvaluationFormProps) {
  const noteFieldId = useId();
  const pairwiseLabelId = useId();
  const hasPrevious = previousProject !== null;

  const requiredChallengeIds = useMemo(
    () => participatingChallenges.map((challenge) => challenge.id),
    [participatingChallenges],
  );

  const formSchema = useMemo(
    () => createTrackEvaluationFormSchema(hasPrevious, requiredChallengeIds),
    [hasPrevious, requiredChallengeIds],
  );

  const defaultChallengeRatings = useMemo(
    () => Object.fromEntries(requiredChallengeIds.map((id) => [id, {}])),
    [requiredChallengeIds],
  );

  const form = useForm<TrackEvaluationFormValues>({
    resolver: zodResolver(formSchema),
    mode: "onChange",
    defaultValues: {
      rating: null,
      challengeRatings: defaultChallengeRatings,
      comment: "",
    },
  });

  const [watchedRating, watchedChallengeRatings] = useWatch({
    control: form.control,
    name: ["rating", "challengeRatings"],
  });
  const isComplete = useMemo(
    () =>
      formSchema.safeParse({
        rating: watchedRating,
        challengeRatings: watchedChallengeRatings,
        comment: "",
      }).success,
    [formSchema, watchedRating, watchedChallengeRatings],
  );
  const isBusy = isSubmitting || isFlagging;

  useEffect(() => {
    if (onChallengeRatingsChange && watchedChallengeRatings) {
      onChallengeRatingsChange(
        watchedChallengeRatings as TrackEvaluationFormValues["challengeRatings"],
      );
    }
  }, [watchedChallengeRatings, onChallengeRatingsChange]);

  return (
    <form
      onSubmit={form.handleSubmit(onSubmitEvaluation)}
      className="flex w-full flex-col gap-4">
      {previousProject !== null ? (
        <ProjectSummaryCard variant="previous" project={previousProject} />
      ) : null}

      <ProjectSummaryCard variant="current" project={currentProject} />

      <PitchCountdownTimer
        key={currentProject.id}
        questionMode={questionMode}
        suppressOvertimeVibrations={suppressOvertimeVibrations}
      />

      <FieldGroup className="gap-4">
        {previousProject !== null ? (
          <Card className="w-full">
            <CardContent>
              <Controller
                control={form.control}
                name="rating"
                render={({ field, fieldState }) => (
                  <FieldSet
                    aria-labelledby={pairwiseLabelId}
                    data-invalid={fieldState.invalid ? "true" : undefined}>
                    <FieldLegend id={pairwiseLabelId}>
                      Compare to Previous Project
                    </FieldLegend>
                    <FieldDescription>
                      How does{" "}
                      <span className="font-medium text-foreground">
                        {currentProject.name}
                      </span>{" "}
                      compare overall to{" "}
                      <span className="font-medium text-foreground">
                        {previousProject.name}
                      </span>
                      ?
                    </FieldDescription>
                    <ToggleGroup
                      variant="outline"
                      spacing={2}
                      className="grid w-full grid-cols-2 gap-2 sm:grid-cols-4"
                      value={
                        field.value !== null && field.value !== undefined
                          ? [String(field.value)]
                          : []
                      }
                      onValueChange={(values) => {
                        if (values.length > 0) {
                          field.onChange(Number(values[0]));
                        }
                      }}>
                      {PAIRWISE_OPTIONS.map((option) => (
                        <ToggleGroupItem
                          key={option.value}
                          value={String(option.value)}
                          disabled={isBusy}
                          className={ACTIVE_TOGGLE_ITEM_CLASSES}>
                          <span className="text-xs font-semibold sm:text-sm">
                            {option.label}
                          </span>
                          <span className="text-[11px] opacity-80">
                            {option.shortHint}
                          </span>
                        </ToggleGroupItem>
                      ))}
                    </ToggleGroup>
                    {fieldState.error ? (
                      <FieldError errors={[fieldState.error]} />
                    ) : null}
                  </FieldSet>
                )}
              />
            </CardContent>
          </Card>
        ) : null}

        {participatingChallenges.length > 0 ? (
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2 px-1">
              <h2 className="text-sm font-semibold tracking-tight">
                Hackathon Challenge Rubrics
              </h2>
              <Badge variant="outline">
                {participatingChallenges.length}{" "}
                {participatingChallenges.length === 1
                  ? "challenge"
                  : "challenges"}
              </Badge>
            </div>

            {participatingChallenges.map((challenge) => (
              <Card key={challenge.id} className="w-full">
                <CardHeader>
                  {HACKATHON_CHALLENGE_BADGE}
                  <CardTitle className="text-base font-bold">
                    {challenge.name}
                  </CardTitle>
                  {challenge.description ? (
                    <CardDescription>{challenge.description}</CardDescription>
                  ) : null}
                </CardHeader>

                <CardContent>
                  <FieldGroup className="gap-5">
                    <Controller
                      control={form.control}
                      name={`challengeRatings.${challenge.id}.integration`}
                      render={({ field, fieldState }) => (
                        <Field
                          data-invalid={
                            fieldState.invalid ? "true" : undefined
                          }>
                          {INTEGRATION_TITLE}
                          <ToggleGroup
                            variant="outline"
                            spacing={2}
                            aria-label={`${challenge.name} Integration`}
                            className="grid w-full grid-cols-2 gap-2 sm:grid-cols-4"
                            value={
                              field.value !== undefined
                                ? [String(field.value)]
                                : []
                            }
                            onValueChange={(values) => {
                              if (values.length > 0) {
                                field.onChange(Number(values[0]));
                              }
                            }}>
                            {INTEGRATION_RUBRIC_OPTIONS.map((option) => (
                              <ToggleGroupItem
                                key={option.value}
                                value={String(option.value)}
                                disabled={isBusy}
                                className={ACTIVE_TOGGLE_ITEM_CLASSES}>
                                <span className="text-xs font-bold tabular-nums">
                                  {option.value}
                                </span>
                                <span className="text-xs">{option.label}</span>
                              </ToggleGroupItem>
                            ))}
                          </ToggleGroup>
                          {fieldState.error ? (
                            <FieldError errors={[fieldState.error]} />
                          ) : null}
                        </Field>
                      )}
                    />

                    <Controller
                      control={form.control}
                      name={`challengeRatings.${challenge.id}.execution`}
                      render={({ field, fieldState }) => (
                        <Field
                          data-invalid={
                            fieldState.invalid ? "true" : undefined
                          }>
                          {EXECUTION_TITLE}
                          <ToggleGroup
                            variant="outline"
                            spacing={2}
                            aria-label={`${challenge.name} Execution`}
                            className="grid w-full grid-cols-2 gap-2 sm:grid-cols-4"
                            value={
                              field.value !== undefined
                                ? [String(field.value)]
                                : []
                            }
                            onValueChange={(values) => {
                              if (values.length > 0) {
                                field.onChange(Number(values[0]));
                              }
                            }}>
                            {EXECUTION_RUBRIC_OPTIONS.map((option) => (
                              <ToggleGroupItem
                                key={option.value}
                                value={String(option.value)}
                                disabled={isBusy}
                                className={ACTIVE_TOGGLE_ITEM_CLASSES}>
                                <span className="text-xs font-bold tabular-nums">
                                  {option.value}
                                </span>
                                <span className="text-xs">{option.label}</span>
                              </ToggleGroupItem>
                            ))}
                          </ToggleGroup>
                          {fieldState.error ? (
                            <FieldError errors={[fieldState.error]} />
                          ) : null}
                        </Field>
                      )}
                    />
                  </FieldGroup>
                </CardContent>
              </Card>
            ))}
          </div>
        ) : null}

        <Card size="sm" className="w-full">
          <CardContent>
            <Field
              data-invalid={form.formState.errors.comment ? "true" : undefined}>
              <FieldLabel htmlFor={noteFieldId}>
                Private Note (Optional)
              </FieldLabel>
              <Textarea
                id={noteFieldId}
                placeholder="Optional reminder for your Top-4 podium later..."
                maxLength={2000}
                disabled={isBusy}
                aria-invalid={
                  form.formState.errors.comment ? "true" : undefined
                }
                {...form.register("comment")}
              />
              <FieldDescription>
                Only visible to you and organizers; never shared with teams.
              </FieldDescription>
              {form.formState.errors.comment ? (
                <FieldError errors={[form.formState.errors.comment]} />
              ) : null}
            </Field>
          </CardContent>
        </Card>
      </FieldGroup>

      {errorMessage !== null ? (
        <Alert variant="destructive">
          <AlertCircleIcon />
          <AlertTitle>Submission Failed</AlertTitle>
          <AlertDescription>{errorMessage}</AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-col gap-2">
        <Button
          type="submit"
          size="lg"
          className="min-h-12 w-full"
          disabled={!isComplete || isBusy}>
          {isSubmitting ? (
            <>
              <Spinner data-icon="inline-start" />
              Submitting Evaluation...
            </>
          ) : (
            <>
              <SendIcon data-icon="inline-start" />
              Submit Evaluation
            </>
          )}
        </Button>

        <FlagProjectDialog
          projectName={currentProject.name}
          location={currentProject.location}
          disabled={isSubmitting}
          isPending={isFlagging}
          onConfirm={onFlagProject}
        />
      </div>
    </form>
  );
}
