"use client";

import { AlertCircleIcon, ArrowRightIcon } from "lucide-react";
import { FlagProjectDialog } from "@/components/judging/FlagProjectDialog";
import { PitchCountdownTimer } from "@/components/judging/PitchCountdownTimer";
import { ProjectSummaryCard } from "@/components/judging/ProjectSummaryCard";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { ProjectFlagType } from "@/db/schema";
import type { JudgingProjectDTO } from "@/types/components/judging";

interface SponsorVisitViewProps {
  currentProject: JudgingProjectDTO;
  suppressOvertimeVibrations?: boolean;
  isPending: boolean;
  isFlagging: boolean;
  errorMessage: string | null;
  onNextProject(): Promise<void>;
  onFlagProject(type: ProjectFlagType, reason: string): Promise<void>;
}

const SPONSOR_VISIT_ALERT = (
  <Alert>
    <AlertTitle>Sponsor Challenge Visit</AlertTitle>
    <AlertDescription>
      Record any sponsor scores in your team&apos;s own judging system. Tap{" "}
      <span className="font-semibold text-foreground">Next Project</span> when
      you are ready to release this table and move on.
    </AlertDescription>
  </Alert>
);

export function SponsorVisitView({
  currentProject,
  suppressOvertimeVibrations = false,
  isPending,
  isFlagging,
  errorMessage,
  onNextProject,
  onFlagProject,
}: SponsorVisitViewProps) {
  const isBusy = isPending || isFlagging;

  return (
    <div className="flex w-full flex-col gap-4">
      <ProjectSummaryCard variant="current" project={currentProject} />

      <PitchCountdownTimer
        key={currentProject.id}
        questionMode="GENERIC"
        suppressOvertimeVibrations={suppressOvertimeVibrations}
      />

      {SPONSOR_VISIT_ALERT}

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

        <FlagProjectDialog
          projectName={currentProject.name}
          location={currentProject.location}
          disabled={isPending}
          isPending={isFlagging}
          onConfirm={onFlagProject}
        />
      </div>
    </div>
  );
}
