"use client";

import {
  AlertCircleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CheckCircle2Icon,
  GripVerticalIcon,
  MapPinIcon,
  PlusIcon,
  TrophyIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  getJudgePodiumWorkspaceData,
  submitJudgePodium,
} from "@/app/actions/judging/podium";
import { JudgingPhaseIcon } from "@/components/judging/JudgingPhaseIcon";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type { PodiumProjectDTO } from "@/types/components/judging";

interface PodiumWorkspaceProps {
  initialPodiumIds: string[];
  initialVisitedProjects: PodiumProjectDTO[];
  initialIsLocked: boolean;
  needsInitialLoad: boolean;
  onSubmitted?(podiumIds: string[], visitedProjects: PodiumProjectDTO[]): void;
}

interface DragPayload {
  projectId: string;
  source: "podium" | "pool";
}

const PODIUM_SLOT_RANKS = [1, 2, 3, 4] as const;

const LOADING_SKELETON_CARD = (
  <Card className="w-full">
    <CardHeader>
      <Skeleton className="h-6 w-48" />
      <Skeleton className="h-4 w-72" />
    </CardHeader>
    <CardContent className="flex flex-col gap-3">
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-16 w-full" />
    </CardContent>
  </Card>
);

const EMPTY_VISITED_CARD = (
  <Card className="w-full">
    <CardContent>
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <TrophyIcon />
          </EmptyMedia>
          <EmptyTitle>No Visited Projects</EmptyTitle>
          <EmptyDescription>
            You did not complete any track visits during the main expo, so there
            are no projects to rank on your podium.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    </CardContent>
  </Card>
);

const PHASE_2_PODIUM_BADGE = (
  <Badge variant="default">
    <JudgingPhaseIcon phase="PODIUM" data-icon="inline-start" />
    Phase 2 · Podium
  </Badge>
);

const GRIP_ICON = (
  <GripVerticalIcon className="size-4 shrink-0 text-muted-foreground" />
);

export function PodiumWorkspace({
  initialPodiumIds,
  initialVisitedProjects,
  initialIsLocked,
  needsInitialLoad,
  onSubmitted,
}: PodiumWorkspaceProps) {
  const shouldFetchInitial =
    needsInitialLoad ||
    (initialPodiumIds.length === 0 &&
      !initialIsLocked &&
      initialVisitedProjects.length > 0);

  const [visitedProjects, setVisitedProjects] = useState<PodiumProjectDTO[]>(
    initialVisitedProjects,
  );
  const [podiumIds, setPodiumIds] = useState<string[]>(initialPodiumIds);
  const [isLocked, setIsLocked] = useState(initialIsLocked);
  const [isLoading, setIsLoading] = useState(shouldFetchInitial);
  const [isSubmitting, startSubmitTransition] = useTransition();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [dragPayload, setDragPayload] = useState<DragPayload | null>(null);
  const [dragOverSlot, setDragOverSlot] = useState<number | null>(null);
  const [isDraggingOverPool, setIsDraggingOverPool] = useState(false);

  useEffect(() => {
    if (!shouldFetchInitial) {
      return;
    }

    let cancelled = false;
    async function loadPodiumWorkspace() {
      try {
        const result = await getJudgePodiumWorkspaceData();
        if (cancelled) {
          return;
        }
        if (!result.success) {
          setErrorMessage(result.error);
          return;
        }
        setVisitedProjects(result.visitedProjects);
        setPodiumIds(result.podiumProjectIds);
        setIsLocked(result.isPodiumLocked);
      } catch (err) {
        if (!cancelled) {
          setErrorMessage(
            err instanceof Error
              ? err.message
              : "Failed to load podium projects.",
          );
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    loadPodiumWorkspace();
    return () => {
      cancelled = true;
    };
  }, [shouldFetchInitial]);

  const projectById = useMemo(() => {
    const map = new Map<string, PodiumProjectDTO>();
    for (const project of visitedProjects) {
      map.set(project.id, project);
    }
    return map;
  }, [visitedProjects]);

  const sanitizedPodiumIds = useMemo(
    () => podiumIds.filter((id) => projectById.has(id)),
    [podiumIds, projectById],
  );

  const podiumSet = useMemo(
    () => new Set(sanitizedPodiumIds),
    [sanitizedPodiumIds],
  );

  const unrankedPool = useMemo(
    () => visitedProjects.filter((project) => !podiumSet.has(project.id)),
    [visitedProjects, podiumSet],
  );

  const targetCount = Math.min(4, visitedProjects.length);
  const visibleSlotRanks = PODIUM_SLOT_RANKS.slice(0, targetCount);

  const movePodiumItem = (fromIndex: number, toIndex: number) => {
    if (isLocked || isSubmitting || fromIndex === toIndex) {
      return;
    }
    setPodiumIds((prev) => {
      const clean = prev.filter((id) => projectById.has(id));
      if (
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= clean.length ||
        toIndex >= clean.length
      ) {
        return clean;
      }
      const next = [...clean];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return next;
    });
  };

  const removeFromPodium = (projectId: string) => {
    if (isLocked || isSubmitting) {
      return;
    }
    setPodiumIds((prev) => prev.filter((id) => id !== projectId));
  };

  const addToPodium = (projectId: string) => {
    if (isLocked || isSubmitting) {
      return;
    }
    setPodiumIds((prev) => {
      if (prev.includes(projectId) || prev.length >= targetCount) {
        return prev;
      }
      return [...prev, projectId];
    });
  };

  const placeAtSlot = (projectId: string, targetIndex: number) => {
    if (isLocked || isSubmitting) {
      return;
    }
    setPodiumIds((prev) => {
      const clean = prev.filter((id) => projectById.has(id));
      const existingIndex = clean.indexOf(projectId);

      if (existingIndex !== -1) {
        const clampedTarget = Math.min(targetIndex, clean.length - 1);
        if (existingIndex === clampedTarget) {
          return clean;
        }
        const next = [...clean];
        const [moved] = next.splice(existingIndex, 1);
        next.splice(clampedTarget, 0, moved);
        return next;
      }

      if (targetIndex < clean.length) {
        const next = [...clean];
        next[targetIndex] = projectId;
        return next;
      }

      if (clean.length < targetCount) {
        return [...clean, projectId];
      }

      return clean;
    });
  };

  const clearDragState = () => {
    setDragPayload(null);
    setDragOverSlot(null);
    setIsDraggingOverPool(false);
  };

  const handleSlotDrop = (
    event: React.DragEvent<HTMLDivElement>,
    slotIndex: number,
  ) => {
    event.preventDefault();
    const droppedId =
      dragPayload?.projectId ?? event.dataTransfer.getData("text/plain");
    if (droppedId && projectById.has(droppedId)) {
      placeAtSlot(droppedId, slotIndex);
    }
    clearDragState();
  };

  const handlePoolDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    const droppedId =
      dragPayload?.projectId ?? event.dataTransfer.getData("text/plain");
    if (droppedId) {
      removeFromPodium(droppedId);
    }
    clearDragState();
  };

  const handleSubmitPodium = () => {
    if (isLocked || isSubmitting || sanitizedPodiumIds.length !== targetCount) {
      return;
    }
    setErrorMessage(null);

    startSubmitTransition(async () => {
      try {
        const submitResult = await submitJudgePodium({
          projectIds: sanitizedPodiumIds,
        });
        if (!submitResult.success) {
          setErrorMessage(submitResult.error);
          toast.error(submitResult.error);
          return;
        }

        setIsLocked(true);
        setConfirmOpen(false);
        toast.success(`Top-${targetCount} podium submitted and locked`);
        onSubmitted?.(sanitizedPodiumIds, visitedProjects);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Failed to submit podium.";
        setErrorMessage(message);
        toast.error(message);
      }
    });
  };

  if (isLoading) {
    return LOADING_SKELETON_CARD;
  }

  if (visitedProjects.length === 0) {
    return EMPTY_VISITED_CARD;
  }

  const canSubmit = !isLocked && sanitizedPodiumIds.length === targetCount;

  return (
    <div className="flex w-full flex-col gap-4">
      {isLocked ? (
        <Alert>
          <CheckCircle2Icon />
          <AlertTitle>Podium Locked & Submitted</AlertTitle>
          <AlertDescription>
            Your Top {targetCount} rankings have been recorded for finalist
            shortlisting. Thank you for judging!
          </AlertDescription>
        </Alert>
      ) : null}

      <Card className="w-full">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            {PHASE_2_PODIUM_BADGE}
            <Badge variant="outline" className="tabular-nums">
              {sanitizedPodiumIds.length} / {targetCount} ranked
            </Badge>
          </div>
          <CardTitle className="text-xl font-bold">
            Your Top {targetCount} Projects
          </CardTitle>
          <CardDescription>
            {isLocked
              ? "Your final ranking is locked below."
              : "Drag and drop projects to rank your favorites from #1 (best) downward, or use the quick move controls."}
          </CardDescription>
        </CardHeader>

        <CardContent className="flex flex-col gap-3">
          {visibleSlotRanks.map((rank, slotIndex) => {
            const projectId = sanitizedPodiumIds[slotIndex];
            const project = projectId ? projectById.get(projectId) : undefined;
            const isDropTarget = dragOverSlot === slotIndex;

            return (
              // biome-ignore lint/a11y/noStaticElementInteractions: HTML5 drag-and-drop dropzone wraps explicit interactive Buttons
              <div
                key={`slot-${rank}`}
                draggable={Boolean(project) && !isLocked && !isSubmitting}
                onDragStart={(event) => {
                  if (!project || isLocked || isSubmitting) {
                    return;
                  }
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", project.id);
                  setDragPayload({ projectId: project.id, source: "podium" });
                }}
                onDragEnd={clearDragState}
                onDragOver={(event) => {
                  if (isLocked || isSubmitting) {
                    return;
                  }
                  event.preventDefault();
                  if (dragOverSlot !== slotIndex) {
                    setDragOverSlot(slotIndex);
                  }
                }}
                onDragLeave={() => {
                  if (dragOverSlot === slotIndex) {
                    setDragOverSlot(null);
                  }
                }}
                onDrop={(event) => handleSlotDrop(event, slotIndex)}
                className={cn(
                  "flex items-center justify-between gap-3 rounded-lg border p-3 transition-colors",
                  project ? "bg-card" : "border-dashed bg-muted/40",
                  isDropTarget ? "border-primary bg-primary/5" : "",
                )}>
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  {project && !isLocked ? GRIP_ICON : null}
                  <Badge
                    variant={rank === 1 ? "default" : "secondary"}
                    className="shrink-0 font-bold tabular-nums">
                    #{rank}
                  </Badge>

                  {project ? (
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="truncate text-sm font-semibold">
                        {project.name}
                      </span>
                      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                        <MapPinIcon className="size-3 shrink-0" />
                        {project.location
                          ? `Table ${project.location}`
                          : "Table Unassigned"}
                      </span>
                      {project.comment ? (
                        <p className="mt-1 line-clamp-2 text-xs italic text-muted-foreground">
                          Note: &ldquo;{project.comment}&rdquo;
                        </p>
                      ) : null}
                    </div>
                  ) : (
                    <span className="text-sm text-muted-foreground">
                      Drop or add a project for #{rank}
                    </span>
                  )}
                </div>

                {project && !isLocked ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Move ${project.name} up`}
                      disabled={isSubmitting || slotIndex === 0}
                      onClick={() => movePodiumItem(slotIndex, slotIndex - 1)}>
                      <ArrowUpIcon />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Move ${project.name} down`}
                      disabled={
                        isSubmitting ||
                        slotIndex >= sanitizedPodiumIds.length - 1
                      }
                      onClick={() => movePodiumItem(slotIndex, slotIndex + 1)}>
                      <ArrowDownIcon />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Remove ${project.name} from podium`}
                      disabled={isSubmitting}
                      onClick={() => removeFromPodium(project.id)}>
                      <XIcon />
                    </Button>
                  </div>
                ) : null}
              </div>
            );
          })}

          {errorMessage !== null ? (
            <Alert variant="destructive">
              <AlertCircleIcon />
              <AlertTitle>Podium Error</AlertTitle>
              <AlertDescription>{errorMessage}</AlertDescription>
            </Alert>
          ) : null}

          {!isLocked ? (
            <Button
              type="button"
              size="lg"
              className="min-h-12 w-full"
              disabled={!canSubmit || isSubmitting}
              onClick={() => setConfirmOpen(true)}>
              {isSubmitting ? (
                <>
                  <Spinner data-icon="inline-start" />
                  Submitting Podium...
                </>
              ) : (
                <>
                  <TrophyIcon data-icon="inline-start" />
                  Submit Top {targetCount} Podium
                </>
              )}
            </Button>
          ) : null}
        </CardContent>
      </Card>

      {visitedProjects.length > targetCount || unrankedPool.length > 0 ? (
        // biome-ignore lint/a11y/noStaticElementInteractions: HTML5 drag-and-drop dropzone wraps interactive pool controls
        <div
          onDragOver={(event) => {
            if (isLocked || isSubmitting || dragPayload?.source !== "podium") {
              return;
            }
            event.preventDefault();
            if (!isDraggingOverPool) {
              setIsDraggingOverPool(true);
            }
          }}
          onDragLeave={() => setIsDraggingOverPool(false)}
          onDrop={handlePoolDrop}>
          <Card
            size="sm"
            className={cn(
              "w-full",
              isDraggingOverPool ? "ring-2 ring-primary" : "",
            )}>
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-base font-semibold">
                  Other Visited Projects
                </CardTitle>
                <Badge variant="outline" className="tabular-nums">
                  {unrankedPool.length} remaining
                </Badge>
              </div>
              <CardDescription>
                Drag any project into a Top {targetCount} slot above, or tap to
                place it.
              </CardDescription>
            </CardHeader>

            <CardContent className="flex flex-col gap-2">
              {unrankedPool.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  All other visited projects are currently in your Top{" "}
                  {targetCount}. Drag one here to swap it out.
                </p>
              ) : (
                unrankedPool.map((project) => (
                  // biome-ignore lint/a11y/noStaticElementInteractions: HTML5 draggable item wraps explicit interactive Buttons
                  <div
                    key={project.id}
                    draggable={!(isLocked || isSubmitting)}
                    onDragStart={(event) => {
                      if (isLocked || isSubmitting) {
                        return;
                      }
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData("text/plain", project.id);
                      setDragPayload({
                        projectId: project.id,
                        source: "pool",
                      });
                    }}
                    onDragEnd={clearDragState}
                    className="flex items-center justify-between gap-3 rounded-lg border bg-background p-3 [content-visibility:auto] [contain-intrinsic-size:auto_72px]">
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      {!isLocked ? GRIP_ICON : null}
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <span className="truncate text-sm font-medium">
                          {project.name}
                        </span>
                        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                          <MapPinIcon className="size-3 shrink-0" />
                          {project.location
                            ? `Table ${project.location}`
                            : "Table Unassigned"}
                        </span>
                        {project.comment ? (
                          <p className="mt-1 line-clamp-2 text-xs italic text-muted-foreground">
                            Note: &ldquo;{project.comment}&rdquo;
                          </p>
                        ) : null}
                      </div>
                    </div>

                    {!isLocked ? (
                      sanitizedPodiumIds.length < targetCount ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={isSubmitting}
                          onClick={() => addToPodium(project.id)}>
                          <PlusIcon data-icon="inline-start" />
                          Add (#{sanitizedPodiumIds.length + 1})
                        </Button>
                      ) : (
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            render={
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={isSubmitting}
                              />
                            }>
                            Place in Top {targetCount}
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuGroup>
                              {visibleSlotRanks.map((rank, slotIndex) => (
                                <DropdownMenuItem
                                  key={`replace-${rank}`}
                                  onClick={() =>
                                    placeAtSlot(project.id, slotIndex)
                                  }>
                                  Replace #{rank}
                                </DropdownMenuItem>
                              ))}
                            </DropdownMenuGroup>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )
                    ) : null}
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>
      ) : null}
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Submit Top {targetCount} Rankings?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Once submitted, your Top {targetCount} podium rankings will be
              locked and cannot be changed. Please confirm your order below:
            </AlertDialogDescription>
          </AlertDialogHeader>
          <ol className="flex flex-col gap-2 py-2 text-sm">
            {sanitizedPodiumIds.map((projectId, index) => {
              const project = projectById.get(projectId);
              if (!project) {
                return null;
              }
              return (
                <li
                  key={project.id}
                  className="flex items-center gap-2 rounded-md border px-3 py-2">
                  <Badge variant="default" className="font-mono">
                    #{index + 1}
                  </Badge>
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate font-medium">{project.name}</span>
                    <span className="text-xs text-muted-foreground">
                      Table {project.location ?? "TBD"}
                    </span>
                  </div>
                </li>
              );
            })}
          </ol>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isSubmitting}>
              Go Back
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={isSubmitting}
              onClick={(event) => {
                event.preventDefault();
                handleSubmitPodium();
              }}>
              {isSubmitting ? <Spinner data-icon="inline-start" /> : null}
              Confirm &amp; Lock Rankings
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
