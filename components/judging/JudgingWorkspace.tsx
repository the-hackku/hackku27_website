"use client";

import {
  CheckCircle2Icon,
  FlaskConicalIcon,
  MapPinIcon,
  TrophyIcon,
} from "lucide-react";
import dynamic from "next/dynamic";
import { useCallback, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  completeSponsorVisit,
  flagProject,
  handleExpiredLockVisit,
  judgeProject,
  renewProjectLock,
} from "@/app/actions/judging/judge";
import { getNextProject } from "@/app/actions/judging/nextProject";
import { JudgingHeader } from "@/components/judging/JudgingHeader";
import { JudgingWaitingCard } from "@/components/judging/JudgingWaitingCard";
import { TableLockGuard } from "@/components/judging/TableLockGuard";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { JudgingPhase, ProjectFlagType } from "@/db/schema";
import {
  type FinalsPanelStateDTO,
  type HackathonChallengeDTO,
  type JudgeFinalsPanelDTO,
  type JudgeIdentityDTO,
  type JudgingProjectDTO,
  type JudgingWorkspaceMode,
  type PodiumProjectDTO,
  type SponsorCandidateProjectDTO,
  toJudgingProjectDTO,
} from "@/types/components/judging";
import type {
  ChallengeRubricInput,
  TrackEvaluationFormValues,
} from "@/types/schemas/judging";

const WORKSPACE_LOADING_FALLBACK = (
  <Card className="w-full">
    <CardHeader className="gap-2">
      <Skeleton className="h-5 w-32" />
      <Skeleton className="h-6 w-2/3" />
    </CardHeader>
    <CardContent className="flex flex-col gap-3">
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-12 w-full" />
    </CardContent>
  </Card>
);

const WorkspaceLoadingFallback = () => WORKSPACE_LOADING_FALLBACK;

const FinalsPanelWorkspace = dynamic(
  () =>
    import("@/components/judging/FinalsPanelWorkspace").then(
      (mod) => mod.FinalsPanelWorkspace,
    ),
  { loading: WorkspaceLoadingFallback },
);

const PodiumWorkspace = dynamic(
  () =>
    import("@/components/judging/PodiumWorkspace").then(
      (mod) => mod.PodiumWorkspace,
    ),
  { loading: WorkspaceLoadingFallback },
);

const SponsorVisitView = dynamic(
  () =>
    import("@/components/judging/SponsorVisitView").then(
      (mod) => mod.SponsorVisitView,
    ),
  { loading: WorkspaceLoadingFallback },
);

const SponsorWinnerWorkspace = dynamic(
  () =>
    import("@/components/judging/SponsorWinnerWorkspace").then(
      (mod) => mod.SponsorWinnerWorkspace,
    ),
  { loading: WorkspaceLoadingFallback },
);

const TrackEvaluationForm = dynamic(
  () =>
    import("@/components/judging/TrackEvaluationForm").then(
      (mod) => mod.TrackEvaluationForm,
    ),
  { loading: WorkspaceLoadingFallback },
);

const REHEARSAL_ALERT = (
  <Alert className="border-amber-500/60 bg-amber-500/10 text-amber-950 dark:text-amber-100">
    <FlaskConicalIcon className="text-amber-600 dark:text-amber-400" />
    <AlertTitle className="font-semibold">Rehearsal Mode</AlertTitle>
    <AlertDescription>
      You are judging synthetic demo projects for rehearsal. All ratings and
      podiums will be reset before real judging begins.
    </AlertDescription>
  </Alert>
);

interface JudgingWorkspaceProps {
  judge: JudgeIdentityDTO;
  challenges: HackathonChallengeDTO[];
  initialPhase: JudgingPhase;
  isPaused: boolean;
  initialCurrentProject: JudgingProjectDTO | null;
  initialPreviousProject: JudgingProjectDTO | null;
  initialCompletedCount: number;
  initialVisitedProjects: PodiumProjectDTO[];
  initialPodiumIds: string[];
  finalsPanels: JudgeFinalsPanelDTO[];
  initialFinalsPanelStates: FinalsPanelStateDTO[];
  sponsorCandidates: SponsorCandidateProjectDTO[];
  initialSponsorWinnerId: string | null;
  isRehearsal: boolean;
}

export function JudgingWorkspace({
  judge,
  challenges,
  initialPhase,
  isPaused,
  initialCurrentProject,
  initialPreviousProject,
  initialCompletedCount,
  initialVisitedProjects,
  initialPodiumIds,
  finalsPanels,
  initialFinalsPanelStates,
  sponsorCandidates,
  initialSponsorWinnerId,
  isRehearsal,
}: JudgingWorkspaceProps) {
  const isSponsor = judge.track === null && judge.sponsorChallenge !== null;
  const isOnFinalsPanel = finalsPanels.length > 0;

  const [mode, setMode] = useState<JudgingWorkspaceMode>(() => {
    if (initialPhase === "FINALS") {
      if (isOnFinalsPanel) {
        return "FINALS_PANEL";
      }
      if (isSponsor) {
        return "SPONSOR_COMPLETE";
      }
      return "THANK_YOU";
    }
    if (initialPhase === "ENDED") {
      return isSponsor ? "SPONSOR_COMPLETE" : "THANK_YOU";
    }
    if (initialPhase === "PODIUM") {
      if (isSponsor) {
        return "SPONSOR_COMPLETE";
      }
      if (judge.isPodiumLocked && !isOnFinalsPanel) {
        return "THANK_YOU";
      }
      return "PODIUM";
    }
    if (initialCurrentProject !== null) {
      return "ACTIVE_PROJECT";
    }
    return "WAITING";
  });

  const [submittedPodiumIds, setSubmittedPodiumIds] =
    useState<string[]>(initialPodiumIds);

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
  const [isFlaggingProject, setIsFlaggingProject] = useState(false);
  const [waitingError, setWaitingError] = useState<string | null>(null);
  const [activeError, setActiveError] = useState<string | null>(null);
  const [suppressOvertimeVibrations, setSuppressOvertimeVibrations] =
    useState(false);
  const draftChallengeRatingsRef = useRef<
    TrackEvaluationFormValues["challengeRatings"]
  >({});

  const handleDraftChallengeRatingsChange = useCallback(
    (ratings: TrackEvaluationFormValues["challengeRatings"]) => {
      draftChallengeRatingsRef.current = ratings;
    },
    [],
  );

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

  const visitedProjectById = useMemo(
    () => new Map(visitedProjects.map((p) => [p.id, p])),
    [visitedProjects],
  );

  const currentProjectId = currentProject?.id ?? null;

  const handleExtendActiveLock = useCallback(async () => {
    if (!currentProjectId) {
      return { success: false as const, error: "No active project" };
    }
    const res = await renewProjectLock({ projectId: currentProjectId });
    if (!(res.success && res.judgeLockExpiresAt)) {
      return {
        success: false as const,
        error: res.success ? "Failed to extend lock" : res.error,
      };
    }
    const iso = new Date(res.judgeLockExpiresAt).toISOString();
    setCurrentProject((prev) =>
      prev && prev.id === currentProjectId
        ? { ...prev, judgeLockExpiresAt: iso }
        : prev,
    );
    return { success: true as const, judgeLockExpiresAt: iso };
  }, [currentProjectId]);

  const handleExpiredLockFailure = useCallback(async () => {
    if (!currentProjectId) {
      setMode("WAITING");
      return;
    }
    const validRubrics: Record<string, ChallengeRubricInput> = {};
    let hasRubrics = false;
    if (!isSponsor) {
      for (const [cid, val] of Object.entries(
        draftChallengeRatingsRef.current ?? {},
      )) {
        if (
          typeof val?.integration === "number" &&
          typeof val?.execution === "number"
        ) {
          validRubrics[cid] = {
            integration: val.integration,
            execution: val.execution,
          };
          hasRubrics = true;
        }
      }
    }

    await handleExpiredLockVisit({
      projectId: currentProjectId,
      challengeRatings: hasRubrics ? validRubrics : null,
    });

    draftChallengeRatingsRef.current = {};
    setCurrentProject(null);
    setSuppressOvertimeVibrations(false);
    setMode("WAITING");
  }, [currentProjectId, isSponsor]);

  const handlePodiumSubmitted = useCallback(
    (nextPodiumIds: string[], nextVisitedProjects: PodiumProjectDTO[]) => {
      setSubmittedPodiumIds(nextPodiumIds);
      setVisitedProjects(nextVisitedProjects);
      if (!isOnFinalsPanel) {
        setMode("THANK_YOU");
      }
    },
    [isOnFinalsPanel],
  );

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
            comment: trimmedComment.length > 0 ? trimmedComment : null,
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

  const handleFlagProject = async (type: ProjectFlagType, reason: string) => {
    if (!currentProject) {
      return;
    }
    setActiveError(null);
    setIsFlaggingProject(true);

    try {
      const result = await flagProject({
        projectId: currentProject.id,
        type,
        reason: reason.trim().length > 0 ? reason.trim() : null,
      });
      if (!result.success) {
        setActiveError(result.error);
        toast.error(result.error);
        return;
      }

      if (result.skipped) {
        toast.message(
          `Reported ${currentProject.name} and skipped to next table`,
        );
        setCurrentProject(null);
        setHasStartedSession(true);
        setWaitingError(null);
        setMode("WAITING");
      } else {
        toast.success(
          `Reported ${currentProject.name} to organizers for review. You may continue evaluating this project.`,
        );
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to report project.";
      setActiveError(message);
      toast.error(message);
    } finally {
      setIsFlaggingProject(false);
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
      {isRehearsal ? REHEARSAL_ALERT : null}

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
        <>
          <TableLockGuard
            lockExpiresAt={currentProject.judgeLockExpiresAt}
            isTrackJudge={!isSponsor}
            onExtendLock={handleExtendActiveLock}
            onLockExtensionFailed={handleExpiredLockFailure}
            onLockWarningChange={setSuppressOvertimeVibrations}
          />
          {isSponsor ? (
            <SponsorVisitView
              currentProject={currentProject}
              suppressOvertimeVibrations={suppressOvertimeVibrations}
              isPending={isRequestingNext}
              isFlagging={isFlaggingProject}
              errorMessage={activeError}
              onNextProject={handleSponsorNextProject}
              onFlagProject={handleFlagProject}
            />
          ) : (
            <TrackEvaluationForm
              key={currentProject.id}
              currentProject={currentProject}
              previousProject={previousProject}
              participatingChallenges={participatingChallenges}
              questionMode={judge.track === "THEME" ? "THEME" : "GENERAL"}
              suppressOvertimeVibrations={suppressOvertimeVibrations}
              isSubmitting={isSubmittingEval}
              isFlagging={isFlaggingProject}
              errorMessage={activeError}
              onChallengeRatingsChange={handleDraftChallengeRatingsChange}
              onSubmitEvaluation={handleTrackSubmit}
              onFlagProject={handleFlagProject}
            />
          )}
        </>
      ) : null}

      {mode === "PODIUM" ? (
        <PodiumWorkspace
          initialPodiumIds={submittedPodiumIds}
          initialVisitedProjects={visitedProjects}
          initialIsLocked={judge.isPodiumLocked}
          needsInitialLoad={needsPodiumLoad}
          onSubmitted={handlePodiumSubmitted}
        />
      ) : null}

      {mode === "FINALS_PANEL" ? (
        <div className="flex flex-col gap-6">
          <FinalsPanelWorkspace
            initialPanels={initialFinalsPanelStates}
            isPaused={isPaused}
          />
          {isSponsor && judge.sponsorChallenge ? (
            <SponsorWinnerWorkspace
              challengeName={judge.sponsorChallenge.name}
              candidates={sponsorCandidates}
              initialWinnerProjectId={initialSponsorWinnerId}
              canEdit={initialPhase === "FINALS" && !isPaused}
            />
          ) : null}
        </div>
      ) : null}

      {mode === "THANK_YOU" ? (
        <Card className="w-full">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-xl font-bold">
              <CheckCircle2Icon className="size-5 text-primary" />
              Thank You for Judging!
            </CardTitle>
            <CardDescription>
              Thanks for judging at HackKU! Please find an organizer for any
              next steps.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {submittedPodiumIds.length > 0 ? (
              <div className="flex flex-col gap-2">
                <h2 className="flex items-center gap-1.5 text-sm font-semibold">
                  <TrophyIcon className="size-4 text-muted-foreground" />
                  Your Top {submittedPodiumIds.length} Rankings
                </h2>
                <ol className="flex flex-col gap-2">
                  {submittedPodiumIds.map((projectId, index) => {
                    const project = visitedProjectById.get(projectId);
                    if (!project) {
                      return null;
                    }
                    return (
                      <li
                        key={project.id}
                        className="flex items-center justify-between gap-3 rounded-lg border bg-muted/30 p-3">
                        <div className="flex min-w-0 items-center gap-3">
                          <Badge variant="default" className="font-mono">
                            #{index + 1}
                          </Badge>
                          <div className="flex min-w-0 flex-col">
                            <span className="truncate text-sm font-medium">
                              {project.name}
                            </span>
                            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                              <MapPinIcon className="size-3 shrink-0" />
                              {project.location
                                ? `Table ${project.location}`
                                : "Table Unassigned"}
                            </span>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {mode === "SPONSOR_COMPLETE" && judge.sponsorChallenge ? (
        <SponsorWinnerWorkspace
          challengeName={judge.sponsorChallenge.name}
          candidates={sponsorCandidates}
          initialWinnerProjectId={initialSponsorWinnerId}
          canEdit={
            (initialPhase === "PODIUM" || initialPhase === "FINALS") &&
            !isPaused
          }
        />
      ) : null}
    </div>
  );
}
