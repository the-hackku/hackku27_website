"use client";

import {
  Ban,
  Check,
  Download,
  RotateCcw,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  approveGroupJoinRequest,
  bulkApproveGroupJoinRequests,
  bulkRejectGroupJoinRequests,
  bulkRemoveGroupMembers,
  rejectGroupJoinRequest,
  removeGroupMember,
  unblockGroupUser,
} from "@/app/actions/groupRegistration/members";
import { GroupProgressTracker } from "@/components/group-registration/GroupProgressTracker";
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
import { Checkbox } from "@/components/ui/checkbox";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  type BlockedGroupUser,
  GROUP_PROGRESS_STAGE_LABELS,
  type GroupMemberSummary,
  type GroupProgressStage,
  type GroupRegistrationType,
  type PendingApprovalRequest,
} from "@/types/schemas/groupRegistrationOrg";

const CSV_FORMULA_PREFIX_REGEX = /^[=+\-@\t\r]/;
const CSV_NEEDS_QUOTE_REGEX = /[",\r\n]/;

function escapeCsvCell(value: string): string {
  const safe = CSV_FORMULA_PREFIX_REGEX.test(value) ? `'${value}` : value;
  if (CSV_NEEDS_QUOTE_REGEX.test(safe)) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

function buildRosterCsv(members: GroupMemberSummary[]): string {
  const header = ["Name", "Email", "Status", "Global Role", "Joined At"];
  const rows = members.map((member) => [
    member.name || "",
    member.email,
    member.isRegistered
      ? GROUP_PROGRESS_STAGE_LABELS.complete
      : GROUP_PROGRESS_STAGE_LABELS.registration,
    member.globalRole,
    member.joinedAt,
  ]);
  return [header, ...rows]
    .map((row) => row.map((cell) => escapeCsvCell(String(cell))).join(","))
    .join("\r\n");
}

type StudentRosterRow =
  | {
      rowId: string;
      kind: "pending_request";
      invitationId: string;
      name: string;
      email: string;
      stage: GroupProgressStage;
      date: string;
    }
  | {
      rowId: string;
      kind: "member";
      memberId: string;
      name: string;
      email: string;
      stage: GroupProgressStage;
      date: string;
    };

interface GroupMembersTableProps {
  organizationId: string;
  groupName: string;
  registrationType: GroupRegistrationType;
  requireApproval?: boolean;
  headCount?: number;
  members: GroupMemberSummary[];
  pendingRequests?: PendingApprovalRequest[];
  blockedUsers?: BlockedGroupUser[];
  onMemberRemoved?(memberId?: string): void;
  onRequestsChanged?(): void;
}

export function GroupMembersTable({
  organizationId,
  groupName,
  registrationType,
  requireApproval = false,
  headCount,
  members,
  pendingRequests = [],
  blockedUsers = [],
  onMemberRemoved,
  onRequestsChanged,
}: GroupMembersTableProps) {
  const [selectedRowIds, setSelectedRowIds] = useState<Set<string>>(new Set());
  const [activeActionKey, setActiveActionKey] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const rows = useMemo<StudentRosterRow[]>(() => {
    const pendingRows: StudentRosterRow[] = pendingRequests.map((req) => ({
      rowId: `req:${req.invitationId}`,
      kind: "pending_request",
      invitationId: req.invitationId,
      name: req.name,
      email: req.email,
      stage: "approval_pending",
      date: req.requestedAt,
    }));
    const memberRows: StudentRosterRow[] = members.map((member) => ({
      rowId: `mem:${member.memberId}`,
      kind: "member",
      memberId: member.memberId,
      name: member.name,
      email: member.email,
      stage: member.isRegistered ? "complete" : "registration",
      date: member.joinedAt,
    }));
    return [...pendingRows, ...memberRows];
  }, [members, pendingRequests]);

  const validRowIds = useMemo(
    () => new Set(rows.map((row) => row.rowId)),
    [rows],
  );

  const activeSelectedIds = useMemo(() => {
    const next = new Set<string>();
    for (const id of selectedRowIds) {
      if (validRowIds.has(id)) {
        next.add(id);
      }
    }
    return next;
  }, [selectedRowIds, validRowIds]);

  const selectedRows = useMemo(
    () => rows.filter((row) => activeSelectedIds.has(row.rowId)),
    [rows, activeSelectedIds],
  );

  const selectedInvitationIds = useMemo(
    () =>
      selectedRows
        .filter(
          (
            row,
          ): row is Extract<StudentRosterRow, { kind: "pending_request" }> =>
            row.kind === "pending_request",
        )
        .map((row) => row.invitationId),
    [selectedRows],
  );

  const selectedMemberIds = useMemo(
    () =>
      selectedRows
        .filter(
          (row): row is Extract<StudentRosterRow, { kind: "member" }> =>
            row.kind === "member",
        )
        .map((row) => row.memberId),
    [selectedRows],
  );

  const allSelected = rows.length > 0 && activeSelectedIds.size === rows.length;
  const someSelected = activeSelectedIds.size > 0 && !allSelected;

  const completedCount = members.filter((m) => m.isRegistered).length;
  const completingFormCount = members.length - completedCount;

  const toggleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedRowIds(new Set(rows.map((row) => row.rowId)));
    } else {
      setSelectedRowIds(new Set());
    }
  };

  const toggleRow = (rowId: string, checked: boolean) => {
    setSelectedRowIds((prev) => {
      const next = new Set(prev);
      if (checked) {
        next.add(rowId);
      } else {
        next.delete(rowId);
      }
      return next;
    });
  };

  const clearSelection = () => setSelectedRowIds(new Set());

  const runApprove = (invitationIds: string[], actionKey: string) => {
    setActiveActionKey(actionKey);
    startTransition(async () => {
      const result =
        invitationIds.length === 1
          ? await approveGroupJoinRequest(organizationId, invitationIds[0])
          : await bulkApproveGroupJoinRequests(organizationId, invitationIds);
      setActiveActionKey(null);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(
        invitationIds.length === 1
          ? "Join request approved."
          : `Approved ${invitationIds.length} join requests.`,
      );
      clearSelection();
      onRequestsChanged?.();
    });
  };

  const runReject = (
    invitationIds: string[],
    actionKey: string,
    block = false,
  ) => {
    setActiveActionKey(actionKey);
    startTransition(async () => {
      const result =
        invitationIds.length === 1
          ? await rejectGroupJoinRequest(organizationId, invitationIds[0], {
              block,
            })
          : await bulkRejectGroupJoinRequests(organizationId, invitationIds, {
              block,
            });
      setActiveActionKey(null);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      if (block) {
        toast.success(
          invitationIds.length === 1
            ? "Join request declined and user blocked."
            : `Declined and blocked ${invitationIds.length} users.`,
        );
      } else {
        toast.success(
          invitationIds.length === 1
            ? "Join request declined."
            : `Declined ${invitationIds.length} join requests.`,
        );
      }
      clearSelection();
      onRequestsChanged?.();
    });
  };

  const runUnblock = (invitationId: string, email: string) => {
    setActiveActionKey(`unblock:${invitationId}`);
    startTransition(async () => {
      const result = await unblockGroupUser(organizationId, invitationId);
      setActiveActionKey(null);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(`Unblocked ${email}.`);
      onRequestsChanged?.();
    });
  };

  const runRemove = (memberIds: string[], actionKey: string) => {
    setActiveActionKey(actionKey);
    startTransition(async () => {
      const result =
        memberIds.length === 1
          ? await removeGroupMember(organizationId, memberIds[0])
          : await bulkRemoveGroupMembers(organizationId, memberIds);
      setActiveActionKey(null);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(
        memberIds.length === 1
          ? "Member removed from group registration."
          : `Removed ${memberIds.length} members from group registration.`,
      );
      clearSelection();
      onMemberRemoved?.(memberIds.length === 1 ? memberIds[0] : undefined);
    });
  };

  const handleExportCsv = () => {
    const csv = buildRosterCsv(members);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const safeFilename = groupName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${safeFilename || "group"}-roster.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>Students</CardTitle>
            <CardDescription>
              Track where each student is in the registration process for{" "}
              <strong>{groupName}</strong>. Members cannot remove themselves.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary">
              {headCount !== undefined
                ? `${members.length} / ${headCount} joined`
                : `${members.length} joined`}
            </Badge>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={members.length === 0}
              onClick={handleExportCsv}>
              <Download data-icon="inline-start" />
              Export Roster CSV
            </Button>
          </div>
        </div>

        {/* Stage breakdown summary */}
        {rows.length > 0 ? (
          <div className="flex flex-wrap gap-2 pt-2">
            <Badge variant="default">
              {completedCount} {GROUP_PROGRESS_STAGE_LABELS.complete}
            </Badge>
            <Badge variant="secondary">
              {completingFormCount} {GROUP_PROGRESS_STAGE_LABELS.registration}
            </Badge>
            {requireApproval || pendingRequests.length > 0 ? (
              <Badge variant="outline">
                {pendingRequests.length}{" "}
                {GROUP_PROGRESS_STAGE_LABELS.approval_pending}
              </Badge>
            ) : null}
          </div>
        ) : null}
      </CardHeader>

      <CardContent className="flex flex-col gap-3">
        {activeSelectedIds.size > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/50 px-3 py-2">
            <div className="flex items-center gap-2 text-sm">
              <span className="font-medium">
                {activeSelectedIds.size} selected
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={clearSelection}
                disabled={isPending}>
                Clear
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {selectedInvitationIds.length > 0 ? (
                <>
                  <Button
                    type="button"
                    size="sm"
                    disabled={isPending}
                    onClick={() =>
                      runApprove(selectedInvitationIds, "bulk-approve")
                    }>
                    {isPending && activeActionKey === "bulk-approve" ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <Check data-icon="inline-start" />
                    )}
                    Approve ({selectedInvitationIds.length})
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isPending}
                    onClick={() =>
                      runReject(selectedInvitationIds, "bulk-reject", false)
                    }>
                    {isPending && activeActionKey === "bulk-reject" ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <X data-icon="inline-start" />
                    )}
                    Decline ({selectedInvitationIds.length})
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    disabled={isPending}
                    onClick={() =>
                      runReject(selectedInvitationIds, "bulk-block", true)
                    }>
                    {isPending && activeActionKey === "bulk-block" ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <Ban data-icon="inline-start" />
                    )}
                    Reject & Block ({selectedInvitationIds.length})
                  </Button>
                </>
              ) : null}

              {selectedMemberIds.length > 0 ? (
                <AlertDialog>
                  <AlertDialogTrigger
                    render={
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        disabled={isPending}
                      />
                    }>
                    {isPending && activeActionKey === "bulk-remove" ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <Trash2 data-icon="inline-start" />
                    )}
                    Remove ({selectedMemberIds.length})
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>
                        Remove {selectedMemberIds.length} selected student
                        {selectedMemberIds.length === 1 ? "" : "s"}?
                      </AlertDialogTitle>
                      <AlertDialogDescription>
                        {registrationType === "visiting"
                          ? "Removing these students will remove them from the visiting group and reset their visitor registrations so they can join another group if needed."
                          : "Removing these students will unlink them from this group and unlock any group-prefilled fields on their registrations."}
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Cancel</AlertDialogCancel>
                      <AlertDialogAction
                        onClick={() =>
                          runRemove(selectedMemberIds, "bulk-remove")
                        }>
                        Remove Selected
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              ) : null}
            </div>
          </div>
        ) : null}

        {rows.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Users />
              </EmptyMedia>
              <EmptyTitle>No students yet</EmptyTitle>
              <EmptyDescription>
                Share the invite link or QR code so students can join this
                group.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="overflow-x-auto rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10">
                    <Checkbox
                      checked={allSelected}
                      indeterminate={someSelected}
                      onCheckedChange={(checked) =>
                        toggleSelectAll(Boolean(checked))
                      }
                      aria-label="Select all students"
                    />
                  </TableHead>
                  <TableHead>Student</TableHead>
                  <TableHead>Progress</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => {
                  const isSelected = activeSelectedIds.has(row.rowId);

                  if (row.kind === "pending_request") {
                    const targetInvitationIds =
                      isSelected && selectedInvitationIds.length > 1
                        ? selectedInvitationIds
                        : [row.invitationId];
                    const isMultiTarget = targetInvitationIds.length > 1;
                    const isProcessing =
                      isPending &&
                      (activeActionKey === row.rowId ||
                        (isSelected &&
                          (activeActionKey === "bulk-approve" ||
                            activeActionKey === "bulk-reject")));

                    return (
                      <TableRow
                        key={row.rowId}
                        data-state={isSelected ? "selected" : undefined}>
                        <TableCell>
                          <Checkbox
                            checked={isSelected}
                            onCheckedChange={(checked) =>
                              toggleRow(row.rowId, Boolean(checked))
                            }
                            aria-label={`Select ${row.name || row.email}`}
                          />
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-col">
                            <span className="font-medium">
                              {row.name || "—"}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {row.email}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell>
                          <GroupProgressTracker
                            variant="compact"
                            stage={row.stage}
                            requireApproval={requireApproval}
                          />
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          Requested {new Date(row.date).toLocaleDateString()}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-2">
                            <Button
                              size="sm"
                              disabled={isPending}
                              onClick={() =>
                                runApprove(targetInvitationIds, row.rowId)
                              }>
                              {isProcessing ? (
                                <Spinner data-icon="inline-start" />
                              ) : (
                                <Check data-icon="inline-start" />
                              )}
                              {isMultiTarget
                                ? `Approve (${targetInvitationIds.length})`
                                : "Approve"}
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={isPending}
                              onClick={() =>
                                runReject(targetInvitationIds, row.rowId, false)
                              }>
                              <X data-icon="inline-start" />
                              {isMultiTarget
                                ? `Decline (${targetInvitationIds.length})`
                                : "Decline"}
                            </Button>
                            <Button
                              variant="destructive"
                              size="sm"
                              disabled={isPending}
                              onClick={() =>
                                runReject(
                                  targetInvitationIds,
                                  `block:${row.rowId}`,
                                  true,
                                )
                              }>
                              <Ban data-icon="inline-start" />
                              {isMultiTarget
                                ? `Block (${targetInvitationIds.length})`
                                : "Reject & Block"}
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  }

                  const targetMemberIds =
                    isSelected && selectedMemberIds.length > 1
                      ? selectedMemberIds
                      : [row.memberId];
                  const isMultiTarget = targetMemberIds.length > 1;
                  const isRemovingThis =
                    isPending &&
                    (activeActionKey === row.rowId ||
                      (isSelected && activeActionKey === "bulk-remove"));

                  return (
                    <TableRow
                      key={row.rowId}
                      data-state={isSelected ? "selected" : undefined}>
                      <TableCell>
                        <Checkbox
                          checked={isSelected}
                          onCheckedChange={(checked) =>
                            toggleRow(row.rowId, Boolean(checked))
                          }
                          aria-label={`Select ${row.name || row.email}`}
                        />
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col">
                          <span className="font-medium">{row.name || "—"}</span>
                          <span className="text-xs text-muted-foreground">
                            {row.email}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell>
                        <GroupProgressTracker
                          variant="compact"
                          stage={row.stage}
                          requireApproval={requireApproval}
                        />
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        Joined {new Date(row.date).toLocaleDateString()}
                      </TableCell>
                      <TableCell className="text-right">
                        <AlertDialog>
                          <AlertDialogTrigger
                            render={
                              <Button
                                variant="destructive"
                                size="sm"
                                disabled={isPending}
                              />
                            }>
                            {isRemovingThis ? (
                              <Spinner data-icon="inline-start" />
                            ) : (
                              <Trash2 data-icon="inline-start" />
                            )}
                            {isMultiTarget
                              ? `Remove (${targetMemberIds.length})`
                              : "Remove"}
                          </AlertDialogTrigger>
                          <AlertDialogContent>
                            <AlertDialogHeader>
                              <AlertDialogTitle>
                                {isMultiTarget
                                  ? `Remove ${targetMemberIds.length} selected students?`
                                  : `Remove ${row.name || row.email}?`}
                              </AlertDialogTitle>
                              <AlertDialogDescription>
                                {registrationType === "visiting"
                                  ? isMultiTarget
                                    ? "Removing these students will remove them from the visiting group and reset their visitor registrations so they can join another group if needed."
                                    : "Removing this student will remove them from the visiting group and reset their visitor registration so they can join another group if needed."
                                  : isMultiTarget
                                    ? "Removing these students will unlink them from this group and unlock any group-prefilled fields on their registrations."
                                    : "Removing this student will unlink them from this group and unlock any group-prefilled fields on their registration."}
                              </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                              <AlertDialogCancel>Cancel</AlertDialogCancel>
                              <AlertDialogAction
                                onClick={() =>
                                  runRemove(targetMemberIds, row.rowId)
                                }>
                                {isMultiTarget
                                  ? "Remove Selected"
                                  : "Remove Member"}
                              </AlertDialogAction>
                            </AlertDialogFooter>
                          </AlertDialogContent>
                        </AlertDialog>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
        {blockedUsers.length > 0 ? (
          <div className="mt-4 flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <h4 className="text-sm font-semibold">Blocked Users</h4>
              <Badge variant="destructive">{blockedUsers.length}</Badge>
            </div>
            <div className="overflow-x-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>User</TableHead>
                    <TableHead>Blocked On</TableHead>
                    <TableHead className="text-right">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {blockedUsers.map((blocked) => (
                    <TableRow key={blocked.invitationId}>
                      <TableCell>
                        <div className="flex flex-col">
                          <span className="font-medium">
                            {blocked.name || "—"}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {blocked.email}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {new Date(blocked.blockedAt).toLocaleDateString()}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={isPending}
                          onClick={() =>
                            runUnblock(blocked.invitationId, blocked.email)
                          }>
                          {isPending &&
                          activeActionKey ===
                            `unblock:${blocked.invitationId}` ? (
                            <Spinner data-icon="inline-start" />
                          ) : (
                            <RotateCcw data-icon="inline-start" />
                          )}
                          Unblock
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
