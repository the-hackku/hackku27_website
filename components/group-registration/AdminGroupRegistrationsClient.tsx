"use client";

import { Plus, Trash2, Users } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  createGroupRegistration,
  deleteGroupRegistration,
} from "@/app/actions/groupRegistration/manage";
import { GroupManagerWorkspace } from "@/components/group-registration/GroupManagerWorkspace";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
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
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  type GroupRegistrationSummary,
  type GroupRegistrationType,
  SIGN_IN_PROVIDER_LABELS,
} from "@/types/schemas/groupRegistrationOrg";

interface AdminGroupRegistrationsClientProps {
  initialGroups: GroupRegistrationSummary[];
  canCreate: boolean;
  canManage: boolean;
}

export function AdminGroupRegistrationsClient({
  initialGroups,
  canCreate,
  canManage,
}: AdminGroupRegistrationsClientProps) {
  const router = useRouter();
  const groupNameInputId = useId();
  const headCountInputId = useId();
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newType, setNewType] =
    useState<GroupRegistrationType>("participating");
  const [newHeadCount, setNewHeadCount] = useState("");
  const [isPending, startTransition] = useTransition();

  const selectedGroup = selectedGroupId
    ? (initialGroups.find((g) => g.id === selectedGroupId) ?? null)
    : null;

  const handleCreate = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const trimmedHeadCount = newHeadCount.trim();
      const result = await createGroupRegistration({
        name: newName.trim(),
        registrationType: newType,
        ...(trimmedHeadCount
          ? { headCount: Number.parseInt(trimmedHeadCount, 10) }
          : {}),
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(`Created group registration "${newName.trim()}".`);
      setNewName("");
      setNewType("participating");
      setNewHeadCount("");
      setCreateOpen(false);
      setSelectedGroupId(result.data.id);
      router.refresh();
    });
  };

  const handleDeleteGroup = (organizationId: string, groupName: string) => {
    startTransition(async () => {
      const result = await deleteGroupRegistration(organizationId);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(`Deleted group registration "${groupName}".`);
      if (selectedGroupId === organizationId) {
        setSelectedGroupId(null);
      }
      router.refresh();
    });
  };

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold">Group Registrations</h1>
          <p className="text-sm text-muted-foreground">
            Create and manage school and cohort group registrations, assign
            managers, and oversee members.
          </p>
        </div>

        {canCreate ? (
          <Dialog open={createOpen} onOpenChange={setCreateOpen}>
            <DialogTrigger render={<Button />}>
              <Plus data-icon="inline-start" />
              Create Group Registration
            </DialogTrigger>
            <DialogContent>
              <form onSubmit={handleCreate}>
                <DialogHeader>
                  <DialogTitle>Create Group Registration</DialogTitle>
                  <DialogDescription>
                    A unique join code will be generated automatically. You can
                    configure restrictions and locked questions after creation.
                  </DialogDescription>
                </DialogHeader>
                <div className="py-4">
                  <FieldGroup>
                    <Field>
                      <FieldLabel htmlFor={groupNameInputId}>
                        Group Name
                      </FieldLabel>
                      <Input
                        id={groupNameInputId}
                        placeholder="University of Kansas — Participating"
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                        required
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor={headCountInputId}>
                        Head Count Cap (Optional)
                      </FieldLabel>
                      <Input
                        id={headCountInputId}
                        type="number"
                        min={1}
                        step={1}
                        placeholder="Unlimited"
                        value={newHeadCount}
                        onChange={(e) => setNewHeadCount(e.target.value)}
                      />
                    </Field>
                    <Field>
                      <FieldLabel>Registration Type</FieldLabel>
                      <ToggleGroup
                        value={[newType]}
                        onValueChange={(vals) => {
                          const next = vals[0] as
                            | GroupRegistrationType
                            | undefined;
                          if (next) {
                            setNewType(next);
                          }
                        }}
                        variant="outline">
                        <ToggleGroupItem value="participating">
                          Participating
                        </ToggleGroupItem>
                        <ToggleGroupItem value="visiting">
                          Visiting
                        </ToggleGroupItem>
                      </ToggleGroup>
                    </Field>
                  </FieldGroup>
                </div>
                <DialogFooter>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setCreateOpen(false)}>
                    Cancel
                  </Button>
                  <Button type="submit" disabled={isPending || !newName.trim()}>
                    {isPending ? <Spinner data-icon="inline-start" /> : null}
                    Create Group
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        ) : null}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>All Group Registrations</CardTitle>
          <CardDescription>
            Select a group to edit settings, view invite links & QR codes, or
            manage members.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {initialGroups.length === 0 ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Users />
                </EmptyMedia>
                <EmptyTitle>No group registrations yet</EmptyTitle>
                <EmptyDescription>
                  Create your first group registration to generate a shareable
                  join link and QR code.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <>
              {/* Mobile card layout */}
              <div className="flex flex-col gap-3 md:hidden">
                {initialGroups.map((group) => {
                  const memberSummary =
                    group.metadata.headCount !== undefined
                      ? `${group.members.length} / ${group.metadata.headCount}`
                      : String(group.members.length);
                  return (
                    <div
                      key={group.id}
                      className="flex flex-col gap-3 rounded-lg border bg-card p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <h3 className="break-words font-semibold text-sm leading-snug">
                            {group.name}
                          </h3>
                          <p className="mt-1 font-mono text-xs text-muted-foreground break-all">
                            {group.slug}
                          </p>
                        </div>
                        <Badge variant="secondary" className="shrink-0">
                          {group.metadata.registrationType === "visiting"
                            ? "Visiting"
                            : "Participating"}
                        </Badge>
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        <Badge variant="outline">
                          Members: {memberSummary}
                        </Badge>
                        <Badge variant="outline">
                          Managers: {group.managers.length}
                        </Badge>
                        {group.metadata.requiredSignInProvider ? (
                          <Badge variant="outline">
                            {
                              SIGN_IN_PROVIDER_LABELS[
                                group.metadata.requiredSignInProvider
                              ]
                            }
                          </Badge>
                        ) : null}
                        {group.metadata.allowedEmailDomain ? (
                          <Badge variant="outline">
                            @{group.metadata.allowedEmailDomain}
                          </Badge>
                        ) : null}
                        {group.metadata.visitStartTime ? (
                          <Badge variant="outline">Cutoff set</Badge>
                        ) : null}
                        {group.metadata.requireApproval ? (
                          <Badge variant="outline">Approval required</Badge>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap gap-2 pt-1">
                        {canManage ? (
                          <Button
                            size="sm"
                            className="flex-1"
                            onClick={() => setSelectedGroupId(group.id)}>
                            Manage
                          </Button>
                        ) : null}
                        {canManage ? (
                          <AlertDialog>
                            <AlertDialogTrigger
                              render={
                                <Button
                                  variant="destructive"
                                  size="sm"
                                  disabled={isPending}
                                  aria-label={`Delete ${group.name}`}
                                />
                              }>
                              <Trash2 />
                            </AlertDialogTrigger>
                            <AlertDialogContent>
                              <AlertDialogHeader>
                                <AlertDialogTitle>
                                  Delete {group.name}?
                                </AlertDialogTitle>
                                <AlertDialogDescription>
                                  This permanently deletes{" "}
                                  <strong>{group.name}</strong> and removes all
                                  member and manager links.{" "}
                                  {group.metadata.registrationType ===
                                  "visiting"
                                    ? "Any registered visitors in this group will have their visitor registration reset."
                                    : "Participating members will keep their registration with previously locked fields unlocked."}
                                </AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter>
                                <AlertDialogCancel>Cancel</AlertDialogCancel>
                                <AlertDialogAction
                                  onClick={() =>
                                    handleDeleteGroup(group.id, group.name)
                                  }>
                                  Delete Group
                                </AlertDialogAction>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Desktop table layout */}
              <div className="hidden overflow-x-auto rounded-md border md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Group</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead>Join Code</TableHead>
                      <TableHead>Restrictions</TableHead>
                      <TableHead>Members</TableHead>
                      <TableHead>Managers</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {initialGroups.map((group) => {
                      const isSelected = selectedGroup?.id === group.id;
                      return (
                        <TableRow
                          key={group.id}
                          data-state={isSelected ? "selected" : undefined}
                          className="cursor-pointer"
                          onClick={() => {
                            if (canManage) {
                              setSelectedGroupId(group.id);
                            }
                          }}>
                          <TableCell className="font-medium">
                            {group.name}
                          </TableCell>
                          <TableCell>
                            <Badge variant="secondary">
                              {group.metadata.registrationType === "visiting"
                                ? "Visiting"
                                : "Participating"}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            <code className="font-mono text-xs">
                              {group.slug}
                            </code>
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-wrap gap-1">
                              {group.metadata.requiredSignInProvider ? (
                                <Badge variant="outline">
                                  {
                                    SIGN_IN_PROVIDER_LABELS[
                                      group.metadata.requiredSignInProvider
                                    ]
                                  }
                                </Badge>
                              ) : null}
                              {group.metadata.allowedEmailDomain ? (
                                <Badge variant="outline">
                                  @{group.metadata.allowedEmailDomain}
                                </Badge>
                              ) : null}
                              {group.metadata.visitStartTime ? (
                                <Badge variant="outline">Cutoff set</Badge>
                              ) : null}
                              {group.metadata.requireApproval ? (
                                <Badge variant="outline">
                                  Approval required
                                </Badge>
                              ) : null}
                              {!(
                                group.metadata.requiredSignInProvider ||
                                group.metadata.allowedEmailDomain ||
                                group.metadata.visitStartTime ||
                                group.metadata.requireApproval
                              ) ? (
                                <span className="text-xs text-muted-foreground">
                                  None
                                </span>
                              ) : null}
                            </div>
                          </TableCell>
                          <TableCell>
                            {group.metadata.headCount !== undefined
                              ? `${group.members.length} / ${group.metadata.headCount}`
                              : group.members.length}
                          </TableCell>
                          <TableCell>{group.managers.length}</TableCell>
                          <TableCell
                            className="text-right"
                            onClick={(e) => e.stopPropagation()}>
                            <div className="flex justify-end gap-2">
                              <Button
                                variant={isSelected ? "default" : "outline"}
                                size="sm"
                                onClick={() => setSelectedGroupId(group.id)}>
                                {isSelected ? "Selected" : "Manage"}
                              </Button>
                              {canManage ? (
                                <AlertDialog>
                                  <AlertDialogTrigger
                                    render={
                                      <Button
                                        variant="destructive"
                                        size="sm"
                                        disabled={isPending}
                                        aria-label={`Delete ${group.name}`}
                                      />
                                    }>
                                    <Trash2 />
                                  </AlertDialogTrigger>
                                  <AlertDialogContent>
                                    <AlertDialogHeader>
                                      <AlertDialogTitle>
                                        Delete {group.name}?
                                      </AlertDialogTitle>
                                      <AlertDialogDescription>
                                        This permanently deletes{" "}
                                        <strong>{group.name}</strong> and
                                        removes all member and manager links.{" "}
                                        {group.metadata.registrationType ===
                                        "visiting"
                                          ? "Any registered visitors in this group will have their visitor registration reset."
                                          : "Participating members will keep their registration with previously locked fields unlocked."}
                                      </AlertDialogDescription>
                                    </AlertDialogHeader>
                                    <AlertDialogFooter>
                                      <AlertDialogCancel>
                                        Cancel
                                      </AlertDialogCancel>
                                      <AlertDialogAction
                                        onClick={() =>
                                          handleDeleteGroup(
                                            group.id,
                                            group.name,
                                          )
                                        }>
                                        Delete Group
                                      </AlertDialogAction>
                                    </AlertDialogFooter>
                                  </AlertDialogContent>
                                </AlertDialog>
                              ) : null}
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={Boolean(selectedGroup && canManage)}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedGroupId(null);
          }
        }}>
        <DialogContent className="max-h-[90vh] w-[calc(100vw-1.5rem)] overflow-y-auto p-4 sm:max-w-[90vw] sm:p-6 lg:max-w-5xl">
          <DialogHeader>
            <DialogTitle>{selectedGroup?.name ?? "Manage Group"}</DialogTitle>
            <DialogDescription>
              View invite link & QR code, edit settings, and manage members for
              this group registration.
            </DialogDescription>
          </DialogHeader>
          {selectedGroup ? (
            <GroupManagerWorkspace
              key={selectedGroup.id}
              initialGroups={[selectedGroup]}
              initialSelectedGroupId={selectedGroup.id}
              canManageManagers={canManage}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
