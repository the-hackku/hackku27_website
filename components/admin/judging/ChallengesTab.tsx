"use client";

import {
  AwardIcon,
  Building2Icon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useId, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  createJudgingChallenge,
  deleteJudgingChallenge,
  removeProjectFromChallenge,
  updateJudgingChallenge,
} from "@/app/actions/judging/admin/challenges";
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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import type { JudgingPhase } from "@/db/schema";
import {
  type JudgingChallengeRow,
  type JudgingProjectRow,
  TRACK_LABELS,
} from "@/types/components/admin/judgingAdmin";

interface ChallengesTabProps {
  challenges: JudgingChallengeRow[];
  projects: JudgingProjectRow[];
  phase: JudgingPhase;
  canManage: boolean;
  onMutated(): Promise<void>;
}

const CHALLENGE_TYPE_BADGES = {
  sponsor: (
    <Badge variant="secondary">
      <Building2Icon data-icon="inline-start" />
      Sponsor
    </Badge>
  ),
  hackathon: (
    <Badge variant="outline">
      <AwardIcon data-icon="inline-start" />
      Hackathon
    </Badge>
  ),
};
const DISQUALIFIED_BADGE = <Badge variant="destructive">Disqualified</Badge>;
const ABSENT_BADGE = <Badge variant="secondary">Absent</Badge>;
const ACTIVE_BADGE = <Badge variant="outline">Active</Badge>;

export function ChallengesTab({
  challenges,
  projects,
  phase,
  canManage,
  onMutated,
}: ChallengesTabProps) {
  const canCreateChallenge = canManage && phase === "NOT_STARTED";
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingChallenge, setEditingChallenge] =
    useState<JudgingChallengeRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<JudgingChallengeRow | null>(
    null,
  );
  const [selectedChallengeId, setSelectedChallengeId] = useState<string | null>(
    null,
  );
  const [removingProjectId, setRemovingProjectId] = useState<string | null>(
    null,
  );
  const [removeProjectTarget, setRemoveProjectTarget] = useState<{
    project: JudgingProjectRow;
    challenge: JudgingChallengeRow;
  } | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [isSponsor, setIsSponsor] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const nameId = useId();
  const descriptionId = useId();
  const sponsorSwitchId = useId();

  const challengeById = useMemo(
    () => new Map(challenges.map((c) => [c.id, c])),
    [challenges],
  );
  const selectedChallenge = selectedChallengeId
    ? (challengeById.get(selectedChallengeId) ?? null)
    : null;
  const enteredProjects = useMemo(() => {
    if (!selectedChallengeId) {
      return [];
    }
    return projects.filter((p) => p.challengeIds.includes(selectedChallengeId));
  }, [projects, selectedChallengeId]);

  async function handleRemoveProjectFromChallenge(
    project: JudgingProjectRow,
    challenge: JudgingChallengeRow,
  ) {
    setRemovingProjectId(project.id);
    try {
      const result = await removeProjectFromChallenge({
        projectId: project.id,
        challengeId: challenge.id,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(`Removed "${project.name}" from "${challenge.name}".`);
      setRemoveProjectTarget(null);
      await onMutated();
    } catch {
      toast.error("Failed to remove project from challenge.");
    } finally {
      setRemovingProjectId(null);
    }
  }

  function openCreateDialog() {
    setEditingChallenge(null);
    setName("");
    setDescription("");
    setIsSponsor(false);
    setDialogOpen(true);
  }

  function openEditDialog(challenge: JudgingChallengeRow) {
    setEditingChallenge(challenge);
    setName(challenge.name);
    setDescription(challenge.description ?? "");
    setIsSponsor(challenge.isSponsor);
    setDialogOpen(true);
  }

  async function handleSave() {
    const trimmedName = name.trim();
    if (trimmedName.length === 0) {
      toast.error("Please enter a challenge name.");
      return;
    }

    setSaving(true);
    try {
      const trimmedDescription = description.trim();
      const result = editingChallenge
        ? await updateJudgingChallenge({
            challengeId: editingChallenge.id,
            name: trimmedName,
            description:
              trimmedDescription.length > 0 ? trimmedDescription : null,
            isSponsor,
          })
        : await createJudgingChallenge({
            name: trimmedName,
            description:
              trimmedDescription.length > 0 ? trimmedDescription : null,
            isSponsor,
          });

      if (!result.success) {
        toast.error(result.error);
        return;
      }

      toast.success(
        editingChallenge ? "Challenge updated." : "Challenge created.",
      );
      setDialogOpen(false);
      await onMutated();
    } catch {
      toast.error("Failed to save challenge.");
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) {
      return;
    }
    setDeleting(true);
    try {
      const result = await deleteJudgingChallenge({
        challengeId: deleteTarget.id,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(`Deleted "${deleteTarget.name}".`);
      setDeleteTarget(null);
      await onMutated();
    } catch {
      toast.error("Failed to delete challenge.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-col gap-1">
              <CardTitle className="flex items-center gap-2">
                <AwardIcon className="size-5 text-muted-foreground" />
                Challenges ({challenges.length})
              </CardTitle>
              <CardDescription>
                Manage hackathon prize categories and sponsor challenges that
                teams can enter.
              </CardDescription>
            </div>
            {phase === "NOT_STARTED" ? (
              <Button disabled={!canCreateChallenge} onClick={openCreateDialog}>
                <PlusIcon data-icon="inline-start" />
                New Challenge
              </Button>
            ) : null}
          </div>
        </CardHeader>
        <CardContent>
          {challenges.length === 0 ? (
            <div className="flex flex-col items-center gap-3 py-10 text-center">
              <AwardIcon className="size-8 text-muted-foreground" />
              <div className="flex flex-col gap-1">
                <p className="font-medium">No challenges yet</p>
                <p className="text-sm text-muted-foreground">
                  Create hackathon or sponsor challenges so teams can enter them
                  and judges can score them.
                </p>
              </div>
              {phase === "NOT_STARTED" ? (
                <Button
                  variant="outline"
                  disabled={!canCreateChallenge}
                  onClick={openCreateDialog}>
                  <PlusIcon data-icon="inline-start" />
                  Create First Challenge
                </Button>
              ) : null}
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Challenge</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead className="text-right">Entered Projects</TableHead>
                  <TableHead className="text-right">Sponsor Judges</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {challenges.map((challenge) => (
                  <TableRow
                    key={challenge.id}
                    className="cursor-pointer"
                    onClick={() => setSelectedChallengeId(challenge.id)}>
                    <TableCell>
                      <div className="flex flex-col">
                        <span className="font-medium">{challenge.name}</span>
                        {challenge.description ? (
                          <span className="text-xs text-muted-foreground">
                            {challenge.description}
                          </span>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell>
                      {
                        CHALLENGE_TYPE_BADGES[
                          challenge.isSponsor ? "sponsor" : "hackathon"
                        ]
                      }
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {challenge.entrantCount}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {challenge.isSponsor
                        ? `${challenge.presentSponsorJudgeCount} / ${challenge.sponsorJudgeCount} checked in`
                        : "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={selectedChallenge !== null}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedChallengeId(null);
          }
        }}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
          {selectedChallenge ? (
            <>
              <DialogHeader>
                <div className="flex flex-wrap items-center gap-2">
                  <DialogTitle>{selectedChallenge.name}</DialogTitle>
                  {
                    CHALLENGE_TYPE_BADGES[
                      selectedChallenge.isSponsor ? "sponsor" : "hackathon"
                    ]
                  }
                  <Badge variant="outline">
                    {enteredProjects.length} projects
                  </Badge>
                </div>
                {selectedChallenge.description ? (
                  <DialogDescription>
                    {selectedChallenge.description}
                  </DialogDescription>
                ) : null}
              </DialogHeader>

              {enteredProjects.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  No projects are currently entered into this challenge.
                </p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Table</TableHead>
                      <TableHead>Project</TableHead>
                      <TableHead>Track</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {enteredProjects.map((project) => (
                      <TableRow
                        key={project.id}
                        className="[content-visibility:auto] [contain-intrinsic-size:auto_48px]">
                        <TableCell className="font-mono text-xs">
                          {project.location ?? "TBD"}
                        </TableCell>
                        <TableCell className="font-medium">
                          {project.name}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline">
                            {project.track
                              ? TRACK_LABELS[project.track]
                              : "Unassigned"}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1">
                            {project.isDisqualified ? DISQUALIFIED_BADGE : null}
                            {project.isAbsent ? ABSENT_BADGE : null}
                            {!(project.isDisqualified || project.isAbsent)
                              ? ACTIVE_BADGE
                              : null}
                          </div>
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            variant="destructive"
                            size="sm"
                            disabled={!canManage || removingProjectId !== null}
                            onClick={() =>
                              setRemoveProjectTarget({
                                project,
                                challenge: selectedChallenge,
                              })
                            }>
                            {removingProjectId === project.id ? (
                              <Spinner data-icon="inline-start" />
                            ) : (
                              <XIcon data-icon="inline-start" />
                            )}
                            Remove
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}

              <DialogFooter className="flex-wrap gap-2">
                <Button
                  variant="outline"
                  disabled={!canManage}
                  onClick={() => {
                    const target = selectedChallenge;
                    setSelectedChallengeId(null);
                    openEditDialog(target);
                  }}>
                  <PencilIcon data-icon="inline-start" />
                  Edit Challenge
                </Button>
                <Button
                  variant="destructive"
                  disabled={!canManage}
                  onClick={() => {
                    const target = selectedChallenge;
                    setSelectedChallengeId(null);
                    setDeleteTarget(target);
                  }}>
                  <Trash2Icon data-icon="inline-start" />
                  Delete Challenge
                </Button>
                <Button
                  variant="outline"
                  onClick={() => setSelectedChallengeId(null)}>
                  Close
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {editingChallenge ? "Edit Challenge" : "Create Challenge"}
            </DialogTitle>
            <DialogDescription>
              Hackathon challenges are scored by track judges and advance to
              finals panels. Sponsor challenges are judged directly by sponsor
              representatives.
            </DialogDescription>
          </DialogHeader>

          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={nameId}>Challenge Name</FieldLabel>
              <Input
                id={nameId}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Best AI Hack"
                maxLength={120}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor={descriptionId}>
                Description (optional)
              </FieldLabel>
              <Textarea
                id={descriptionId}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Briefly describe what qualifies a project for this prize..."
                rows={3}
                maxLength={500}
              />
            </Field>

            <div className="flex items-center justify-between rounded-lg border p-3">
              <div className="flex flex-col gap-0.5">
                <Label htmlFor={sponsorSwitchId} className="cursor-pointer">
                  Sponsor Challenge
                </Label>
                <p className="text-xs text-muted-foreground">
                  Turn on if this prize is judged exclusively by a sponsor team.
                </p>
              </div>
              <Switch
                id={sponsorSwitchId}
                checked={isSponsor}
                onCheckedChange={(checked) => setIsSponsor(checked)}
              />
            </div>
          </FieldGroup>

          <DialogFooter>
            <Button
              variant="outline"
              disabled={saving}
              onClick={() => setDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={saving || name.trim().length === 0}
              onClick={handleSave}>
              {saving ? <Spinner data-icon="inline-start" /> : null}
              {editingChallenge ? "Save Changes" : "Create Challenge"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={removeProjectTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setRemoveProjectTarget(null);
          }
        }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Remove &ldquo;{removeProjectTarget?.project.name}&rdquo; from
              &ldquo;{removeProjectTarget?.challenge.name}&rdquo;?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This project will no longer be entered in this challenge or
              eligible for its prize.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removingProjectId !== null}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={removingProjectId !== null}
              onClick={(event) => {
                event.preventDefault();
                if (removeProjectTarget) {
                  handleRemoveProjectFromChallenge(
                    removeProjectTarget.project,
                    removeProjectTarget.challenge,
                  );
                }
              }}>
              {removingProjectId !== null ? (
                <Spinner data-icon="inline-start" />
              ) : null}
              Remove Project
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null);
          }
        }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete &ldquo;{deleteTarget?.name}&rdquo;?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes the challenge. Any sponsor judges or
              finals panels assigned to it will become unassigned.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleting}
              onClick={handleConfirmDelete}>
              {deleting ? <Spinner data-icon="inline-start" /> : null}
              Delete Challenge
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
