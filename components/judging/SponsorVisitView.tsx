"use client";

import { AlertCircleIcon, ArrowRightIcon } from "lucide-react";
import { AbsentConfirmDialog } from "@/components/judging/AbsentConfirmDialog";
import { ProjectSummaryCard } from "@/components/judging/ProjectSummaryCard";
import type { JudgingProjectDTO } from "@/components/judging/types";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

interface SponsorVisitViewProps {
  currentProject: JudgingProjectDTO;
  isPending: boolean;
  isMarkingAbsent: boolean;
  errorMessage: string | null;
  onNextProject(): Promise<void>;
  onMarkAbsent(): Promise<void>;
}

export function SponsorVisitView({
  currentProject,
  isPending,
  isMarkingAbsent,
  errorMessage,
  onNextProject,
  onMarkAbsent,
}: SponsorVisitViewProps) {
  const isBusy = isPending || isMarkingAbsent;

  return (
    <div className="flex w-full flex-col gap-4">
      <ProjectSummaryCard variant="current" project={currentProject} />

      <Alert>
        <AlertTitle>Sponsor Challenge Visit</AlertTitle>
        <AlertDescription>
          Record any sponsor scores in your team&apos;s own judging system. Tap{" "}
          <span className="font-semibold text-foreground">Next Project</span>{" "}
          when you are ready to release this table and move on.
        </AlertDescription>
      </Alert>

      {errorMessage !== null ? (
        <Alert variant="destructive">
          <AlertCircleIcon />
          <AlertTitle>Action Failed</AlertTitle>
          <AlertDescription>{errorMessage}</AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-col gap-2">
        <Button
          type="button"
          size="lg"
          className="min-h-12 w-full"
          disabled={isBusy}
          onClick={onNextProject}>
          {isPending ? (
            <>
              <Spinner data-icon="inline-start" />
              Loading Next Project...
            </>
          ) : (
            <>
              Next Project
              <ArrowRightIcon data-icon="inline-end" />
            </>
          )}
        </Button>

        <AbsentConfirmDialog
          projectName={currentProject.name}
          location={currentProject.location}
          disabled={isPending}
          isPending={isMarkingAbsent}
          onConfirm={onMarkAbsent}
        />
      </div>
    </div>
  );
}
