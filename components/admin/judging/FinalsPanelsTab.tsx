"use client";

import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  FastForwardIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react";
import { useDeferredValue, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  createJudgingPanel,
  forceAdvanceFinalsPanel,
  updateJudgingPanel,
} from "@/app/actions/judging/admin/panels";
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
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import type { EventTrack, JudgingPhase } from "@/db/schema";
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
  phase: JudgingPhase;
  canManage: boolean;
  onMutated(): Promise<void>;
}

const JUDGE_BADGE = <Badge variant="secondary">Judge</Badge>;

interface AssignmentOption {
  key: string;
  type: "TRACK" | "CHALLENGE";
  track: EventTrack | null;
  challengeId: string | null;
  label: string;
}

function getPanelAssignmentKeys(panel: JudgingPanelRow): string[] {
  return [
    ...panel.tracks.map((t) => `TRACK:${t}`),
    ...panel.challenges.map((c) => `CHALLENGE:${c.id}`),
  ];
}

export function FinalsPanelsTab({
  panels,
  candidates,
  challenges,
  phase,
  canManage,
  onMutated,
}: FinalsPanelsTabProps) {
  const isFinalsPhase = phase === "FINALS";

  // Create panel dialog state
  const [createOpen, setCreateOpen] = useState(false);
  const [createMemberSearch, setCreateMemberSearch] = useState("");
  const [createUserIds, setCreateUserIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [createAssignments, setCreateAssignments] = useState<Set<string>>(
    () => new Set(),
  );
  const [creating, setCreating] = useState(false);

  // Unified Edit Panel dialog state (assignments + members)
  const [editingPanelId, setEditingPanelId] = useState<string | null>(null);
  const [editAssignments, setEditAssignments] = useState<Set<string>>(
    () => new Set(),
  );
  const [editMemberIds, setEditMemberIds] = useState<string[]>([]);
  const [editMemberSearch, setEditMemberSearch] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  // Force next project confirmation state
  const [forceAdvancePanel, setForceAdvancePanel] =
    useState<JudgingPanelRow | null>(null);
  const [forcingAdvance, setForcingAdvance] = useState(false);

  const deferredCreateSearch = useDeferredValue(createMemberSearch);
  const deferredEditSearch = useDeferredValue(editMemberSearch);

  const candidateById = useMemo(
    () => new Map(candidates.map((c) => [c.id, c])),
    [candidates],
  );

  const panelById = useMemo(
    () => new Map(panels.map((p) => [p.id, p])),
    [panels],
  );

  const allAssignmentOptions = useMemo<AssignmentOption[]>(
    () => [
      {
        key: "TRACK:GENERAL",
        type: "TRACK",
        track: "GENERAL",
        challengeId: null,
        label: TRACK_LABELS.GENERAL,
      },
      {
        key: "TRACK:THEME",
        type: "TRACK",
        track: "THEME",
        challengeId: null,
        label: TRACK_LABELS.THEME,
      },
      ...challenges.map((challenge) => ({
        key: `CHALLENGE:${challenge.id}`,
        type: "CHALLENGE" as const,
        track: null,
        challengeId: challenge.id,
        label: `Challenge: ${challenge.name}`,
      })),
    ],
    [challenges],
  );

  // Map each assignment key -> owner panel { id, label }
  const assignmentOwnerByKey = useMemo(() => {
    const map = new Map<string, { panelId: string; panelLabel: string }>();
    for (const panel of panels) {
      for (const key of getPanelAssignmentKeys(panel)) {
        map.set(key, { panelId: panel.id, panelLabel: panel.label });
      }
    }
    return map;
  }, [panels]);

  const panelLabelsByUserId = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const panel of panels) {
      for (const member of panel.members) {
        const list = map.get(member.id);
        if (list) {
          list.push(panel.label);
        } else {
          map.set(member.id, [panel.label]);
        }
      }
    }
    return map;
  }, [panels]);

  const editingPanel = editingPanelId
    ? (panelById.get(editingPanelId) ?? null)
    : null;

  const filteredCreateCandidates = useMemo(() => {
    const q = deferredCreateSearch.trim().toLowerCase();
    if (q.length === 0) {
      return candidates;
    }
    return candidates.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q) ||
        (c.role?.toLowerCase().includes(q) ?? false),
    );
  }, [candidates, deferredCreateSearch]);

  const addableEditCandidates = useMemo(() => {
    if (!editingPanel) {
      return [];
    }
    const existingSet = new Set(editMemberIds);
    const q = deferredEditSearch.trim().toLowerCase();
    return candidates.filter((c) => {
      if (existingSet.has(c.id)) {
        return false;
      }
      if (q.length === 0) {
        return true;
      }
      return (
        c.name.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q) ||
        (c.role?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [editingPanel, editMemberIds, candidates, deferredEditSearch]);

  const createMultiPanelWarnings = useMemo(() => {
    const warnings: Array<{ id: string; name: string; panels: string[] }> = [];
    for (const id of createUserIds) {
      const existing = panelLabelsByUserId.get(id);
      if (existing && existing.length > 0) {
        warnings.push({
          id,
          name: candidateById.get(id)?.name ?? "Judge",
          panels: existing,
        });
      }
    }
    return warnings;
  }, [createUserIds, panelLabelsByUserId, candidateById]);

  function openCreateDialog() {
    setCreateUserIds(new Set());
    setCreateAssignments(new Set());
    setCreateMemberSearch("");
    setCreateOpen(true);
  }

  function openEditDialog(panel: JudgingPanelRow) {
    setEditingPanelId(panel.id);
    setEditAssignments(new Set(getPanelAssignmentKeys(panel)));
    setEditMemberIds(panel.members.map((m) => m.id));
    setEditMemberSearch("");
  }

  function toggleSetKey(
    setter: React.Dispatch<React.SetStateAction<Set<string>>>,
    key: string,
  ) {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }

  function splitAssignmentKeys(keys: Set<string>): {
    tracks: EventTrack[];
    challengeIds: string[];
  } {
    const tracks: EventTrack[] = [];
    const challengeIds: string[] = [];
    for (const key of keys) {
      if (key === "TRACK:GENERAL") {
        tracks.push("GENERAL");
      } else if (key === "TRACK:THEME") {
        tracks.push("THEME");
      } else if (key.startsWith("CHALLENGE:")) {
        challengeIds.push(key.slice("CHALLENGE:".length));
      }
    }
    return { tracks, challengeIds };
  }

  async function handleCreatePanel() {
    if (createUserIds.size === 0) {
      toast.error("Select at least one panel member.");
      return;
    }

    setCreating(true);
    try {
      const { tracks, challengeIds } = splitAssignmentKeys(createAssignments);
      const result = await createJudgingPanel({
        panelUserIds: Array.from(createUserIds),
        tracks,
        challengeIds,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }

      toast.success("Finals panel created.");
      setCreateOpen(false);
      await onMutated();
    } catch {
      toast.error("Failed to create finals panel.");
    } finally {
      setCreating(false);
    }
  }

  async function handleSaveEditPanel() {
    if (!editingPanel) {
      return;
    }
    if (editMemberIds.length === 0) {
      toast.error("A panel must have at least one member.");
      return;
    }

    setSavingEdit(true);
    try {
      const { tracks, challengeIds } = splitAssignmentKeys(editAssignments);
      const result = await updateJudgingPanel({
        panelId: editingPanel.id,
        panelUserIds: editMemberIds,
        tracks,
        challengeIds,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }

      toast.success("Finals panel updated.");
      setEditingPanelId(null);
      await onMutated();
    } catch {
      toast.error("Failed to update finals panel.");
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleConfirmForceAdvance() {
    if (!forceAdvancePanel) {
      return;
    }
    setForcingAdvance(true);
    try {
      const result = await forceAdvanceFinalsPanel({
        panelId: forceAdvancePanel.id,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(result.message);
      setForceAdvancePanel(null);
      await onMutated();
    } catch {
      toast.error("Failed to force advance panel.");
    } finally {
      setForcingAdvance(false);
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
            Group judges into panels to evaluate finalists. Each panel can hold
            multiple tracks or hackathon challenges, and each assignment can
            only belong to one panel at a time.
          </p>
        </div>
        <Button disabled={!canManage} onClick={openCreateDialog}>
          <PlusIcon data-icon="inline-start" />
          Create Panel
        </Button>
      </div>

      {panels.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
            <UsersIcon className="size-8 text-muted-foreground" />
            <div className="flex flex-col gap-1">
              <p className="font-medium">No finals panels created yet</p>
              <p className="text-sm text-muted-foreground">
                Create a panel of judges and assign one or more tracks or
                hackathon challenges for the Finals round.
              </p>
            </div>
            <Button
              variant="outline"
              disabled={!canManage}
              onClick={openCreateDialog}>
              <PlusIcon data-icon="inline-start" />
              Create First Panel
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {panels.map((panel) => {
            const assignmentCount =
              panel.tracks.length + panel.challenges.length;
            const readyCount = panel.members.filter((m) => m.isReady).length;

            return (
              <Card key={panel.id}>
                <CardHeader>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex flex-col gap-1">
                      <CardTitle className="text-base">{panel.label}</CardTitle>
                      <CardDescription className="font-mono text-xs">
                        Panel ID: {panel.id}
                      </CardDescription>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {isFinalsPhase ? (
                        <Badge variant="outline">
                          <CheckCircle2Icon data-icon="inline-start" />
                          {readyCount}/{panel.members.length} ready
                        </Badge>
                      ) : null}
                      <Badge
                        variant={assignmentCount > 0 ? "default" : "secondary"}>
                        {panel.members.length}{" "}
                        {panel.members.length === 1 ? "member" : "members"}
                      </Badge>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="flex flex-col gap-4">
                  <div className="flex flex-col gap-1.5">
                    <p className="text-xs font-medium text-muted-foreground uppercase">
                      Assignments ({assignmentCount})
                    </p>
                    {assignmentCount === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        Unassigned — edit this panel to add tracks or
                        challenges.
                      </p>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {panel.tracks.map((track) => (
                          <Badge key={`track-${track}`} variant="default">
                            {TRACK_LABELS[track]}
                          </Badge>
                        ))}
                        {panel.challenges.map((challenge) => (
                          <Badge
                            key={`challenge-${challenge.id}`}
                            variant="secondary">
                            {challenge.name}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <p className="text-xs font-medium text-muted-foreground uppercase">
                      Members
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {panel.members.map((member) => (
                        <Badge
                          key={member.id}
                          variant={
                            isFinalsPhase && member.isReady
                              ? "secondary"
                              : "outline"
                          }>
                          {isFinalsPhase && member.isReady ? (
                            <CheckCircle2Icon data-icon="inline-start" />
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

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!canManage}
                      onClick={() => openEditDialog(panel)}>
                      <PencilIcon data-icon="inline-start" />
                      Edit Panel
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={!(canManage && isFinalsPhase)}
                      onClick={() => setForceAdvancePanel(panel)}>
                      <FastForwardIcon data-icon="inline-start" />
                      Force Next Project
                    </Button>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Create Finals Panel Dialog */}
      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open);
          if (!open) {
            setCreateMemberSearch("");
          }
        }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Create Finals Panel</DialogTitle>
            <DialogDescription>
              Choose one or more assignments (optional) and pick panel members.
              All members have equal voting rights and must check off ready to
              advance together.
            </DialogDescription>
          </DialogHeader>

          <FieldGroup>
            <Field>
              <FieldLabel>
                Assignments ({createAssignments.size} selected)
              </FieldLabel>
              <div className="max-h-44 overflow-y-auto rounded-md border p-2">
                <div className="flex flex-col gap-1">
                  {allAssignmentOptions.map((opt) => {
                    const owner = assignmentOwnerByKey.get(opt.key);
                    const isChecked = createAssignments.has(opt.key);
                    const checkboxId = `create-assign-${opt.key}`;
                    return (
                      <label
                        key={opt.key}
                        htmlFor={checkboxId}
                        className={`flex items-center justify-between gap-2 rounded-md px-2 py-1.5 ${
                          owner
                            ? "cursor-not-allowed opacity-50"
                            : "cursor-pointer hover:bg-muted/50"
                        }`}>
                        <div className="flex items-center gap-2.5">
                          <Checkbox
                            id={checkboxId}
                            disabled={Boolean(owner)}
                            checked={isChecked}
                            onCheckedChange={() =>
                              toggleSetKey(setCreateAssignments, opt.key)
                            }
                          />
                          <span className="text-sm">{opt.label}</span>
                        </div>
                        {owner ? (
                          <span className="text-xs text-muted-foreground">
                            Assigned
                          </span>
                        ) : null}
                      </label>
                    );
                  })}
                </div>
              </div>
            </Field>

            <Field>
              <FieldLabel>
                Panel Members ({createUserIds.size} selected)
              </FieldLabel>
              <div className="relative">
                <SearchIcon className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
                <Input
                  value={createMemberSearch}
                  onChange={(e) => setCreateMemberSearch(e.target.value)}
                  placeholder="Filter by name, email, or role..."
                  className="pl-8"
                />
              </div>
              <div className="max-h-52 overflow-y-auto rounded-md border p-2">
                {filteredCreateCandidates.length === 0 ? (
                  <p className="py-4 text-center text-xs text-muted-foreground">
                    No matching users found.
                  </p>
                ) : (
                  <div className="flex flex-col gap-1">
                    {filteredCreateCandidates.map((candidate) => {
                      const isChecked = createUserIds.has(candidate.id);
                      const checkboxId = `create-member-${candidate.id}`;
                      const existingPanels = panelLabelsByUserId.get(
                        candidate.id,
                      );
                      return (
                        <label
                          key={candidate.id}
                          htmlFor={checkboxId}
                          className="flex cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 hover:bg-muted/50">
                          <div className="flex items-center gap-2.5">
                            <Checkbox
                              id={checkboxId}
                              checked={isChecked}
                              onCheckedChange={() =>
                                toggleSetKey(setCreateUserIds, candidate.id)
                              }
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
                          <div className="flex flex-wrap items-center justify-end gap-1">
                            {existingPanels && existingPanels.length > 0 ? (
                              <Badge variant="outline">
                                On {existingPanels.length}{" "}
                                {existingPanels.length === 1
                                  ? "panel"
                                  : "panels"}
                              </Badge>
                            ) : null}
                            {candidate.isJudge ? JUDGE_BADGE : null}
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
              {createMultiPanelWarnings.length > 0 ? (
                <Alert>
                  <AlertTriangleIcon className="size-4" />
                  <AlertTitle>Multiple Panel Membership</AlertTitle>
                  <AlertDescription>
                    {createMultiPanelWarnings
                      .map((w) => `${w.name} (${w.panels.join(", ")})`)
                      .join("; ")}{" "}
                    already belong to another finals panel.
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
              disabled={creating || createUserIds.size === 0}
              onClick={handleCreatePanel}>
              {creating ? <Spinner data-icon="inline-start" /> : null}
              Create Panel
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Unified Edit Panel Dialog (Assignments + Members) */}
      <Dialog
        open={editingPanel !== null}
        onOpenChange={(open) => {
          if (!open) {
            setEditingPanelId(null);
            setEditMemberSearch("");
          }
        }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Edit Finals Panel</DialogTitle>
            <DialogDescription>
              Update this panel&apos;s track/challenge assignments and members.
              Unchecking an assignment frees it to be assigned to another panel.
            </DialogDescription>
          </DialogHeader>

          {editingPanel ? (
            <FieldGroup>
              <Field>
                <div className="flex items-center justify-between gap-2">
                  <FieldLabel>
                    Assignments ({editAssignments.size} selected)
                  </FieldLabel>
                  {editAssignments.size > 0 ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setEditAssignments(new Set())}>
                      Clear All
                    </Button>
                  ) : null}
                </div>
                <div className="max-h-44 overflow-y-auto rounded-md border p-2">
                  <div className="flex flex-col gap-1">
                    {allAssignmentOptions.map((opt) => {
                      const owner = assignmentOwnerByKey.get(opt.key);
                      const isTakenByOther =
                        Boolean(owner) && owner?.panelId !== editingPanel.id;
                      const isChecked = editAssignments.has(opt.key);
                      const checkboxId = `edit-assign-${opt.key}`;
                      return (
                        <label
                          key={opt.key}
                          htmlFor={checkboxId}
                          className={`flex items-center justify-between gap-2 rounded-md px-2 py-1.5 ${
                            isTakenByOther
                              ? "cursor-not-allowed opacity-50"
                              : "cursor-pointer hover:bg-muted/50"
                          }`}>
                          <div className="flex items-center gap-2.5">
                            <Checkbox
                              id={checkboxId}
                              disabled={isTakenByOther}
                              checked={isChecked}
                              onCheckedChange={() =>
                                toggleSetKey(setEditAssignments, opt.key)
                              }
                            />
                            <span className="text-sm">{opt.label}</span>
                          </div>
                          {isTakenByOther ? (
                            <span className="text-xs text-muted-foreground">
                              Assigned elsewhere
                            </span>
                          ) : null}
                        </label>
                      );
                    })}
                  </div>
                </div>
              </Field>

              <Separator />

              <Field>
                <FieldLabel>
                  Current Members ({editMemberIds.length})
                </FieldLabel>
                <div className="flex flex-col gap-1.5 rounded-md border p-2">
                  {editMemberIds.map((memberId) => {
                    const existingMember = editingPanel.members.find(
                      (m) => m.id === memberId,
                    );
                    const candidate = candidateById.get(memberId);
                    const name =
                      existingMember?.name ?? candidate?.name ?? "Unknown User";
                    const email =
                      existingMember?.email ?? candidate?.email ?? null;

                    return (
                      <div
                        key={memberId}
                        className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 hover:bg-muted/40">
                        <div className="flex flex-col">
                          <span className="text-sm font-medium">{name}</span>
                          {email ? (
                            <span className="text-xs text-muted-foreground">
                              {email}
                            </span>
                          ) : null}
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={editMemberIds.length <= 1 || savingEdit}
                          onClick={() =>
                            setEditMemberIds((prev) =>
                              prev.filter((id) => id !== memberId),
                            )
                          }>
                          <Trash2Icon data-icon="inline-start" />
                          Remove
                        </Button>
                      </div>
                    );
                  })}
                </div>
              </Field>

              <Field>
                <FieldLabel>Add Members</FieldLabel>
                <div className="relative">
                  <SearchIcon className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
                  <Input
                    value={editMemberSearch}
                    onChange={(e) => setEditMemberSearch(e.target.value)}
                    placeholder="Search judges or staff to add..."
                    className="pl-8"
                  />
                </div>
                <div className="max-h-44 overflow-y-auto rounded-md border p-2">
                  {addableEditCandidates.length === 0 ? (
                    <p className="py-4 text-center text-xs text-muted-foreground">
                      No additional matching users.
                    </p>
                  ) : (
                    <div className="flex flex-col gap-1">
                      {addableEditCandidates.map((candidate) => {
                        const existingPanels = panelLabelsByUserId.get(
                          candidate.id,
                        );
                        return (
                          <div
                            key={candidate.id}
                            className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 hover:bg-muted/40">
                            <div className="flex flex-col">
                              <span className="text-sm font-medium">
                                {candidate.name}
                              </span>
                              <span className="text-xs text-muted-foreground">
                                {candidate.email}
                                {existingPanels && existingPanels.length > 0
                                  ? ` · Also on ${existingPanels.join(", ")}`
                                  : ""}
                              </span>
                            </div>
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={savingEdit}
                              onClick={() =>
                                setEditMemberIds((prev) => [
                                  ...prev,
                                  candidate.id,
                                ])
                              }>
                              <PlusIcon data-icon="inline-start" />
                              Add
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </Field>
            </FieldGroup>
          ) : null}

          <DialogFooter>
            <Button
              variant="outline"
              disabled={savingEdit}
              onClick={() => setEditingPanelId(null)}>
              Cancel
            </Button>
            <Button
              disabled={savingEdit || editMemberIds.length === 0}
              onClick={handleSaveEditPanel}>
              {savingEdit ? <Spinner data-icon="inline-start" /> : null}
              Save Changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Force Next Project Confirmation */}
      <AlertDialog
        open={forceAdvancePanel !== null}
        onOpenChange={(open) => {
          if (!open) {
            setForceAdvancePanel(null);
          }
        }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Force move {forceAdvancePanel?.label} to the next project?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This will immediately finish the panel&apos;s current table (if
              any), clear all member ready check-offs, and assign the next
              available finalist without waiting for every member to check off.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={forcingAdvance}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={forcingAdvance}
              onClick={handleConfirmForceAdvance}>
              {forcingAdvance ? <Spinner data-icon="inline-start" /> : null}
              Force Next Project
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
