"use client";

import {
  AlertTriangleIcon,
  CrownIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
  UserCogIcon,
  UsersIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import {
  assignPanelToChallenge,
  assignPanelToTrack,
  createJudgingPanel,
  updateJudgingPanelMembers,
} from "@/app/actions/judging/admin/panels";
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
import type { EventTrack } from "@/db/schema";
import {
  type JudgingChallengeOption,
  type JudgingPanelCandidate,
  type JudgingPanelRow,
  TRACK_LABELS,
} from "@/types/components/admin/judgingAdmin";

interface FinalsPanelsTabProps {
  panels: JudgingPanelRow[];
  candidates: JudgingPanelCandidate[];
  challenges: JudgingChallengeOption[];
  canManage: boolean;
  onMutated(): Promise<void>;
}

const UNASSIGNED_VALUE = "UNASSIGNED";

function getPanelAssignmentValue(panel: JudgingPanelRow): string {
  if (panel.panelType === "GENERAL") {
    return "TRACK:GENERAL";
  }
  if (panel.panelType === "THEME") {
    return "TRACK:THEME";
  }
  if (panel.panelType === "CHALLENGE" && panel.panelChallenge) {
    return `CHALLENGE:${panel.panelChallenge.id}`;
  }
  return UNASSIGNED_VALUE;
}

function getPanelAssignmentLabel(panel: JudgingPanelRow): string {
  if (panel.panelType === "GENERAL") {
    return TRACK_LABELS.GENERAL;
  }
  if (panel.panelType === "THEME") {
    return TRACK_LABELS.THEME;
  }
  if (panel.panelType === "CHALLENGE" && panel.panelChallenge) {
    return `Challenge: ${panel.panelChallenge.name}`;
  }
  return "Unassigned";
}

export function FinalsPanelsTab({
  panels,
  candidates,
  challenges,
  canManage,
  onMutated,
}: FinalsPanelsTabProps) {
  const [createOpen, setCreateOpen] = useState(false);
  const [memberSearch, setMemberSearch] = useState("");
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [initialAssignment, setInitialAssignment] = useState(UNASSIGNED_VALUE);
  const [creating, setCreating] = useState(false);
  const [assigningPanelId, setAssigningPanelId] = useState<string | null>(null);
  const [draftAssignments, setDraftAssignments] = useState<
    Record<string, string>
  >({});
  const [managingPanelId, setManagingPanelId] = useState<string | null>(null);
  const [manageMemberSearch, setManageMemberSearch] = useState("");
  const [updatingMembers, setUpdatingMembers] = useState(false);
  const [pendingMultiPanelAdd, setPendingMultiPanelAdd] = useState<{
    panelId: string;
    candidate: JudgingPanelCandidate;
    existingPanelLabels: string[];
  } | null>(null);

  const panelLabelsByUserId = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const panel of panels) {
      const label = getPanelAssignmentLabel(panel);
      for (const member of panel.members) {
        const list = map.get(member.id) ?? [];
        list.push(label);
        map.set(member.id, list);
      }
    }
    return map;
  }, [panels]);

  const selectedMultiPanelMembers = useMemo(() => {
    return selectedUserIds
      .map((id) => {
        const existingPanels = panelLabelsByUserId.get(id) ?? [];
        if (existingPanels.length === 0) {
          return null;
        }
        const candidate = candidates.find((c) => c.id === id);
        return {
          id,
          name: candidate?.name ?? "Judge",
          existingPanels,
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  }, [selectedUserIds, panelLabelsByUserId, candidates]);

  const allAssignmentItems = [
    { label: "Track: General", value: "TRACK:GENERAL" },
    { label: "Track: Theme", value: "TRACK:THEME" },
    ...challenges.map((challenge) => ({
      label: `Challenge: ${challenge.name}`,
      value: `CHALLENGE:${challenge.id}`,
    })),
  ];

  const takenAssignments = new Set(
    panels
      .map(getPanelAssignmentValue)
      .filter((value) => value !== UNASSIGNED_VALUE),
  );

  const availableCreateAssignments = allAssignmentItems.filter(
    (item) => !takenAssignments.has(item.value),
  );

  const managingPanel = managingPanelId
    ? (panels.find((p) => p.id === managingPanelId) ?? null)
    : null;

  function openCreateDialog() {
    setInitialAssignment(
      availableCreateAssignments[0]?.value ?? UNASSIGNED_VALUE,
    );
    setSelectedUserIds([]);
    setMemberSearch("");
    setCreateOpen(true);
  }

  async function savePanelMembers(
    panelId: string,
    nextUserIds: string[],
    successMessage: string,
  ) {
    setUpdatingMembers(true);
    try {
      const result = await updateJudgingPanelMembers({
        panelId,
        panelUserIds: nextUserIds,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(successMessage);
      await onMutated();
    } catch {
      toast.error("Failed to update panel members.");
    } finally {
      setUpdatingMembers(false);
    }
  }

  const normalizedSearch = memberSearch.trim().toLowerCase();
  const filteredCandidates = candidates.filter((candidate) => {
    if (normalizedSearch.length === 0) {
      return true;
    }
    const haystack =
      `${candidate.name} ${candidate.email} ${candidate.role ?? ""}`.toLowerCase();
    return haystack.includes(normalizedSearch);
  });

  function toggleMember(userId: string) {
    setSelectedUserIds((prev) =>
      prev.includes(userId)
        ? prev.filter((id) => id !== userId)
        : [...prev, userId],
    );
  }

  async function handleCreatePanel() {
    if (initialAssignment === UNASSIGNED_VALUE) {
      toast.error("Select a track or challenge for this panel.");
      return;
    }
    if (selectedUserIds.length === 0) {
      toast.error("Select at least one panel member.");
      return;
    }

    setCreating(true);
    try {
      let track: EventTrack | undefined;
      let challengeId: string | undefined;

      if (initialAssignment === "TRACK:GENERAL") {
        track = "GENERAL";
      } else if (initialAssignment === "TRACK:THEME") {
        track = "THEME";
      } else if (initialAssignment.startsWith("CHALLENGE:")) {
        challengeId = initialAssignment.slice("CHALLENGE:".length);
      }

      const result = await createJudgingPanel({
        panelUserIds: selectedUserIds,
        track,
        challengeId,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }

      toast.success("Finals panel created.");
      setCreateOpen(false);
      setSelectedUserIds([]);
      setInitialAssignment(UNASSIGNED_VALUE);
      setMemberSearch("");
      await onMutated();
    } catch {
      toast.error("Failed to create finals panel.");
    } finally {
      setCreating(false);
    }
  }

  async function handleSaveAssignment(panel: JudgingPanelRow) {
    const target = draftAssignments[panel.id] ?? getPanelAssignmentValue(panel);
    if (target === UNASSIGNED_VALUE) {
      toast.error("Select a track or challenge to assign this panel.");
      return;
    }

    setAssigningPanelId(panel.id);
    try {
      const result = target.startsWith("TRACK:")
        ? await assignPanelToTrack({
            panelId: panel.id,
            track: target.slice("TRACK:".length) as EventTrack,
          })
        : await assignPanelToChallenge({
            panelId: panel.id,
            challengeId: target.slice("CHALLENGE:".length),
          });

      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success("Panel assignment updated.");
      await onMutated();
    } catch {
      toast.error("Failed to update panel assignment.");
    } finally {
      setAssigningPanelId(null);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <UsersIcon className="size-5 text-muted-foreground" />
            Finals Panels ({panels.length})
          </h2>
          <p className="text-sm text-muted-foreground">
            Group judges into panels to evaluate finalists. Each track or
            hackathon challenge can have one assigned panel.
          </p>
        </div>
        <Button
          disabled={!canManage || availableCreateAssignments.length === 0}
          onClick={openCreateDialog}>
          <PlusIcon data-icon="inline-start" />
          {availableCreateAssignments.length === 0
            ? "All Panel Types Created"
            : "Create Panel"}
        </Button>
      </div>

      {panels.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
            <UsersIcon className="size-8 text-muted-foreground" />
            <div className="flex flex-col gap-1">
              <p className="font-medium">No finals panels created yet</p>
              <p className="text-sm text-muted-foreground">
                Create a panel of judges and assign it to a track or hackathon
                challenge for the Finals round.
              </p>
            </div>
            <Button
              variant="outline"
              disabled={!canManage || availableCreateAssignments.length === 0}
              onClick={openCreateDialog}>
              <PlusIcon data-icon="inline-start" />
              Create First Panel
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {panels.map((panel) => {
            const currentValue = getPanelAssignmentValue(panel);
            const selectedValue = draftAssignments[panel.id] ?? currentValue;
            const hasChanged = selectedValue !== currentValue;
            const isSaving = assigningPanelId === panel.id;
            const panelReassignItems = allAssignmentItems.filter(
              (item) =>
                item.value === currentValue ||
                !takenAssignments.has(item.value),
            );

            return (
              <Card key={panel.id}>
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle className="text-base">
                      {getPanelAssignmentLabel(panel)}
                    </CardTitle>
                    <Badge
                      variant={
                        panel.panelType !== null ? "default" : "secondary"
                      }>
                      {panel.members.length}{" "}
                      {panel.members.length === 1 ? "member" : "members"}
                    </Badge>
                  </div>
                  <CardDescription className="font-mono text-xs">
                    Panel ID: {panel.id}
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-4">
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-medium text-muted-foreground uppercase">
                        Members
                      </p>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!canManage}
                        onClick={() => {
                          setManageMemberSearch("");
                          setManagingPanelId(panel.id);
                        }}>
                        <UserCogIcon data-icon="inline-start" />
                        Manage Members
                      </Button>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {panel.members.map((member) => (
                        <Badge
                          key={member.id}
                          variant={member.isLeader ? "secondary" : "outline"}>
                          {member.isLeader ? (
                            <CrownIcon
                              data-icon="inline-start"
                              className="text-amber-500"
                            />
                          ) : null}
                          {member.name}
                        </Badge>
                      ))}
                    </div>
                  </div>

                  {panel.currentlyJudgingProject ? (
                    <div className="rounded-md border p-2.5 text-xs">
                      <span className="text-muted-foreground">
                        Currently reviewing:{" "}
                      </span>
                      <span className="font-medium">
                        {panel.currentlyJudgingProject.name}
                      </span>{" "}
                      (Table {panel.currentlyJudgingProject.location ?? "TBD"})
                    </div>
                  ) : null}

                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <Select
                      items={panelReassignItems}
                      disabled={!canManage || panelReassignItems.length <= 1}
                      value={
                        selectedValue === UNASSIGNED_VALUE
                          ? null
                          : selectedValue
                      }
                      onValueChange={(value) => {
                        if (value) {
                          setDraftAssignments((prev) => ({
                            ...prev,
                            [panel.id]: value,
                          }));
                        }
                      }}>
                      <SelectTrigger className="w-full sm:flex-1">
                        <SelectValue placeholder="Assign to track or challenge..." />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {panelReassignItems.map((item) => (
                            <SelectItem key={item.value} value={item.value}>
                              {item.label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                    <Button
                      variant="outline"
                      disabled={
                        !(canManage && hasChanged) ||
                        selectedValue === UNASSIGNED_VALUE ||
                        assigningPanelId !== null
                      }
                      onClick={() => handleSaveAssignment(panel)}>
                      {isSaving ? <Spinner data-icon="inline-start" /> : null}
                      Save Assignment
                    </Button>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open);
          if (!open) {
            setMemberSearch("");
          }
        }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Create Finals Panel</DialogTitle>
            <DialogDescription>
              Pick judges or staff members for this panel and optionally assign
              it to a track or hackathon challenge.
            </DialogDescription>
          </DialogHeader>

          <FieldGroup>
            <Field>
              <FieldLabel>Panel Assignment</FieldLabel>
              <Select
                items={availableCreateAssignments}
                value={
                  initialAssignment === UNASSIGNED_VALUE
                    ? null
                    : initialAssignment
                }
                onValueChange={(value) => {
                  if (value) {
                    setInitialAssignment(value);
                  }
                }}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Select track or challenge..." />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {availableCreateAssignments.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>

            <Field>
              <FieldLabel>
                Panel Members ({selectedUserIds.length} selected)
              </FieldLabel>
              <div className="relative">
                <SearchIcon className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
                <Input
                  value={memberSearch}
                  onChange={(e) => setMemberSearch(e.target.value)}
                  placeholder="Filter by name, email, or role..."
                  className="pl-8"
                />
              </div>
              <div className="max-h-60 overflow-y-auto rounded-md border p-2">
                {filteredCandidates.length === 0 ? (
                  <p className="py-4 text-center text-xs text-muted-foreground">
                    No matching users found.
                  </p>
                ) : (
                  <div className="flex flex-col gap-1">
                    {filteredCandidates.map((candidate) => {
                      const isChecked = selectedUserIds.includes(candidate.id);
                      const checkboxId = `panel-candidate-${candidate.id}`;
                      return (
                        <label
                          key={candidate.id}
                          htmlFor={checkboxId}
                          className="flex cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 hover:bg-muted/50">
                          <div className="flex items-center gap-2.5">
                            <Checkbox
                              id={checkboxId}
                              checked={isChecked}
                              onCheckedChange={() => toggleMember(candidate.id)}
                            />
                            <div className="flex flex-col">
                              <span className="text-sm font-medium">
                                {candidate.name}
                              </span>
                              <span className="text-xs text-muted-foreground">
                                {candidate.email}
                              </span>
                            </div>
                          </div>
                          <div className="flex items-center gap-1">
                            {(panelLabelsByUserId.get(candidate.id)?.length ??
                              0) > 0 ? (
                              <Badge
                                variant="outline"
                                className="text-amber-600 border-amber-500/40">
                                In{" "}
                                {panelLabelsByUserId.get(candidate.id)?.length}{" "}
                                {panelLabelsByUserId.get(candidate.id)
                                  ?.length === 1
                                  ? "panel"
                                  : "panels"}
                              </Badge>
                            ) : null}
                            {candidate.isJudge ? (
                              <Badge variant="secondary">Judge</Badge>
                            ) : null}
                            {candidate.track ? (
                              <Badge variant="outline">{candidate.track}</Badge>
                            ) : null}
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
              {selectedMultiPanelMembers.length > 0 ? (
                <Alert className="mt-2 border-amber-500/40 bg-amber-500/5">
                  <AlertTriangleIcon className="size-4 text-amber-600" />
                  <AlertTitle>Multi-Panel Assignment Warning</AlertTitle>
                  <AlertDescription>
                    {selectedMultiPanelMembers
                      .map((m) => `${m.name} (${m.existingPanels.join(", ")})`)
                      .join("; ")}{" "}
                    {selectedMultiPanelMembers.length === 1 ? "is" : "are"}{" "}
                    already part of another panel. Making a judge part of
                    multiple panels may slow down the rate at which finals can
                    progress.
                  </AlertDescription>
                </Alert>
              ) : null}
            </Field>
          </FieldGroup>

          <DialogFooter>
            <Button
              variant="outline"
              disabled={creating}
              onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={
                creating ||
                selectedUserIds.length === 0 ||
                initialAssignment === UNASSIGNED_VALUE
              }
              onClick={handleCreatePanel}>
              {creating ? <Spinner data-icon="inline-start" /> : null}
              Create Panel
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={managingPanel !== null}
        onOpenChange={(open) => {
          if (!open) {
            setManagingPanelId(null);
            setManageMemberSearch("");
          }
        }}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
          {managingPanel ? (
            <>
              <DialogHeader>
                <DialogTitle>
                  Manage Members · {getPanelAssignmentLabel(managingPanel)}
                </DialogTitle>
                <DialogDescription>
                  Add or remove panel members and choose the leading judge for
                  this finals panel.
                </DialogDescription>
              </DialogHeader>

              <div className="flex flex-col gap-5">
                <div className="flex flex-col gap-2">
                  <p className="text-xs font-medium text-muted-foreground uppercase">
                    Current Members ({managingPanel.members.length})
                  </p>
                  <div className="flex flex-col gap-2">
                    {managingPanel.members.map((member) => {
                      const currentIds = managingPanel.members.map((m) => m.id);
                      return (
                        <div
                          key={member.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2.5">
                          <div className="flex min-w-0 items-center gap-2">
                            {member.isLeader ? (
                              <CrownIcon className="size-4 shrink-0 text-amber-500" />
                            ) : null}
                            <div className="flex min-w-0 flex-col">
                              <span className="truncate text-sm font-medium">
                                {member.name}
                              </span>
                              {member.email ? (
                                <span className="truncate text-xs text-muted-foreground">
                                  {member.email}
                                </span>
                              ) : null}
                            </div>
                            {member.isLeader ? (
                              <Badge variant="secondary">Leader</Badge>
                            ) : null}
                          </div>
                          <div className="flex items-center gap-1.5">
                            {!member.isLeader ? (
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={!canManage || updatingMembers}
                                onClick={() => {
                                  const nextIds = [
                                    member.id,
                                    ...currentIds.filter(
                                      (id) => id !== member.id,
                                    ),
                                  ];
                                  savePanelMembers(
                                    managingPanel.id,
                                    nextIds,
                                    `Set ${member.name} as panel leader.`,
                                  );
                                }}>
                                <CrownIcon data-icon="inline-start" />
                                Set Leader
                              </Button>
                            ) : null}
                            <Button
                              variant="destructive"
                              size="sm"
                              disabled={
                                !canManage ||
                                updatingMembers ||
                                managingPanel.members.length <= 1
                              }
                              onClick={() => {
                                const nextIds = currentIds.filter(
                                  (id) => id !== member.id,
                                );
                                savePanelMembers(
                                  managingPanel.id,
                                  nextIds,
                                  `Removed ${member.name} from panel.`,
                                );
                              }}>
                              <Trash2Icon data-icon="inline-start" />
                              Remove
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-col gap-2">
                  <p className="text-xs font-medium text-muted-foreground uppercase">
                    Add Member
                  </p>
                  <div className="relative">
                    <SearchIcon className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
                    <Input
                      value={manageMemberSearch}
                      onChange={(e) => setManageMemberSearch(e.target.value)}
                      placeholder="Search users to add..."
                      className="pl-8"
                    />
                  </div>
                  <div className="max-h-52 overflow-y-auto rounded-md border p-2">
                    {(() => {
                      const existingIds = new Set(
                        managingPanel.members.map((m) => m.id),
                      );
                      const q = manageMemberSearch.trim().toLowerCase();
                      const addable = candidates.filter((c) => {
                        if (existingIds.has(c.id)) {
                          return false;
                        }
                        if (q.length === 0) {
                          return true;
                        }
                        return `${c.name} ${c.email} ${c.role ?? ""}`
                          .toLowerCase()
                          .includes(q);
                      });

                      if (addable.length === 0) {
                        return (
                          <p className="py-4 text-center text-xs text-muted-foreground">
                            No available users match your search.
                          </p>
                        );
                      }

                      return (
                        <div className="flex flex-col gap-1">
                          {addable.map((candidate) => {
                            const otherPanels =
                              panelLabelsByUserId.get(candidate.id) ?? [];
                            return (
                              <div
                                key={candidate.id}
                                className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 hover:bg-muted/50">
                                <div className="flex min-w-0 flex-col">
                                  <div className="flex items-center gap-1.5">
                                    <span className="truncate text-sm font-medium">
                                      {candidate.name}
                                    </span>
                                    {otherPanels.length > 0 ? (
                                      <Badge
                                        variant="outline"
                                        className="shrink-0 border-amber-500/40 text-[10px] text-amber-600">
                                        In {otherPanels.length}{" "}
                                        {otherPanels.length === 1
                                          ? "panel"
                                          : "panels"}
                                      </Badge>
                                    ) : null}
                                  </div>
                                  <span className="truncate text-xs text-muted-foreground">
                                    {candidate.email}
                                  </span>
                                </div>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  disabled={!canManage || updatingMembers}
                                  onClick={() => {
                                    if (otherPanels.length > 0) {
                                      setPendingMultiPanelAdd({
                                        panelId: managingPanel.id,
                                        candidate,
                                        existingPanelLabels: otherPanels,
                                      });
                                      return;
                                    }
                                    const nextIds = [
                                      ...managingPanel.members.map((m) => m.id),
                                      candidate.id,
                                    ];
                                    savePanelMembers(
                                      managingPanel.id,
                                      nextIds,
                                      `Added ${candidate.name} to panel.`,
                                    );
                                  }}>
                                  <PlusIcon data-icon="inline-start" />
                                  Add
                                </Button>
                              </div>
                            );
                          })}
                        </div>
                      );
                    })()}
                  </div>
                </div>
              </div>

              <DialogFooter>
                <Button
                  variant="outline"
                  onClick={() => {
                    setManagingPanelId(null);
                    setManageMemberSearch("");
                  }}>
                  Done
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog
        open={pendingMultiPanelAdd !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPendingMultiPanelAdd(null);
          }
        }}>
        <DialogContent>
          {pendingMultiPanelAdd && managingPanel ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <AlertTriangleIcon className="size-5 text-amber-600" />
                  Already Assigned to Another Panel
                </DialogTitle>
                <DialogDescription>
                  <strong>{pendingMultiPanelAdd.candidate.name}</strong> is
                  already a member of{" "}
                  <strong>
                    {pendingMultiPanelAdd.existingPanelLabels.join(", ")}
                  </strong>
                  . Making them part of multiple panels may slow down the rate
                  at which finals can progress.
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button
                  variant="outline"
                  disabled={updatingMembers}
                  onClick={() => setPendingMultiPanelAdd(null)}>
                  Cancel
                </Button>
                <Button
                  disabled={updatingMembers}
                  onClick={async () => {
                    const { panelId, candidate } = pendingMultiPanelAdd;
                    const nextIds = [
                      ...managingPanel.members.map((m) => m.id),
                      candidate.id,
                    ];
                    setPendingMultiPanelAdd(null);
                    await savePanelMembers(
                      panelId,
                      nextIds,
                      `Added ${candidate.name} to panel.`,
                    );
                  }}>
                  Add Anyway
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
