"use client";

import { Plus, Trash2, UserPlus, Users } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { createGroupRegistration } from "@/app/actions/groupRegistration/manage";
import {
  assignGroupManager,
  removeGroupManager,
} from "@/app/actions/groupRegistration/members";
import { GroupManagerWorkspace } from "@/components/group-registration/GroupManagerWorkspace";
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
import { Separator } from "@/components/ui/separator";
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
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(
    initialGroups[0]?.id ?? null,
  );
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newType, setNewType] =
    useState<GroupRegistrationType>("participating");
  const [newHeadCount, setNewHeadCount] = useState("");
  const [managerDialogGroupId, setManagerDialogGroupId] = useState<
    string | null
  >(null);
  const [managerEmail, setManagerEmail] = useState("");
  const [isPending, startTransition] = useTransition();

  const managerDialogGroup =
    initialGroups.find((g) => g.id === managerDialogGroupId) ?? null;

  const selectedGroup =
    initialGroups.find((g) => g.id === selectedGroupId) ??
    initialGroups[0] ??
    null;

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

  const handleAssignManager = (event: React.FormEvent) => {
    event.preventDefault();
    if (!managerDialogGroup) {
      return;
    }
    startTransition(async () => {
      const result = await assignGroupManager(
        managerDialogGroup.id,
        managerEmail,
      );
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success("Manager assigned.");
      setManagerEmail("");
      router.refresh();
    });
  };

  const handleRemoveManager = (organizationId: string, memberId: string) => {
    startTransition(async () => {
      const result = await removeGroupManager(organizationId, memberId);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success("Manager removed.");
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
            <div className="rounded-md border">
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
                        data-state={isSelected ? "selected" : undefined}>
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
                            {!(
                              group.metadata.requiredSignInProvider ||
                              group.metadata.allowedEmailDomain ||
                              group.metadata.visitStartTime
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
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-2">
                            {canManage ? (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() =>
                                  setManagerDialogGroupId(group.id)
                                }>
                                <UserPlus data-icon="inline-start" />
                                Managers
                              </Button>
                            ) : null}
                            <Button
                              variant={isSelected ? "default" : "outline"}
                              size="sm"
                              onClick={() => setSelectedGroupId(group.id)}>
                              {isSelected ? "Selected" : "Manage"}
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {selectedGroup && canManage ? (
        <>
          <Separator />
          <GroupManagerWorkspace
            key={selectedGroup.id}
            initialGroups={[selectedGroup]}
            initialSelectedGroupId={selectedGroup.id}
          />
        </>
      ) : null}

      <Dialog
        open={Boolean(managerDialogGroup)}
        onOpenChange={(open) => {
          if (!open) {
            setManagerDialogGroupId(null);
            setManagerEmail("");
          }
        }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Managers — {managerDialogGroup?.name ?? ""}
            </DialogTitle>
            <DialogDescription>
              Assign teachers or group leaders (<code>org_manager</code>) to
              manage this group registration.
            </DialogDescription>
          </DialogHeader>

          {managerDialogGroup ? (
            <div className="flex flex-col gap-4 py-2">
              <form
                onSubmit={handleAssignManager}
                className="flex items-center gap-2">
                <Input
                  type="email"
                  placeholder="teacher@school.edu"
                  value={managerEmail}
                  onChange={(e) => setManagerEmail(e.target.value)}
                  required
                />
                <Button
                  type="submit"
                  disabled={isPending || !managerEmail.trim()}>
                  {isPending ? <Spinner data-icon="inline-start" /> : null}
                  Assign
                </Button>
              </form>

              <Separator />

              {managerDialogGroup.managers.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No managers assigned yet.
                </p>
              ) : (
                <div className="flex flex-col gap-2">
                  {managerDialogGroup.managers.map((mgr) => (
                    <div
                      key={mgr.memberId}
                      className="flex items-center justify-between rounded-md border px-3 py-2">
                      <div className="flex flex-col">
                        <span className="text-sm font-medium">
                          {mgr.name || mgr.email}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {mgr.email} ({mgr.orgRole})
                        </span>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={isPending}
                        onClick={() =>
                          handleRemoveManager(
                            managerDialogGroup.id,
                            mgr.memberId,
                          )
                        }
                        aria-label={`Remove manager ${mgr.email}`}>
                        <Trash2 />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
