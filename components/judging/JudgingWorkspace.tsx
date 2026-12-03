"use client";

import { CheckCircle2Icon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  completeSponsorVisit,
  judgeProject,
  markProjectAbsent,
  renewProjectLock,
} from "@/app/actions/judging/judge";
import { getNextProject } from "@/app/actions/judging/nextProject";
import { JudgingHeader } from "@/components/judging/JudgingHeader";
import { JudgingWaitingCard } from "@/components/judging/JudgingWaitingCard";
import { PodiumWorkspace } from "@/components/judging/PodiumWorkspace";
import { SponsorVisitView } from "@/components/judging/SponsorVisitView";
import { TrackEvaluationForm } from "@/components/judging/TrackEvaluationForm";
import {
  type HackathonChallengeDTO,
  type JudgeIdentityDTO,
  type JudgingProjectDTO,
  type JudgingWorkspaceMode,
  type PodiumProjectDTO,
  toJudgingProjectDTO,
} from "@/components/judging/types";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { JudgingPhase } from "@/db/schema";
import type {
  ChallengeRubricInput,
  TrackEvaluationFormValues,
} from "@/types/schemas/judging";

interface JudgingWorkspaceProps {
  judge: JudgeIdentityDTO;
  challenges: HackathonChallengeDTO[];
  initialPhase: JudgingPhase;
  initialCurrentProject: JudgingProjectDTO | null;
  initialPreviousProject: JudgingProjectDTO | null;
  initialCompletedCount: number;
  initialVisitedProjects: PodiumProjectDTO[];
  initialPodiumIds: string[];
}

const LOCK_RENEWAL_INTERVAL_MS = 4 * 60 * 1000;

export function JudgingWorkspace({
  judge,
  challenges,
  initialPhase,
  initialCurrentProject,
  initialPreviousProject,
  initialCompletedCount,
  initialVisitedProjects,
  initialPodiumIds,
}: JudgingWorkspaceProps) {
  const isSponsor = judge.track === null && judge.sponsorChallenge !== null;

  const [mode, setMode] = useState<JudgingWorkspaceMode>(() => {
    if (initialPhase === "PODIUM") {
      return isSponsor ? "SPONSOR_COMPLETE" : "PODIUM";
    }
    if (initialCurrentProject !== null) {
      return "ACTIVE_PROJECT";
    }
    return "WAITING";
  });

  const [currentProject, setCurrentProject] =
    useState<JudgingProjectDTO | null>(initialCurrentProject);
  const [previousProject, setPreviousProject] =
    useState<JudgingProjectDTO | null>(initialPreviousProject);
  const [completedCount, setCompletedCount] = useState(initialCompletedCount);
  const [hasStartedSession, setHasStartedSession] = useState(
    initialCompletedCount > 0 || initialCurrentProject !== null,
  );
  const [visitedProjects, setVisitedProjects] = useState<PodiumProjectDTO[]>(
    initialVisitedProjects,
  );
  const [needsPodiumLoad, setNeedsPodiumLoad] = useState(false);

  const [isRequestingNext, setIsRequestingNext] = useState(false);
  const [isSubmittingEval, setIsSubmittingEval] = useState(false);
  const [isMarkingAbsent, setIsMarkingAbsent] = useState(false);
  const [waitingError, setWaitingError] = useState<string | null>(null);
  const [activeError, setActiveError] = useState<string | null>(null);

  const challengeById = useMemo(() => {
    const map = new Map<string, HackathonChallengeDTO>();
    for (const challenge of challenges) {
      map.set(challenge.id, challenge);
    }
    return map;
  }, [challenges]);

  const participatingChallenges = useMemo(() => {
    if (!currentProject) {
      return [];
    }
    const list: HackathonChallengeDTO[] = [];
    for (const challengeId of currentProject.challengeIds) {
      const challenge = challengeById.get(challengeId);
      if (challenge) {
        list.push(challenge);
      }
    }
    return list;
  }, [currentProject, challengeById]);

  useEffect(() => {
    if (mode !== "ACTIVE_PROJECT" || currentProject === null) {
      return;
    }

    const activeProjectId = currentProject.id;
    const intervalId = window.setInterval(() => {
      renewProjectLock({ projectId: activeProjectId }).catch(() => {
        // Silent background lease renewal; submission still validates state.
      });
    }, LOCK_RENEWAL_INTERVAL_MS);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [mode, currentProject]);

  const handleRequestNextProject = async () => {
    setWaitingError(null);
    setActiveError(null);
    setIsRequestingNext(true);

    try {
      const result = await getNextProject();
      if (!result.success) {
        setWaitingError(result.error);
        return;
      }

      if (result.status === "PODIUM") {
        setCurrentProject(null);
        setNeedsPodiumLoad(true);
        setMode(isSponsor ? "SPONSOR_COMPLETE" : "PODIUM");
        return;
      }

      setCurrentProject(toJudgingProjectDTO(result.project));
      setHasStartedSession(true);
      setMode("ACTIVE_PROJECT");
    } catch (err) {
      setWaitingError(
        err instanceof Error
          ? err.message
          : "Unable to fetch next project right now.",
      );
    } finally {
      setIsRequestingNext(false);
    }
  };

  const handleTrackSubmit = async (values: TrackEvaluationFormValues) => {
    if (!currentProject) {
      return;
    }
    setActiveError(null);
    setIsSubmittingEval(true);

    try {
      const normalizedChallengeRatings: Record<string, ChallengeRubricInput> =
        {};
      for (const challenge of participatingChallenges) {
        const entry = values.challengeRatings[challenge.id];
        if (
          entry?.integration !== undefined &&
          entry?.execution !== undefined
        ) {
          normalizedChallengeRatings[challenge.id] = {
            integration: entry.integration,
            execution: entry.execution,
          };
        }
      }

      const trimmedComment = values.comment.trim();
      const result = await judgeProject({
        currentProjectId: currentProject.id,
        rating: previousProject !== null ? (values.rating ?? null) : null,
        comment: trimmedComment.length > 0 ? trimmedComment : null,
        challengeRatings:
          participatingChallenges.length > 0
            ? normalizedChallengeRatings
            : null,
      });

      if (!result.success) {
        setActiveError(result.error);
        toast.error(result.error);
        return;
      }

      toast.success(`Submitted evaluation for ${currentProject.name}`);
      const finishedProject = currentProject;
      setVisitedProjects((prev) => {
        if (prev.some((p) => p.id === finishedProject.id)) {
          return prev;
        }
        return [
          ...prev,
          {
            id: finishedProject.id,
            name: finishedProject.name,
            location: finishedProject.location,
            description: finishedProject.description,
          },
        ];
      });
      setPreviousProject(finishedProject);
      setCompletedCount((prev) => prev + 1);
      setCurrentProject(null);
      setHasStartedSession(true);
      setWaitingError(null);
      setMode("WAITING");
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to submit evaluation.";
      setActiveError(message);
      toast.error(message);
    } finally {
      setIsSubmittingEval(false);
    }
  };

  const handleMarkAbsent = async () => {
    if (!currentProject) {
      return;
    }
    setActiveError(null);
    setIsMarkingAbsent(true);

    try {
      const result = await markProjectAbsent({ projectId: currentProject.id });
      if (!result.success) {
        setActiveError(result.error);
        toast.error(result.error);
        return;
      }

      toast.message(
        result.isAbsent
          ? `${currentProject.name} marked absent (table paused)`
          : `${currentProject.name} reported absent`,
      );
      setCurrentProject(null);
      setHasStartedSession(true);
      setWaitingError(null);
      setMode("WAITING");
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to mark table absent.";
      setActiveError(message);
      toast.error(message);
    } finally {
      setIsMarkingAbsent(false);
    }
  };

  const handleSponsorNextProject = async () => {
    if (!currentProject) {
      return;
    }
    setActiveError(null);
    setIsRequestingNext(true);

    try {
      const completeResult = await completeSponsorVisit({
        projectId: currentProject.id,
      });
      if (!completeResult.success) {
        setActiveError(completeResult.error);
        toast.error(completeResult.error);
        return;
      }

      setCompletedCount((prev) => prev + 1);
      setHasStartedSession(true);

      const nextResult = await getNextProject();
      if (!nextResult.success) {
        setCurrentProject(null);
        setWaitingError(nextResult.error);
        setMode("WAITING");
        return;
      }

      if (nextResult.status === "PODIUM") {
        setCurrentProject(null);
        setMode("SPONSOR_COMPLETE");
        return;
      }

      setCurrentProject(toJudgingProjectDTO(nextResult.project));
      setMode("ACTIVE_PROJECT");
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Unable to load next project.";
      setActiveError(message);
      toast.error(message);
    } finally {
      setIsRequestingNext(false);
    }
  };

  return (
    <div className="flex w-full flex-col gap-4">
      <JudgingHeader
        judge={judge}
        mode={mode}
        completedCount={completedCount}
      />

      {mode === "WAITING" ? (
        <JudgingWaitingCard
          isFirstProject={!hasStartedSession}
          lastJudgedProject={previousProject}
          isSponsor={isSponsor}
          isPending={isRequestingNext}
          errorMessage={waitingError}
          onRequestNext={handleRequestNextProject}
        />
      ) : null}

      {mode === "ACTIVE_PROJECT" && currentProject !== null ? (
        isSponsor ? (
          <SponsorVisitView
            currentProject={currentProject}
            isPending={isRequestingNext}
            isMarkingAbsent={isMarkingAbsent}
            errorMessage={activeError}
            onNextProject={handleSponsorNextProject}
            onMarkAbsent={handleMarkAbsent}
          />
        ) : (
          <TrackEvaluationForm
            key={currentProject.id}
            currentProject={currentProject}
            previousProject={previousProject}
            participatingChallenges={participatingChallenges}
            isSubmitting={isSubmittingEval}
            isMarkingAbsent={isMarkingAbsent}
            errorMessage={activeError}
            onSubmitEvaluation={handleTrackSubmit}
            onMarkAbsent={handleMarkAbsent}
          />
        )
      ) : null}

      {mode === "PODIUM" ? (
        <PodiumWorkspace
          initialPodiumIds={initialPodiumIds}
          initialVisitedProjects={visitedProjects}
          initialIsLocked={judge.isPodiumLocked}
          needsInitialLoad={needsPodiumLoad}
        />
      ) : null}

      {mode === "SPONSOR_COMPLETE" ? (
        <Card className="w-full">
          <CardHeader>
            <CardTitle className="text-xl font-bold">
              Main Expo Judging Complete
            </CardTitle>
          </CardHeader>
          <CardContent>
            <Alert>
              <CheckCircle2Icon />
              <AlertTitle>Thank You for Judging</AlertTitle>
              <AlertDescription>
                Main expo judging has transitioned to Phase 2 (Track Judge
                Podium). Sponsor visits are complete—please finalize your
                sponsor challenge winner with your team.
              </AlertDescription>
            </Alert>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
