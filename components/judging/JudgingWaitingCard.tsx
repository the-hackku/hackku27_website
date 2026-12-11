"use client";

import {
  AlertCircleIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
} from "lucide-react";
import { memo } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import type { JudgingProjectDTO } from "@/types/components/judging";

interface JudgingWaitingCardProps {
  isFirstProject: boolean;
  lastJudgedProject: JudgingProjectDTO | null;
  isSponsor: boolean;
  isPending: boolean;
  errorMessage: string | null;
  onRequestNext(): void;
}

function JudgingWaitingCardImpl({
  isFirstProject,
  lastJudgedProject,
  isSponsor,
  isPending,
  errorMessage,
  onRequestNext,
}: JudgingWaitingCardProps) {
  return (
    <Card className="w-full">
      <CardHeader>
        <CardTitle className="text-xl font-bold">
          {isFirstProject
            ? "Ready to Begin Judging"
            : "Ready for Your Next Table"}
        </CardTitle>
        <CardDescription>
          {isFirstProject
            ? "Only press Get First Project once organizers announce that judging has officially started."
            : isSponsor
              ? "Press Next Project to receive your next sponsor entrant."
              : "Press Next Project when you are ready to walk to your next assigned table."}
        </CardDescription>
      </CardHeader>

      <CardContent className="flex flex-col gap-4">
        {!isFirstProject && lastJudgedProject !== null ? (
          <Alert>
            <CheckCircle2Icon />
            <AlertTitle>Last Completed Project</AlertTitle>
            <AlertDescription>
              {lastJudgedProject.name}
              {lastJudgedProject.location
                ? ` · Table ${lastJudgedProject.location}`
                : ""}
            </AlertDescription>
          </Alert>
        ) : null}

        <Button
          type="button"
          size="lg"
          className="min-h-12 w-full"
          disabled={isPending}
          onClick={onRequestNext}>
          {isPending ? (
            <>
              <Spinner data-icon="inline-start" />
              Assigning Table...
            </>
          ) : (
            <>
              {isFirstProject ? "Get First Project" : "Next Project"}
              <ArrowRightIcon data-icon="inline-end" />
            </>
          )}
        </Button>

        {errorMessage !== null ? (
          <Alert variant="destructive">
            <AlertCircleIcon />
            <AlertTitle>Unable to Assign Project</AlertTitle>
            <AlertDescription>{errorMessage}</AlertDescription>
          </Alert>
        ) : null}
      </CardContent>
    </Card>
  );
}

export const JudgingWaitingCard = memo(JudgingWaitingCardImpl);
