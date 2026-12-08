"use client";

import {
  AlertCircleIcon,
  CheckCircle2Icon,
  CrownIcon,
  LockIcon,
  MapPinIcon,
  PlayIcon,
  RefreshCwIcon,
  TrophyIcon,
  UsersIcon,
  UserXIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  abandonExpiredFinalsVisit,
  completeFinalsVisit,
  getJudgeFinalsState,
  renewFinalsProjectLock,
  requestNextFinalsProject,
  submitFinalsWinners,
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
import { Spinner } from "@/components/ui/spinner";
import type { FinalsPanelStateDTO } from "@/types/components/judging";

interface FinalsPanelWorkspaceProps {
  initialPanels: FinalsPanelStateDTO[];
  isPaused?: boolean;
}

const MEMBER_SYNC_INTERVAL_MS = 15 * 1000;

const PLACEMENT_LABELS = ["1st Place", "2nd Place", "3rd Place"] as const;

function getDefaultPanelId(panels: FinalsPanelStateDTO[]): string {
  const activeLed = panels.find((p) => p.isLeader && p.currentProject !== null);
  if (activeLed) {
    return activeLed.id;
  }
  const firstLed = panels.find((p) => p.isLeader);
  if (firstLed) {
    return firstLed.id;
  }
  const activeMember = panels.find((p) => p.currentProject !== null);
  if (activeMember) {
    return activeMember.id;
  }
  return panels[0]?.id ?? "";
}

function getPanelStatusLabel(panel: FinalsPanelStateDTO): string {
  if (panel.currentProject) {
    return `At Table ${panel.currentProject.location ?? "TBD"}`;
  }
  if (panel.submittedWinners.length > 0) {
    return "Winners Submitted";
  }
  if (panel.allVisited) {
    return "Ready to Pick Winners";
  }
  return `${panel.visitedCount}/${panel.totalFinalists} Visited`;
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
  const [draftWinnersByPanel, setDraftWinnersByPanel] = useState<
    Record<string, string[]>
  >(() => {
    const map: Record<string, string[]> = {};
    for (const panel of initialPanels) {
      map[panel.id] = panel.submittedWinners.map((w) => w.projectId);
    }
    return map;
  });

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isRequestingNext, setIsRequestingNext] = useState(false);
  const [isCompletingVisit, setIsCompletingVisit] = useState(false);
  const [isSubmittingWinners, setIsSubmittingWinners] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [suppressOvertimeVibrations, setSuppressOvertimeVibrations] =
    useState(false);

  const selectedPanel = useMemo(
    () => panels.find((p) => p.id === selectedPanelId) ?? panels[0] ?? null,
    [panels, selectedPanelId],
  );

  const refreshState = useCallback(async (silent = false) => {
    if (!silent) {
      setIsRefreshing(true);
    }
    try {
      const result = await getJudgeFinalsState();
      if (result.success) {
        setPanels(result.panels);
        setIsPaused(result.isPaused);
        setDraftWinnersByPanel((prev) => {
          const next = { ...prev };
          for (const panel of result.panels) {
            if (!next[panel.id] || next[panel.id].length === 0) {
              next[panel.id] = panel.submittedWinners.map((w) => w.projectId);
            }
          }
          return next;
        });
      }
    } finally {
      if (!silent) {
        setIsRefreshing(false);
      }
    }
  }, []);

  // Periodic sync so non-leader members (and multi-panel judges) stay up to date.
  useEffect(() => {
    const id = window.setInterval(() => {
      refreshState(true).catch(() => {});
    }, MEMBER_SYNC_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [refreshState]);

  if (!selectedPanel) {
    return (
      <Card>
        <CardContent className="py-8 text-center text-sm text-muted-foreground">
          You are not currently assigned to any Finals panels.
        </CardContent>
      </Card>
    );
  }

  const isMultiPanel = panels.length > 1;
  const draftWinners = draftWinnersByPanel[selectedPanel.id] ?? [];
  const otherActiveLedPanel = panels.find(
    (p) => p.id !== selectedPanel.id && p.isLeader && p.currentProject !== null,
  );

  const handleRequestNext = async () => {
    setActionError(null);
    setIsRequestingNext(true);
    try {
      const result = await requestNextFinalsProject({
        panelId: selectedPanel.id,
      });
      if (!result.success) {
        setActionError(result.error);
        toast.error(result.error);
        return;
      }
      toast.success(
        `Assigned to ${result.project.name} (Table ${result.project.location ?? "TBD"}).`,
      );
      await refreshState(true);
    } catch {
      toast.error("Failed to request next finalist.");
    } finally {
      setIsRequestingNext(false);
    }
  };

  const handleCompleteVisit = async (status: "COMPLETED" | "ABSENT") => {
    if (!selectedPanel.currentProject) {
      return;
    }
    setActionError(null);
    setIsCompletingVisit(true);
    try {
      const result = await completeFinalsVisit({
        panelId: selectedPanel.id,
        projectId: selectedPanel.currentProject.id,
        status,
      });
      if (!result.success) {
        setActionError(result.error);
        toast.error(result.error);
        return;
      }
      toast.success(
        status === "COMPLETED"
          ? "Finalist visit completed and table released."
          : "Finalist marked absent and table released.",
      );
      await refreshState(true);
    } catch {
      toast.error("Failed to update finalist visit.");
    } finally {
      setIsCompletingVisit(false);
    }
  };

  const handleSelectPlacement = (slotIndex: number, projectId: string) => {
    setDraftWinnersByPanel((prev) => {
      const existing = [...(prev[selectedPanel.id] ?? [])];
      while (existing.length < selectedPanel.maxPlacements) {
        existing.push("");
      }
      // If another slot already has this project, clear that slot to avoid duplicates.
      for (let i = 0; i < existing.length; i++) {
        if (i !== slotIndex && existing[i] === projectId) {
          existing[i] = "";
        }
      }
      existing[slotIndex] = projectId;
      return {
        ...prev,
        [selectedPanel.id]: existing,
      };
    });
  };

  const handleSubmitWinners = async () => {
    const picks = (draftWinnersByPanel[selectedPanel.id] ?? []).filter(
      (id) => id.length > 0,
    );
    if (picks.length !== selectedPanel.maxPlacements) {
      toast.error(
        selectedPanel.maxPlacements === 1
          ? "Select a 1st place winner before submitting."
          : `Select all ${selectedPanel.maxPlacements} placements before submitting.`,
      );
      return;
    }

    setActionError(null);
    setIsSubmittingWinners(true);
    try {
      const result = await submitFinalsWinners({
        panelId: selectedPanel.id,
        projectIds: picks,
      });
      if (!result.success) {
        setActionError(result.error);
        toast.error(result.error);
        return;
      }
      toast.success("Finals winners saved!");
      await refreshState(true);
    } catch {
      toast.error("Failed to save winners.");
    } finally {
      setIsSubmittingWinners(false);
    }
  };

  const finalistSelectItems = selectedPanel.finalists.map((f) => ({
    value: f.id,
    label: `${f.name}${f.location ? ` (Table ${f.location})` : ""}`,
  }));

  return (
    <div className="flex flex-col gap-6">
      {isPaused ? (
        <Alert variant="destructive">
          <AlertCircleIcon className="size-4" />
          <AlertTitle>Judging is Paused</AlertTitle>
          <AlertDescription>
            Finals table routing and winner submission are temporarily paused by
            organizers.
          </AlertDescription>
        </Alert>
      ) : null}

      {isMultiPanel ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-muted-foreground uppercase">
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
              Refresh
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
                    {panel.isLeader ? (
                      <Badge variant="default" className="shrink-0">
                        <CrownIcon data-icon="inline-start" />
                        Leader
                      </Badge>
                    ) : (
                      <Badge variant="secondary" className="shrink-0">
                        Member
                      </Badge>
                    )}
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
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle className="text-xl">{selectedPanel.label}</CardTitle>
                {selectedPanel.isLeader ? (
                  <Badge variant="default">
                    <CrownIcon data-icon="inline-start" />
                    Panel Leader
                  </Badge>
                ) : (
                  <Badge variant="secondary">
                    <UsersIcon data-icon="inline-start" />
                    Panel Member
                  </Badge>
                )}
              </div>
              <CardDescription>
                Leader: {selectedPanel.leaderName} ·{" "}
                {selectedPanel.memberNames.length}{" "}
                {selectedPanel.memberNames.length === 1 ? "member" : "members"}{" "}
                · {selectedPanel.visitedCount} of {selectedPanel.totalFinalists}{" "}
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
              {selectedPanel.isLeader ? (
                <TableLockGuard
                  lockExpiresAt={
                    selectedPanel.currentProject.judgeLockExpiresAt
                  }
                  onExtendLock={async () => {
                    const activeProjId = selectedPanel.currentProject?.id;
                    if (!activeProjId) {
                      return {
                        success: false as const,
                        error: "No active project",
                      };
                    }
                    const res = await renewFinalsProjectLock({
                      panelId: selectedPanel.id,
                      projectId: activeProjId,
                    });
                    if (res.success) {
                      setPanels((prev) =>
                        prev.map((p) =>
                          p.id === selectedPanel.id && p.currentProject
                            ? {
                                ...p,
                                currentProject: {
                                  ...p.currentProject,
                                  judgeLockExpiresAt: res.judgeLockExpiresAt,
                                },
                              }
                            : p,
                        ),
                      );
                    }
                    return res;
                  }}
                  onLockExtensionFailed={async () => {
                    const activeProjId = selectedPanel.currentProject?.id;
                    if (activeProjId) {
                      await abandonExpiredFinalsVisit({
                        panelId: selectedPanel.id,
                        projectId: activeProjId,
                      });
                    }
                    setSuppressOvertimeVibrations(false);
                    await refreshState(true);
                  }}
                  onLockWarningChange={setSuppressOvertimeVibrations}
                />
              ) : null}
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
                  selectedPanel.panelType === "GENERAL"
                    ? "GENERAL"
                    : selectedPanel.panelType === "THEME"
                      ? "THEME"
                      : "GENERIC"
                }
                suppressOvertimeVibrations={suppressOvertimeVibrations}
              />
              {selectedPanel.isLeader ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    className="flex-1"
                    disabled={isCompletingVisit || isPaused}
                    onClick={() => handleCompleteVisit("COMPLETED")}>
                    {isCompletingVisit ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <CheckCircle2Icon data-icon="inline-start" />
                    )}
                    Done &amp; Release Table
                  </Button>
                  <Button
                    variant="outline"
                    disabled={isCompletingVisit || isPaused}
                    onClick={() => handleCompleteVisit("ABSENT")}>
                    <UserXIcon data-icon="inline-start" />
                    Mark Absent
                  </Button>
                </div>
              ) : (
                <Alert>
                  <UsersIcon className="size-4" />
                  <AlertTitle>Following Panel Leader</AlertTitle>
                  <AlertDescription>
                    Your panel leader ({selectedPanel.leaderName}) is currently
                    at Table {selectedPanel.currentProject.location ?? "TBD"}.
                    They will release the table when your panel finishes.
                  </AlertDescription>
                </Alert>
              )}
            </div>
          ) : selectedPanel.isLeader ? (
            <div className="flex flex-col gap-3">
              {otherActiveLedPanel ? (
                <Alert>
                  <AlertCircleIcon className="size-4" />
                  <AlertTitle>Active Table on Another Panel</AlertTitle>
                  <AlertDescription>
                    You currently hold a table lock for{" "}
                    <strong>{otherActiveLedPanel.label}</strong> (Table{" "}
                    {otherActiveLedPanel.currentProject?.location ?? "TBD"}).
                    Finish or release that table before requesting a finalist
                    here.
                  </AlertDescription>
                </Alert>
              ) : null}
              {!selectedPanel.allVisited ? (
                <Button
                  size="lg"
                  disabled={
                    isRequestingNext ||
                    isPaused ||
                    Boolean(otherActiveLedPanel) ||
                    selectedPanel.totalFinalists === 0
                  }
                  onClick={handleRequestNext}>
                  {isRequestingNext ? (
                    <Spinner data-icon="inline-start" />
                  ) : (
                    <PlayIcon data-icon="inline-start" />
                  )}
                  Next Finalist Table
                </Button>
              ) : (
                <Alert>
                  <CheckCircle2Icon className="size-4" />
                  <AlertTitle>All Finalists Visited</AlertTitle>
                  <AlertDescription>
                    Your panel has visited every finalist. Deliberate with your
                    panelists and submit your winner selection below.
                  </AlertDescription>
                </Alert>
              )}
            </div>
          ) : (
            <Alert>
              <UsersIcon className="size-4" />
              <AlertTitle>
                {selectedPanel.allVisited
                  ? "All Finalists Visited"
                  : "Waiting for Panel Leader"}
              </AlertTitle>
              <AlertDescription>
                {selectedPanel.allVisited
                  ? `${selectedPanel.leaderName} can now submit your panel's final winner selection.`
                  : `Meet with ${selectedPanel.leaderName} to visit the next finalist. This view updates automatically.`}
              </AlertDescription>
            </Alert>
          )}

          {/* Finalist Checklist */}
          <div className="flex flex-col gap-2">
            <p className="text-xs font-medium text-muted-foreground uppercase">
              Finalists ({selectedPanel.visitedCount}/
              {selectedPanel.totalFinalists} visited)
            </p>
            {selectedPanel.finalists.length === 0 ? (
              <p className="rounded-md border p-3 text-sm text-muted-foreground">
                No finalists available for this panel yet.
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                {selectedPanel.finalists.map((finalist) => (
                  <div
                    key={finalist.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2">
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate text-sm font-medium">
                        {finalist.name}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        Table {finalist.location ?? "TBD"}
                        {finalist.track ? ` · ${finalist.track}` : ""}
                      </span>
                    </div>
                    {finalist.visitStatus === "COMPLETED" ? (
                      <Badge variant="secondary">
                        <CheckCircle2Icon data-icon="inline-start" />
                        Visited
                      </Badge>
                    ) : finalist.visitStatus === "BUSY" ? (
                      <Badge variant="default">At Table</Badge>
                    ) : finalist.visitStatus === "ABSENT" ? (
                      <Badge variant="outline">Absent</Badge>
                    ) : (
                      <Badge variant="outline">Remaining</Badge>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Winner Selection Card */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <TrophyIcon className="size-5 text-amber-500" />
            {selectedPanel.maxPlacements === 1
              ? "Challenge Winner"
              : "Track Finals Placements"}
          </CardTitle>
          <CardDescription>
            {selectedPanel.maxPlacements === 1
              ? "Select the 1st place winner for this challenge. Can be updated anytime before judging ends."
              : "Select 1st, 2nd, and 3rd place for this track. Can be updated anytime before judging ends."}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {selectedPanel.submittedWinners.length > 0 ? (
            <div className="flex flex-col gap-2 rounded-md border bg-muted/30 p-3">
              <p className="text-xs font-medium text-muted-foreground uppercase">
                Current Submitted{" "}
                {selectedPanel.maxPlacements === 1 ? "Winner" : "Placements"}
              </p>
              {selectedPanel.submittedWinners.map((winner) => (
                <div
                  key={winner.rank}
                  className="flex items-center justify-between gap-2 text-sm">
                  <div className="flex items-center gap-2">
                    <Badge variant="secondary">#{winner.rank}</Badge>
                    <span className="font-medium">{winner.projectName}</span>
                  </div>
                  <span className="font-mono text-xs text-muted-foreground">
                    Table {winner.location ?? "TBD"}
                  </span>
                </div>
              ))}
            </div>
          ) : null}

          {!selectedPanel.isLeader ? (
            <p className="text-sm text-muted-foreground">
              Only the panel leader ({selectedPanel.leaderName}) can submit or
              update the panel&apos;s winners.
            </p>
          ) : !selectedPanel.allVisited ? (
            <Alert>
              <LockIcon className="size-4" />
              <AlertTitle>Visit All Finalists First</AlertTitle>
              <AlertDescription>
                Visit every finalist in the app ({selectedPanel.visitedCount} of{" "}
                {selectedPanel.totalFinalists} completed) to unlock winner
                selection.
              </AlertDescription>
            </Alert>
          ) : (
            <div className="flex flex-col gap-3">
              {Array.from({ length: selectedPanel.maxPlacements }).map(
                (_, idx) => {
                  const selectedId = draftWinners[idx] ?? "";
                  return (
                    <div
                      key={PLACEMENT_LABELS[idx]}
                      className="flex flex-col gap-1.5">
                      <span className="text-sm font-medium">
                        {PLACEMENT_LABELS[idx]}
                      </span>
                      <Select
                        items={finalistSelectItems}
                        value={selectedId}
                        onValueChange={(value) => {
                          if (value) {
                            handleSelectPlacement(idx, value);
                          }
                        }}>
                        <SelectTrigger className="w-full">
                          <SelectValue placeholder="Choose a finalist..." />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            {finalistSelectItems.map((item) => (
                              <SelectItem key={item.value} value={item.value}>
                                {item.label}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    </div>
                  );
                },
              )}

              <Button
                disabled={isSubmittingWinners || isPaused}
                onClick={handleSubmitWinners}>
                {isSubmittingWinners ? (
                  <Spinner data-icon="inline-start" />
                ) : (
                  <TrophyIcon data-icon="inline-start" />
                )}
                {selectedPanel.submittedWinners.length > 0
                  ? "Update Winners"
                  : "Submit Winners"}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
