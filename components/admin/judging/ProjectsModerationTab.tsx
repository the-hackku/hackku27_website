"use client";

import { format } from "date-fns";
import {
  BanIcon,
  ExternalLinkIcon,
  FlagIcon,
  FolderKanbanIcon,
  LockOpenIcon,
  MapPinIcon,
  RotateCcwIcon,
  SearchIcon,
  StarIcon,
  UserCheckIcon,
  XIcon,
} from "lucide-react";
import { useDeferredValue, useEffect, useId, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  adminUnlockProject,
  autoAssignProjectTables,
  batchClearProjectFlags,
  batchDisqualifyProjects,
  clearAllProjectFlags,
  clearProjectAbsent,
  clearProjectFlag,
  disqualifyProject,
  requalifyProject,
  setProjectPriority,
  updateProjectLocation,
} from "@/app/actions/judging/admin/projects";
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
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import type { ProjectFlagType } from "@/db/schema";
import {
  type JudgingChallengeRow,
  type JudgingProjectRow,
  TRACK_LABELS,
} from "@/types/components/admin/judgingAdmin";

const PROJECT_FLAG_LABELS: Record<ProjectFlagType, string> = {
  ABSENT: "Absent",
  TABLE_OCCUPIED: "Table Occupied",
  CHALLENGE_MISMATCH: "Challenge Mismatch",
  INAPPROPRIATE: "Inappropriate",
  SUSPECTED_CHEATING: "Suspected Cheating",
};

const PRIORITY_MODE_ITEMS = [
  { label: "Not Prioritized", value: "NONE" },
  { label: "Limited Visits", value: "LIMITED" },
  { label: "Permanently Prioritized", value: "PERMANENT" },
];

interface ProjectsModerationTabProps {
  projects: JudgingProjectRow[];
  challenges: JudgingChallengeRow[];
  canManage: boolean;
  canDisqualify: boolean;
  onMutated(): Promise<void>;
}

const TRACK_FILTER_ITEMS = [
  { label: "All Tracks", value: "ALL" },
  { label: "General Track", value: "GENERAL" },
  { label: "Theme Track", value: "THEME" },
];

const STATUS_FILTER_ITEMS = [
  { label: "All Statuses", value: "ALL" },
  { label: "Prioritized", value: "PRIORITIZED" },
  { label: "Flagged", value: "FLAGGED" },
  { label: "In Progress", value: "LOCKED" },
  { label: "Absent / Not Checked In", value: "ABSENT" },
  { label: "Disqualified", value: "DISQUALIFIED" },
  { label: "Ready for Judges", value: "AVAILABLE" },
];

const DISQUALIFIED_BADGE = <Badge variant="destructive">Disqualified</Badge>;
const ABSENT_BADGE = <Badge variant="secondary">Absent</Badge>;
const READY_BADGE = <Badge variant="outline">Ready</Badge>;
const DASH_SPAN = <span className="text-xs text-muted-foreground">—</span>;

export function ProjectsModerationTab({
  projects,
  challenges,
  canManage,
  canDisqualify,
  onMutated,
}: ProjectsModerationTabProps) {
  const [search, setSearch] = useState("");
  const [trackFilter, setTrackFilter] = useState("ALL");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(
    null,
  );
  const [selectedRowIds, setSelectedRowIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [autoAssignConfirmOpen, setAutoAssignConfirmOpen] = useState(false);
  const [batchDisqualifyOpen, setBatchDisqualifyOpen] = useState(false);
  const [batchDisqualifyReason, setBatchDisqualifyReason] = useState("");
  const [disqualifyTarget, setDisqualifyTarget] =
    useState<JudgingProjectRow | null>(null);
  const [disqualifyReason, setDisqualifyReason] = useState("");
  const [draftLocation, setDraftLocation] = useState("");
  const [draftPriorityMode, setDraftPriorityMode] = useState<
    "NONE" | "PERMANENT" | "LIMITED"
  >("NONE");
  const [draftPriorityVisits, setDraftPriorityVisits] = useState("2");
  const reasonId = useId();
  const batchReasonId = useId();
  const locationInputId = useId();
  const visitLimitInputId = useId();

  const deferredSearch = useDeferredValue(search);

  const challengeNameById = useMemo(
    () => new Map(challenges.map((c) => [c.id, c.name])),
    [challenges],
  );
  const projectById = useMemo(
    () => new Map(projects.map((p) => [p.id, p])),
    [projects],
  );
  const selectedProject = selectedProjectId
    ? (projectById.get(selectedProjectId) ?? null)
    : null;

  useEffect(() => {
    if (!selectedProject) {
      return;
    }
    setDraftLocation(selectedProject.location ?? "");
    if (!selectedProject.isPrioritized) {
      setDraftPriorityMode("NONE");
      setDraftPriorityVisits("2");
    } else if (selectedProject.priorityVisitsRemaining === null) {
      setDraftPriorityMode("PERMANENT");
      setDraftPriorityVisits("2");
    } else {
      setDraftPriorityMode("LIMITED");
      setDraftPriorityVisits(String(selectedProject.priorityVisitsRemaining));
    }
  }, [selectedProject]);

  const filteredProjects = useMemo(() => {
    const normalizedSearch = deferredSearch.trim().toLowerCase();
    return projects.filter((project) => {
      if (trackFilter !== "ALL" && project.track !== trackFilter) {
        return false;
      }
      if (statusFilter === "PRIORITIZED" && !project.isPrioritized) {
        return false;
      }
      if (statusFilter === "FLAGGED" && project.flags.length === 0) {
        return false;
      }
      if (statusFilter === "LOCKED" && project.currentJudgeId === null) {
        return false;
      }
      if (statusFilter === "ABSENT" && !project.isAbsent) {
        return false;
      }
      if (statusFilter === "DISQUALIFIED" && !project.isDisqualified) {
        return false;
      }
      if (
        statusFilter === "AVAILABLE" &&
        (project.isDisqualified ||
          project.isAbsent ||
          project.currentJudgeId !== null)
      ) {
        return false;
      }
      if (normalizedSearch.length === 0) {
        return true;
      }
      return (
        project.name.toLowerCase().includes(normalizedSearch) ||
        (project.location?.toLowerCase().includes(normalizedSearch) ?? false) ||
        (project.currentJudgeName?.toLowerCase().includes(normalizedSearch) ??
          false) ||
        (project.disqualificationReason
          ?.toLowerCase()
          .includes(normalizedSearch) ??
          false)
      );
    });
  }, [projects, trackFilter, statusFilter, deferredSearch]);

  const allVisibleSelected =
    filteredProjects.length > 0 &&
    filteredProjects.every((p) => selectedRowIds.has(p.id));

  function toggleRowSelection(projectId: string) {
    setSelectedRowIds((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) {
        next.delete(projectId);
      } else {
        next.add(projectId);
      }
      return next;
    });
  }

  function toggleSelectAllVisible() {
    setSelectedRowIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const p of filteredProjects) {
          next.delete(p.id);
        }
      } else {
        for (const p of filteredProjects) {
          next.add(p.id);
        }
      }
      return next;
    });
  }

  async function handleSaveLocation(project: JudgingProjectRow) {
    setBusyKey(`location-${project.id}`);
    try {
      const trimmed = draftLocation.trim();
      const result = await updateProjectLocation({
        projectId: project.id,
        location: trimmed.length > 0 ? trimmed : null,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(`Updated table location for ${project.name}.`);
      await onMutated();
    } catch {
      toast.error("Failed to update table location.");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSavePriority(project: JudgingProjectRow) {
    setBusyKey(`priority-${project.id}`);
    try {
      const parsedLimit = Number.parseInt(draftPriorityVisits, 10);
      if (
        draftPriorityMode === "LIMITED" &&
        (!Number.isInteger(parsedLimit) || parsedLimit < 1)
      ) {
        toast.error("Enter a visit limit of at least 1.");
        return;
      }
      const result = await setProjectPriority({
        projectId: project.id,
        mode: draftPriorityMode,
        visitLimit: draftPriorityMode === "LIMITED" ? parsedLimit : null,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(`Updated priority for ${project.name}.`);
      await onMutated();
    } catch {
      toast.error("Failed to update project priority.");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleAutoAssignTables() {
    setBusyKey("auto-assign-tables");
    try {
      const result = await autoAssignProjectTables();
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(
        `Auto-assigned table locations for ${result.count} projects.`,
      );
      setAutoAssignConfirmOpen(false);
      await onMutated();
    } catch {
      toast.error("Failed to auto-assign table locations.");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleBatchDisqualify() {
    if (selectedRowIds.size === 0) {
      return;
    }
    setBusyKey("batch-disqualify");
    try {
      const trimmedReason = batchDisqualifyReason.trim();
      const result = await batchDisqualifyProjects({
        projectIds: Array.from(selectedRowIds),
        reason: trimmedReason.length > 0 ? trimmedReason : undefined,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(`Disqualified ${result.count} project(s).`);
      setBatchDisqualifyOpen(false);
      setBatchDisqualifyReason("");
      setSelectedRowIds(new Set());
      await onMutated();
    } catch {
      toast.error("Failed to disqualify selected projects.");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleBatchClearFlags() {
    if (selectedRowIds.size === 0) {
      return;
    }
    setBusyKey("batch-clear-flags");
    try {
      const projectIds = Array.from(selectedRowIds);
      const result = await batchClearProjectFlags({
        projectIds,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(
        `Cleared ${result.count} flag(s) across ${projectIds.length} project(s).`,
      );
      setSelectedRowIds(new Set());
      await onMutated();
    } catch {
      toast.error("Failed to clear flags on selected projects.");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleClearFlag(flagId: string) {
    setBusyKey(`clear-flag-${flagId}`);
    try {
      const result = await clearProjectFlag({ flagId });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success("Flag cleared.");
      await onMutated();
    } catch {
      toast.error("Failed to clear flag.");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleClearAllFlags(project: JudgingProjectRow) {
    setBusyKey(`clear-all-flags-${project.id}`);
    try {
      const result = await clearAllProjectFlags({ projectId: project.id });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(`Cleared all flags for ${project.name}.`);
      await onMutated();
    } catch {
      toast.error("Failed to clear flags.");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleUnlock(project: JudgingProjectRow) {
    setBusyKey(`unlock-${project.id}`);
    try {
      const result = await adminUnlockProject({ projectId: project.id });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(`Released table lock for ${project.name}.`);
      await onMutated();
    } catch {
      toast.error("Failed to release table lock.");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleClearAbsent(project: JudgingProjectRow) {
    setBusyKey(`absent-${project.id}`);
    try {
      const result = await clearProjectAbsent({ projectId: project.id });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(`Marked ${project.name} as present.`);
      await onMutated();
    } catch {
      toast.error("Failed to mark project as present.");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRequalify(project: JudgingProjectRow) {
    setBusyKey(`requalify-${project.id}`);
    try {
      const result = await requalifyProject({ projectId: project.id });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(`Requalified ${project.name}.`);
      await onMutated();
    } catch {
      toast.error("Failed to requalify project.");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleConfirmDisqualify() {
    if (!disqualifyTarget) {
      return;
    }
    setBusyKey(`disqualify-${disqualifyTarget.id}`);
    try {
      const trimmedReason = disqualifyReason.trim();
      const result = await disqualifyProject({
        projectId: disqualifyTarget.id,
        reason: trimmedReason.length > 0 ? trimmedReason : undefined,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(`Disqualified ${disqualifyTarget.name}.`);
      setDisqualifyTarget(null);
      setDisqualifyReason("");
      await onMutated();
    } catch {
      toast.error("Failed to disqualify project.");
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-col gap-1">
              <CardTitle className="flex items-center gap-2">
                <FolderKanbanIcon className="size-5 text-muted-foreground" />
                Projects & Table Overrides ({filteredProjects.length})
              </CardTitle>
              <CardDescription>
                Click any project to view full details, clear judge flags,
                release table locks, mark absent teams present, or disqualify
                and restore projects.
              </CardDescription>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="relative">
                <SearchIcon className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search project, table, judge..."
                  className="w-full pl-8 sm:w-56"
                />
              </div>
              <Select
                items={TRACK_FILTER_ITEMS}
                value={trackFilter}
                onValueChange={(value) => {
                  if (value) {
                    setTrackFilter(value);
                  }
                }}>
                <SelectTrigger className="w-full sm:w-40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {TRACK_FILTER_ITEMS.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <Select
                items={STATUS_FILTER_ITEMS}
                value={statusFilter}
                onValueChange={(value) => {
                  if (value) {
                    setStatusFilter(value);
                  }
                }}>
                <SelectTrigger className="w-full sm:w-52">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {STATUS_FILTER_ITEMS.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <Button
                variant="outline"
                disabled={!canManage || busyKey !== null}
                onClick={() => setAutoAssignConfirmOpen(true)}>
                <MapPinIcon data-icon="inline-start" />
                Auto-Assign Tables
              </Button>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="destructive"
                size="sm"
                disabled={
                  !canDisqualify ||
                  selectedRowIds.size === 0 ||
                  busyKey !== null
                }
                onClick={() => {
                  setBatchDisqualifyReason("");
                  setBatchDisqualifyOpen(true);
                }}>
                <BanIcon data-icon="inline-start" />
                Disqualify
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={
                  !canManage || selectedRowIds.size === 0 || busyKey !== null
                }
                onClick={handleBatchClearFlags}>
                {busyKey === "batch-clear-flags" ? (
                  <Spinner data-icon="inline-start" />
                ) : (
                  <XIcon data-icon="inline-start" />
                )}
                Clear All Flags
              </Button>
            </div>
            <span className="text-xs text-muted-foreground tabular-nums">
              {selectedRowIds.size} selected
            </span>
          </div>
        </CardHeader>
        <CardContent>
          {filteredProjects.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              No projects match the current filters.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10">
                    <Checkbox
                      aria-label="Select all visible projects"
                      checked={allVisibleSelected}
                      onCheckedChange={toggleSelectAllVisible}
                    />
                  </TableHead>
                  <TableHead>Table</TableHead>
                  <TableHead>Project</TableHead>
                  <TableHead>Track</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Flags</TableHead>
                  <TableHead className="text-right">Reviews</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredProjects.map((project) => (
                  <TableRow
                    key={project.id}
                    className="cursor-pointer [content-visibility:auto] [contain-intrinsic-size:auto_56px]"
                    onClick={() => setSelectedProjectId(project.id)}>
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <Checkbox
                        aria-label={`Select ${project.name}`}
                        checked={selectedRowIds.has(project.id)}
                        onCheckedChange={() => toggleRowSelection(project.id)}
                      />
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {project.location ?? "TBD"}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col">
                        <span className="font-medium">{project.name}</span>
                        {project.disqualificationReason ? (
                          <span className="text-xs text-destructive">
                            Reason: {project.disqualificationReason}
                          </span>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline">
                        {project.track
                          ? TRACK_LABELS[project.track]
                          : "Unassigned"}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1">
                        {project.isPrioritized ? (
                          <Badge variant="default">
                            <StarIcon data-icon="inline-start" />
                            Prioritized (
                            {project.priorityVisitsRemaining === null
                              ? "∞"
                              : `${project.priorityVisitsRemaining} left`}
                            )
                          </Badge>
                        ) : null}
                        {project.isDisqualified ? DISQUALIFIED_BADGE : null}
                        {project.isAbsent ? ABSENT_BADGE : null}
                        {project.currentJudgeId ? (
                          <Badge variant="default">
                            With {project.currentJudgeName} (ends{" "}
                            {project.judgeLockExpiresAt
                              ? format(
                                  new Date(project.judgeLockExpiresAt),
                                  "pp",
                                )
                              : "—"}
                            )
                          </Badge>
                        ) : null}
                        {!(
                          project.isDisqualified ||
                          project.isAbsent ||
                          project.currentJudgeId
                        )
                          ? READY_BADGE
                          : null}
                      </div>
                    </TableCell>
                    <TableCell>
                      {project.flags.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1">
                          {Array.from(
                            new Set(project.flags.map((f) => f.type)),
                          ).map((flagType) => (
                            <Badge key={flagType} variant="destructive">
                              <FlagIcon data-icon="inline-start" />
                              {PROJECT_FLAG_LABELS[flagType]}
                            </Badge>
                          ))}
                        </div>
                      ) : (
                        DASH_SPAN
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {project.completedViews}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={selectedProject !== null}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedProjectId(null);
          }
        }}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          {selectedProject ? (
            <>
              <DialogHeader>
                <div className="flex flex-wrap items-center gap-2">
                  <DialogTitle>{selectedProject.name}</DialogTitle>
                  <Badge variant="outline">
                    {selectedProject.track
                      ? TRACK_LABELS[selectedProject.track]
                      : "Unassigned"}
                  </Badge>
                  {selectedProject.isDisqualified ? (
                    <Badge variant="destructive">Disqualified</Badge>
                  ) : null}
                  {selectedProject.isAbsent ? (
                    <Badge variant="secondary">Absent</Badge>
                  ) : null}
                  {!(
                    selectedProject.isDisqualified ||
                    selectedProject.isAbsent ||
                    selectedProject.currentJudgeId
                  ) ? (
                    <Badge variant="outline">Ready</Badge>
                  ) : null}
                </div>
                <DialogDescription>
                  Table {selectedProject.location ?? "TBD"}
                  {selectedProject.teamName
                    ? ` · Team ${selectedProject.teamName}`
                    : ""}
                </DialogDescription>
              </DialogHeader>

              <div className="flex flex-col gap-4 text-sm">
                <div className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-muted-foreground">
                    Description
                  </span>
                  <p className="whitespace-pre-wrap rounded-md border bg-muted/30 p-3">
                    {selectedProject.description}
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-1">
                    <span className="text-xs font-medium text-muted-foreground">
                      Repository URL
                    </span>
                    {selectedProject.repoURL ? (
                      <a
                        href={selectedProject.repoURL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 break-all text-primary underline underline-offset-4">
                        {selectedProject.repoURL}
                        <ExternalLinkIcon className="size-3.5 shrink-0" />
                      </a>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </div>

                  <div className="flex flex-col gap-1">
                    <span className="text-xs font-medium text-muted-foreground">
                      Creator
                    </span>
                    <span>
                      {selectedProject.creatorName ?? "—"}
                      {selectedProject.creatorEmail ? (
                        <span className="block text-xs text-muted-foreground">
                          {selectedProject.creatorEmail}
                        </span>
                      ) : null}
                    </span>
                  </div>

                  <div className="flex flex-col gap-1">
                    <span className="text-xs font-medium text-muted-foreground">
                      Judging Activity
                    </span>
                    <span className="tabular-nums">
                      {selectedProject.completedViews} completed reviews ·{" "}
                      {selectedProject.flags.length} active{" "}
                      {selectedProject.flags.length === 1 ? "flag" : "flags"}
                    </span>
                  </div>

                  <div className="flex flex-col gap-1">
                    <span className="text-xs font-medium text-muted-foreground">
                      Current Judge Lock
                    </span>
                    {selectedProject.currentJudgeId ? (
                      <span>
                        {selectedProject.currentJudgeName} (ends{" "}
                        {selectedProject.judgeLockExpiresAt
                          ? format(
                              new Date(selectedProject.judgeLockExpiresAt),
                              "pp",
                            )
                          : "—"}
                        )
                      </span>
                    ) : (
                      <span className="text-muted-foreground">None</span>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 rounded-md border p-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-2">
                    <FieldLabel htmlFor={locationInputId}>
                      Table Location
                    </FieldLabel>
                    <div className="flex items-center gap-2">
                      <Input
                        id={locationInputId}
                        value={draftLocation}
                        onChange={(e) => setDraftLocation(e.target.value)}
                        placeholder="e.g. G-12"
                        disabled={!canManage || busyKey !== null}
                      />
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!canManage || busyKey !== null}
                        onClick={() => handleSaveLocation(selectedProject)}>
                        {busyKey === `location-${selectedProject.id}` ? (
                          <Spinner data-icon="inline-start" />
                        ) : null}
                        Save
                      </Button>
                    </div>
                  </div>

                  <div className="flex flex-col gap-2">
                    <FieldLabel>Project Priority</FieldLabel>
                    <div className="flex flex-wrap items-center gap-2">
                      <Select
                        items={PRIORITY_MODE_ITEMS}
                        disabled={!canManage || busyKey !== null}
                        value={draftPriorityMode}
                        onValueChange={(value) => {
                          if (value) {
                            setDraftPriorityMode(
                              value as "NONE" | "PERMANENT" | "LIMITED",
                            );
                          }
                        }}>
                        <SelectTrigger className="w-44">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            {PRIORITY_MODE_ITEMS.map((item) => (
                              <SelectItem key={item.value} value={item.value}>
                                {item.label}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                      {draftPriorityMode === "LIMITED" ? (
                        <Input
                          id={visitLimitInputId}
                          type="number"
                          min={1}
                          max={50}
                          value={draftPriorityVisits}
                          onChange={(e) =>
                            setDraftPriorityVisits(e.target.value)
                          }
                          className="w-20"
                          aria-label="Priority visit limit"
                          disabled={!canManage || busyKey !== null}
                        />
                      ) : null}
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!canManage || busyKey !== null}
                        onClick={() => handleSavePriority(selectedProject)}>
                        {busyKey === `priority-${selectedProject.id}` ? (
                          <Spinner data-icon="inline-start" />
                        ) : null}
                        Save
                      </Button>
                    </div>
                  </div>
                </div>

                {selectedProject.flags.length > 0 ? (
                  <div className="flex flex-col gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 text-xs font-medium text-destructive">
                        <FlagIcon className="size-3.5" />
                        Judge Flags ({selectedProject.flags.length})
                      </span>
                      {selectedProject.flags.length > 1 ? (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={!canManage || busyKey !== null}
                          onClick={() => handleClearAllFlags(selectedProject)}>
                          {busyKey ===
                          `clear-all-flags-${selectedProject.id}` ? (
                            <Spinner data-icon="inline-start" />
                          ) : (
                            <XIcon data-icon="inline-start" />
                          )}
                          Clear All Flags
                        </Button>
                      ) : null}
                    </div>
                    <div className="flex flex-col gap-2">
                      {selectedProject.flags.map((flag) => (
                        <div
                          key={flag.id}
                          className="flex flex-wrap items-start justify-between gap-2 rounded-md border bg-background p-2.5">
                          <div className="flex flex-col gap-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge variant="destructive">
                                {PROJECT_FLAG_LABELS[flag.type]}
                              </Badge>
                              <span className="text-xs font-medium">
                                {flag.judgeName}
                              </span>
                              <span className="text-xs text-muted-foreground">
                                · {format(new Date(flag.createdAt), "p")}
                              </span>
                            </div>
                            {flag.reason ? (
                              <p className="text-xs text-muted-foreground">
                                {flag.reason}
                              </p>
                            ) : null}
                          </div>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={!canManage || busyKey !== null}
                            onClick={() => handleClearFlag(flag.id)}>
                            {busyKey === `clear-flag-${flag.id}` ? (
                              <Spinner data-icon="inline-start" />
                            ) : (
                              <XIcon data-icon="inline-start" />
                            )}
                            Clear Flag
                          </Button>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {selectedProject.disqualificationReason ? (
                  <div className="flex flex-col gap-1 rounded-md border border-destructive/40 bg-destructive/5 p-3">
                    <span className="text-xs font-medium text-destructive">
                      Disqualification Reason
                    </span>
                    <p className="text-destructive">
                      {selectedProject.disqualificationReason}
                    </p>
                  </div>
                ) : null}

                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-muted-foreground">
                    Entered Challenges ({selectedProject.challengeIds.length})
                  </span>
                  {selectedProject.challengeIds.length === 0 ? (
                    <span className="text-muted-foreground">
                      No challenges entered.
                    </span>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {selectedProject.challengeIds.map((challengeId) => (
                        <Badge key={challengeId} variant="secondary">
                          {challengeNameById.get(challengeId) ?? challengeId}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-2 border-t pt-3 text-xs text-muted-foreground sm:grid-cols-2">
                  <span>
                    Project ID:{" "}
                    <span className="font-mono">{selectedProject.id}</span>
                  </span>
                  <span>
                    Updated:{" "}
                    {format(new Date(selectedProject.updatedAt), "PPp")}
                  </span>
                </div>
              </div>

              <DialogFooter className="flex-wrap gap-2">
                {selectedProject.currentJudgeId ? (
                  <Button
                    variant="outline"
                    disabled={!canManage || busyKey !== null}
                    onClick={() => handleUnlock(selectedProject)}>
                    {busyKey === `unlock-${selectedProject.id}` ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <LockOpenIcon data-icon="inline-start" />
                    )}
                    Release Table
                  </Button>
                ) : null}

                {selectedProject.isAbsent ? (
                  <Button
                    variant="outline"
                    disabled={!canManage || busyKey !== null}
                    onClick={() => handleClearAbsent(selectedProject)}>
                    {busyKey === `absent-${selectedProject.id}` ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <UserCheckIcon data-icon="inline-start" />
                    )}
                    Mark Present
                  </Button>
                ) : null}

                {selectedProject.isDisqualified ? (
                  <Button
                    variant="secondary"
                    disabled={!canDisqualify || busyKey !== null}
                    onClick={() => handleRequalify(selectedProject)}>
                    {busyKey === `requalify-${selectedProject.id}` ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <RotateCcwIcon data-icon="inline-start" />
                    )}
                    Restore
                  </Button>
                ) : (
                  <Button
                    variant="destructive"
                    disabled={!canDisqualify || busyKey !== null}
                    onClick={() => {
                      setDisqualifyTarget(selectedProject);
                      setDisqualifyReason("");
                    }}>
                    <BanIcon data-icon="inline-start" />
                    Disqualify
                  </Button>
                )}

                <Button
                  variant="outline"
                  onClick={() => setSelectedProjectId(null)}>
                  Close
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog
        open={disqualifyTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDisqualifyTarget(null);
            setDisqualifyReason("");
          }
        }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Disqualify {disqualifyTarget?.name}?</DialogTitle>
            <DialogDescription>
              This removes the project from judging queues and rankings, and
              releases any judge currently assigned to its table.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={reasonId}>Reason (optional)</FieldLabel>
              <Textarea
                id={reasonId}
                value={disqualifyReason}
                onChange={(e) => setDisqualifyReason(e.target.value)}
                placeholder="Enter rule violation or organizer note..."
                rows={3}
                maxLength={500}
              />
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busyKey !== null}
              onClick={() => {
                setDisqualifyTarget(null);
                setDisqualifyReason("");
              }}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busyKey !== null}
              onClick={handleConfirmDisqualify}>
              {busyKey !== null ? <Spinner data-icon="inline-start" /> : null}
              Confirm Disqualification
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={batchDisqualifyOpen}
        onOpenChange={(open) => {
          setBatchDisqualifyOpen(open);
          if (!open) {
            setBatchDisqualifyReason("");
          }
        }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Disqualify {selectedRowIds.size} Selected Project
              {selectedRowIds.size === 1 ? "" : "s"}?
            </DialogTitle>
            <DialogDescription>
              This removes all selected projects from judging queues and
              rankings, and releases any active table locks.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={batchReasonId}>Reason (optional)</FieldLabel>
              <Textarea
                id={batchReasonId}
                value={batchDisqualifyReason}
                onChange={(e) => setBatchDisqualifyReason(e.target.value)}
                placeholder="Enter rule violation or organizer note..."
                rows={3}
                maxLength={500}
              />
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busyKey !== null}
              onClick={() => setBatchDisqualifyOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busyKey !== null}
              onClick={handleBatchDisqualify}>
              {busyKey === "batch-disqualify" ? (
                <Spinner data-icon="inline-start" />
              ) : null}
              Disqualify Selected
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={autoAssignConfirmOpen}
        onOpenChange={setAutoAssignConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Auto-Assign All Table Locations?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This will override every project&apos;s current table location
              with sequential track-prefixed tables (e.g., G-1, T-1).
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busyKey !== null}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={busyKey !== null}
              onClick={(event) => {
                event.preventDefault();
                handleAutoAssignTables();
              }}>
              {busyKey === "auto-assign-tables" ? (
                <Spinner data-icon="inline-start" />
              ) : null}
              Override &amp; Assign Tables
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
