"use client";

import {
  AlertCircleIcon,
  CheckCircle2Icon,
  CircleIcon,
  LockIcon,
  MapPinIcon,
  RefreshCwIcon,
  ShuffleIcon,
  TrophyIcon,
  UsersIcon,
  UserXIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  abandonExpiredFinalsVisit,
  completeFinalsVisit,
  getJudgeFinalsState,
  renewFinalsProjectLock,
  submitFinalsWinners,
  toggleFinalsPanelReady,
} from "@/app/actions/judging/finals";
import { PitchCountdownTimer } from "@/components/judging/PitchCountdownTimer";
import { ProjectSummaryCard } from "@/components/judging/ProjectSummaryCard";
import { TableLockGuard } from "@/components/judging/TableLockGuard";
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
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import type {
  FinalsPanelAssignmentDTO,
  FinalsPanelStateDTO,
} from "@/types/components/judging";

interface FinalsPanelWorkspaceProps {
  initialPanels: FinalsPanelStateDTO[];
  isPaused?: boolean;
}

const SYNC_INTERVAL_MS = 10 * 1000;
const PLACEMENT_LABELS = ["1st Place", "2nd Place", "3rd Place"] as const;

const PAUSED_ALERT = (
  <Alert variant="destructive">
    <AlertCircleIcon className="size-4" />
    <AlertTitle>Judging is Paused</AlertTitle>
    <AlertDescription>
      Finals table routing and winner submission are temporarily paused by
      organizers.
    </AlertDescription>
  </Alert>
);

const NO_PANELS_CARD = (
  <Card>
    <CardContent className="py-8 text-center text-sm text-muted-foreground">
      You are not currently assigned to any Finals panels.
    </CardContent>
  </Card>
);

const FINALIST_STATUS_BADGES = {
  COMPLETED: (
    <Badge variant="secondary">
      <CheckCircle2Icon data-icon="inline-start" />
      Visited
    </Badge>
  ),
  BUSY: <Badge variant="default">At Table</Badge>,
  ABSENT: <Badge variant="outline">Absent</Badge>,
  UNVISITED: <Badge variant="outline">Remaining</Badge>,
};

function getDefaultPanelId(panels: FinalsPanelStateDTO[]): string {
  const active = panels.find((p) => p.currentProject !== null);
  return active?.id ?? panels[0]?.id ?? "";
}

function getPanelStatusLabel(panel: FinalsPanelStateDTO): string {
  if (panel.currentProject) {
    return `At Table ${panel.currentProject.location ?? "TBD"}`;
  }
  const allSubmitted =
    panel.assignments.length > 0 &&
    panel.assignments.every((a) => a.submittedWinners.length > 0);
  if (allSubmitted) {
    return "Winners Submitted";
  }
  if (panel.allVisited) {
    return "Ready to Pick Winners";
  }
  return `${panel.visitedCount}/${panel.totalFinalists} Visited`;
}

function getDraftKey(panelId: string, assignmentKey: string): string {
  return `${panelId}::${assignmentKey}`;
}

export function FinalsPanelWorkspace({
  initialPanels,
  isPaused: initialIsPaused = false,
}: FinalsPanelWorkspaceProps) {
  const [panels, setPanels] = useState<FinalsPanelStateDTO[]>(initialPanels);
  const [isPaused, setIsPaused] = useState(initialIsPaused);
  const [selectedPanelId, setSelectedPanelId] = useState<string>(() =>
    getDefaultPanelId(initialPanels),
  );
  const [draftWinnersByKey, setDraftWinnersByKey] = useState<
    Record<string, string[]>
  >(() => {
    const map: Record<string, string[]> = {};
    for (const panel of initialPanels) {
      for (const assignment of panel.assignments) {
        map[getDraftKey(panel.id, assignment.key)] =
          assignment.submittedWinners.map((w) => w.projectId);
      }
    }
    return map;
  });

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isTogglingReady, setIsTogglingReady] = useState(false);
  const [isCompletingVisit, setIsCompletingVisit] = useState(false);
  const [submittingAssignmentKey, setSubmittingAssignmentKey] = useState<
    string | null
  >(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [suppressOvertimeVibrations, setSuppressOvertimeVibrations] =
    useState(false);
  const isRefreshingRef = useRef<boolean>(false);

  const panelById = useMemo(
    () => new Map(panels.map((p) => [p.id, p])),
    [panels],
  );

  const selectedPanel = panelById.get(selectedPanelId) ?? panels[0] ?? null;

  const refreshState = useCallback(async (silent = false) => {
    if (isRefreshingRef.current) {
      return;
    }
    isRefreshingRef.current = true;
    if (!silent) {
      setIsRefreshing(true);
    }
    try {
      const result = await getJudgeFinalsState();
      if (result.success) {
        setPanels(result.panels);
        setIsPaused(result.isPaused);
        setDraftWinnersByKey((prev) => {
          const next = { ...prev };
          for (const panel of result.panels) {
            for (const assignment of panel.assignments) {
              const key = getDraftKey(panel.id, assignment.key);
              if (!next[key] || next[key].length === 0) {
                next[key] = assignment.submittedWinners.map((w) => w.projectId);
              }
            }
          }
          return next;
        });
      }
    } finally {
      isRefreshingRef.current = false;
      if (!silent) {
        setIsRefreshing(false);
      }
    }
  }, []);

  // Periodic sync so all panel members see ready check-offs and table transitions live.
  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.hidden) {
        return;
      }
      refreshState(true).catch(() => {});
    }, SYNC_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [refreshState]);

  const activeSelectedPanelId = selectedPanel?.id ?? null;
  const activeProjectId = selectedPanel?.currentProject?.id ?? null;

  const handleExtendFinalsLock = useCallback(async () => {
    if (!(activeSelectedPanelId && activeProjectId)) {
      return {
        success: false as const,
        error: "No active project",
      };
    }
    const res = await renewFinalsProjectLock({
      panelId: activeSelectedPanelId,
      projectId: activeProjectId,
    });
    if (res.success) {
      setPanels((prev) =>
        prev.map((panel) =>
          panel.id === activeSelectedPanelId && panel.currentProject
            ? {
                ...panel,
                currentProject: {
                  ...panel.currentProject,
                  judgeLockExpiresAt: res.judgeLockExpiresAt,
                },
              }
            : panel,
        ),
      );
    }
    return res;
  }, [activeSelectedPanelId, activeProjectId]);

  const handleFinalsLockExtensionFailed = useCallback(async () => {
    if (activeSelectedPanelId && activeProjectId) {
      await abandonExpiredFinalsVisit({
        panelId: activeSelectedPanelId,
        projectId: activeProjectId,
      });
    }
    toast.error("Your panel's table lock expired and was released.");
    setActionError(
      "Your panel's table lock expired and was released. Check ready together to request the next available finalist.",
    );
    await refreshState(true);
  }, [activeSelectedPanelId, activeProjectId, refreshState]);

  if (!selectedPanel) {
    return NO_PANELS_CARD;
  }

  const finalistById = new Map(selectedPanel.finalists.map((f) => [f.id, f]));
  const isMultiPanel = panels.length > 1;
  const singleTrackType =
    selectedPanel.assignments.length === 1 &&
    selectedPanel.assignments[0].type === "TRACK"
      ? selectedPanel.assignments[0].track
      : null;

  async function handleToggleReady() {
    if (!selectedPanel) {
      return;
    }
    setActionError(null);
    setIsTogglingReady(true);
    try {
      const nextReady = !selectedPanel.isCurrentUserReady;
      const result = await toggleFinalsPanelReady({
        panelId: selectedPanel.id,
        ready: nextReady,
      });
      if (!result.success) {
        setActionError(result.error);
        toast.error(result.error);
        return;
      }
      toast.success(result.message);
      await refreshState(true);
    } catch {
      toast.error("Failed to update ready status.");
    } finally {
      setIsTogglingReady(false);
    }
  }

  async function handleMarkAbsent() {
    if (!selectedPanel?.currentProject) {
      return;
    }
    setActionError(null);
    setIsCompletingVisit(true);
    try {
      const result = await completeFinalsVisit({
        panelId: selectedPanel.id,
        projectId: selectedPanel.currentProject.id,
        status: "ABSENT",
      });
      if (!result.success) {
        setActionError(result.error);
        toast.error(result.error);
        return;
      }
      toast.success("Marked finalist table as absent and released lock.");
      await refreshState(true);
    } catch {
      toast.error("Failed to mark table absent.");
    } finally {
      setIsCompletingVisit(false);
    }
  }

  function handleWinnerChange(
    assignmentKey: string,
    rankIndex: number,
    projectId: string,
  ) {
    if (!selectedPanel) {
      return;
    }
    const key = getDraftKey(selectedPanel.id, assignmentKey);
    setDraftWinnersByKey((prev) => {
      const current = [...(prev[key] ?? [])];
      current[rankIndex] = projectId;
      return { ...prev, [key]: current };
    });
  }

  async function handleSubmitWinners(assignment: FinalsPanelAssignmentDTO) {
    if (!selectedPanel) {
      return;
    }
    const key = getDraftKey(selectedPanel.id, assignment.key);
    const chosen = (draftWinnersByKey[key] ?? []).slice(
      0,
      assignment.maxPlacements,
    );
    if (
      chosen.length !== assignment.maxPlacements ||
      chosen.some((id) => !id)
    ) {
      toast.error(
        assignment.type === "CHALLENGE"
          ? `Select a 1st place winner for ${assignment.label}.`
          : `Select all ${assignment.maxPlacements} placements for ${assignment.label}.`,
      );
      return;
    }
    if (new Set(chosen).size !== chosen.length) {
      toast.error("Each placement must be a different project.");
      return;
    }

    setActionError(null);
    setSubmittingAssignmentKey(assignment.key);
    try {
      const result = await submitFinalsWinners({
        panelId: selectedPanel.id,
        track: assignment.track,
        challengeId: assignment.challengeId,
        projectIds: chosen,
      });
      if (!result.success) {
        setActionError(result.error);
        toast.error(result.error);
        return;
      }
      toast.success(`Winners submitted for ${assignment.label}!`);
      await refreshState(true);
    } catch {
      toast.error("Failed to submit winners.");
    } finally {
      setSubmittingAssignmentKey(null);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      {isPaused ? PAUSED_ALERT : null}

      {isMultiPanel ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Your Finals Panels ({panels.length})
            </p>
            <Button
              variant="ghost"
              size="sm"
              disabled={isRefreshing}
              onClick={() => refreshState(false)}>
              <RefreshCwIcon
                className={isRefreshing ? "animate-spin" : ""}
                data-icon="inline-start"
              />
              Sync All
            </Button>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {panels.map((panel) => {
              const isSelected = panel.id === selectedPanel.id;
              return (
                <button
                  key={panel.id}
                  type="button"
                  onClick={() => {
                    setSelectedPanelId(panel.id);
                    setActionError(null);
                  }}
                  className={`flex flex-col gap-1.5 rounded-lg border p-3 text-left transition-colors ${
                    isSelected
                      ? "border-primary bg-primary/5 ring-1 ring-primary/30"
                      : "hover:bg-muted/50"
                  }`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-semibold">
                      {panel.label}
                    </span>
                    <Badge variant="outline" className="shrink-0">
                      {panel.readyCount}/{panel.members.length} ready
                    </Badge>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span>{getPanelStatusLabel(panel)}</span>
                    <span>
                      {panel.visitedCount}/{panel.totalFinalists} visited
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex flex-col gap-1">
              <CardTitle className="text-xl">{selectedPanel.label}</CardTitle>
              <CardDescription>
                {selectedPanel.members.length}{" "}
                {selectedPanel.members.length === 1 ? "member" : "members"} ·{" "}
                {selectedPanel.visitedCount} of {selectedPanel.totalFinalists}{" "}
                finalists visited
              </CardDescription>
            </div>
            {!isMultiPanel ? (
              <Button
                variant="outline"
                size="sm"
                disabled={isRefreshing}
                onClick={() => refreshState(false)}>
                <RefreshCwIcon
                  className={isRefreshing ? "animate-spin" : ""}
                  data-icon="inline-start"
                />
                Refresh
              </Button>
            ) : null}
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          {actionError ? (
            <Alert variant="destructive">
              <AlertCircleIcon className="size-4" />
              <AlertTitle>Action Needed</AlertTitle>
              <AlertDescription>{actionError}</AlertDescription>
            </Alert>
          ) : null}

          {selectedPanel.currentProject ? (
            <div className="flex flex-col gap-4">
              <TableLockGuard
                lockExpiresAt={selectedPanel.currentProject.judgeLockExpiresAt}
                onExtendLock={handleExtendFinalsLock}
                onLockExtensionFailed={handleFinalsLockExtensionFailed}
                onLockWarningChange={setSuppressOvertimeVibrations}
              />
              <div className="flex items-center justify-between gap-2">
                <Badge variant="default">
                  <MapPinIcon data-icon="inline-start" />
                  Currently Visiting · Table{" "}
                  {selectedPanel.currentProject.location ?? "TBD"}
                </Badge>
              </div>
              <ProjectSummaryCard
                project={selectedPanel.currentProject}
                variant="current"
              />
              <PitchCountdownTimer
                key={selectedPanel.currentProject.id}
                questionMode={
                  singleTrackType === "GENERAL"
                    ? "GENERAL"
                    : singleTrackType === "THEME"
                      ? "THEME"
                      : "GENERIC"
                }
                suppressOvertimeVibrations={suppressOvertimeVibrations}
              />
            </div>
          ) : selectedPanel.allVisited ? (
            <Alert>
              <CheckCircle2Icon className="size-4" />
              <AlertTitle>All Finalists Visited</AlertTitle>
              <AlertDescription>
                Your panel has visited every finalist. Deliberate together and
                submit your winner selections below.
              </AlertDescription>
            </Alert>
          ) : selectedPanel.totalFinalists === 0 ? (
            <Alert>
              <UsersIcon className="size-4" />
              <AlertTitle>No Finalists Yet</AlertTitle>
              <AlertDescription>
                No finalists are currently assigned to this panel.
              </AlertDescription>
            </Alert>
          ) : null}

          {/* Consensus Ready Check-Off Bar */}
          {!selectedPanel.allVisited && selectedPanel.totalFinalists > 0 ? (
            <div className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-col gap-0.5">
                  <p className="text-sm font-semibold">
                    {selectedPanel.currentProject
                      ? "Ready to Move to Next Project?"
                      : "Ready to Start Next Finalist Table?"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Every panel member must check off ready. Once everyone is
                    ready, the panel automatically moves to the next project.
                  </p>
                </div>
                <Badge variant="outline">
                  {selectedPanel.readyCount} / {selectedPanel.members.length}{" "}
                  ready
                </Badge>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {selectedPanel.members.map((member) => (
                  <Badge
                    key={member.id}
                    variant={member.isReady ? "default" : "outline"}>
                    {member.isReady ? (
                      <CheckCircle2Icon data-icon="inline-start" />
                    ) : (
                      <CircleIcon data-icon="inline-start" />
                    )}
                    {member.name}
                  </Badge>
                ))}
              </div>

              <div className="flex flex-wrap gap-2">
                <Button
                  className="flex-1"
                  variant={
                    selectedPanel.isCurrentUserReady ? "secondary" : "default"
                  }
                  disabled={isTogglingReady || isPaused}
                  onClick={handleToggleReady}>
                  {isTogglingReady ? (
                    <Spinner data-icon="inline-start" />
                  ) : (
                    <CheckCircle2Icon data-icon="inline-start" />
                  )}
                  {selectedPanel.isCurrentUserReady
                    ? "Ready ✓ (Click to Undo)"
                    : "I'm Ready to Move On"}
                </Button>

                {selectedPanel.currentProject ? (
                  <Button
                    variant="outline"
                    disabled={isCompletingVisit || isPaused}
                    onClick={handleMarkAbsent}>
                    {isCompletingVisit ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <UserXIcon data-icon="inline-start" />
                    )}
                    Mark Absent
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* Finalists List (Randomly Ordered) */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ShuffleIcon className="size-4 text-muted-foreground" />
            Finalists ({selectedPanel.visitedCount}/
            {selectedPanel.totalFinalists} visited)
          </CardTitle>
          <CardDescription>
            Projects below are listed in random order — this order does not
            reflect how they placed during the main expo.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {selectedPanel.finalists.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No finalists are assigned to this panel yet.
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              {selectedPanel.finalists.map((finalist) => (
                <div
                  key={finalist.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
                  <div className="flex flex-col gap-1">
                    <span className="text-sm font-medium">{finalist.name}</span>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      <span>Table {finalist.location ?? "TBD"}</span>
                      {selectedPanel.assignments.length > 1
                        ? finalist.assignmentLabels.map((label) => (
                            <Badge
                              key={`${finalist.id}-${label}`}
                              variant="outline"
                              className="text-[11px]">
                              {label}
                            </Badge>
                          ))
                        : null}
                    </div>
                  </div>
                  {FINALIST_STATUS_BADGES[finalist.visitStatus]}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Per-Assignment Winner Selection */}
      {selectedPanel.assignments.map((assignment) => {
        const assignmentFinalists = assignment.finalistIds
          .map((id) => finalistById.get(id))
          .filter((f): f is NonNullable<typeof f> => Boolean(f));
        const assignmentAllVisited =
          assignmentFinalists.length > 0 &&
          assignmentFinalists.every(
            (f) => f.visitStatus === "COMPLETED" || f.visitStatus === "ABSENT",
          );
        const draftKey = getDraftKey(selectedPanel.id, assignment.key);
        const draftWinners = draftWinnersByKey[draftKey] ?? [];
        const winnerSelectItems = assignmentFinalists.map((f) => ({
          value: f.id,
          label: `${f.name} (Table ${f.location ?? "TBD"})`,
        }));
        const isSubmitting = submittingAssignmentKey === assignment.key;

        return (
          <Card key={assignment.key}>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <TrophyIcon className="size-4 text-muted-foreground" />
                  Winners · {assignment.label}
                </CardTitle>
                {assignment.submittedWinners.length > 0 ? (
                  <Badge variant="default">Submitted</Badge>
                ) : null}
              </div>
              <CardDescription>
                {assignment.type === "CHALLENGE"
                  ? "Choose the 1st place winner for this challenge once your panel has visited all of its finalists."
                  : `Choose the top ${assignment.maxPlacements} winners for ${assignment.label} once your panel has visited all of its finalists.`}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {!assignmentAllVisited ? (
                <div className="flex items-center gap-2 rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">
                  <LockIcon className="size-4 shrink-0" />
                  <span>
                    Visit every finalist for {assignment.label} to unlock winner
                    selection.
                  </span>
                </div>
              ) : (
                <>
                  <div className="flex flex-col gap-3">
                    {PLACEMENT_LABELS.slice(0, assignment.maxPlacements).map(
                      (placementLabel, idx) => (
                        <div
                          key={`${assignment.key}-${placementLabel}`}
                          className="flex flex-col gap-1.5">
                          <span className="text-xs font-medium text-muted-foreground">
                            {placementLabel}
                          </span>
                          <Select
                            items={winnerSelectItems}
                            disabled={isPaused || isSubmitting}
                            value={draftWinners[idx] ?? null}
                            onValueChange={(value) => {
                              if (value) {
                                handleWinnerChange(assignment.key, idx, value);
                              }
                            }}>
                            <SelectTrigger className="w-full">
                              <SelectValue placeholder="Select finalist..." />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectGroup>
                                {winnerSelectItems.map((item) => (
                                  <SelectItem
                                    key={item.value}
                                    value={item.value}>
                                    {item.label}
                                  </SelectItem>
                                ))}
                              </SelectGroup>
                            </SelectContent>
                          </Select>
                        </div>
                      ),
                    )}
                  </div>

                  <Separator />

                  <Button
                    disabled={isPaused || isSubmitting}
                    onClick={() => handleSubmitWinners(assignment)}>
                    {isSubmitting ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <TrophyIcon data-icon="inline-start" />
                    )}
                    {assignment.submittedWinners.length > 0
                      ? `Update ${assignment.label} Winners`
                      : `Submit ${assignment.label} Winners`}
                  </Button>
                </>
              )}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
