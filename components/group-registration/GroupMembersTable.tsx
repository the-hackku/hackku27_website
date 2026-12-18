"use client";

import { Trash2, Users } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { removeGroupMember } from "@/app/actions/groupRegistration/members";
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
import type {
  GroupMemberSummary,
  GroupRegistrationType,
} from "@/types/schemas/groupRegistrationOrg";

interface GroupMembersTableProps {
  organizationId: string;
  groupName: string;
  registrationType: GroupRegistrationType;
  headCount?: number;
  members: GroupMemberSummary[];
  onMemberRemoved?(memberId: string): void;
}

export function GroupMembersTable({
  organizationId,
  groupName,
  registrationType,
  headCount,
  members,
  onMemberRemoved,
}: GroupMembersTableProps) {
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const handleRemove = (memberId: string) => {
    setRemovingId(memberId);
    startTransition(async () => {
      const result = await removeGroupMember(organizationId, memberId);
      setRemovingId(null);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success("Member removed from group registration.");
      onMemberRemoved?.(memberId);
    });
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-2">
          <div>
            <CardTitle>Group Members</CardTitle>
            <CardDescription>
              Students who have joined <strong>{groupName}</strong>. Members
              cannot remove themselves.
            </CardDescription>
          </div>
          <Badge variant="secondary">
            {headCount !== undefined
              ? `${members.length} / ${headCount} members`
              : `${members.length} member${members.length === 1 ? "" : "s"}`}
          </Badge>
        </div>
      </CardHeader>
      <CardContent>
        {members.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Users />
              </EmptyMedia>
              <EmptyTitle>No members yet</EmptyTitle>
              <EmptyDescription>
                Share the invite link or QR code so students can join this
                group.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Email</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Joined</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {members.map((member) => {
                  const isRemovingThis =
                    isPending && removingId === member.memberId;
                  return (
                    <TableRow key={member.memberId}>
                      <TableCell className="font-medium">
                        {member.name || "—"}
                      </TableCell>
                      <TableCell>{member.email}</TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            member.isRegistered ? "default" : "secondary"
                          }>
                          {member.isRegistered ? "Registered" : "Pending"}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {new Date(member.joinedAt).toLocaleDateString()}
                      </TableCell>
                      <TableCell className="text-right">
                        <AlertDialog>
                          <AlertDialogTrigger
                            render={
                              <Button
                                variant="destructive"
                                size="sm"
                                disabled={isRemovingThis}
                              />
                            }>
                            {isRemovingThis ? (
                              <Spinner data-icon="inline-start" />
                            ) : (
                              <Trash2 data-icon="inline-start" />
                            )}
                            Remove
                          </AlertDialogTrigger>
                          <AlertDialogContent>
                            <AlertDialogHeader>
                              <AlertDialogTitle>
                                Remove {member.name || member.email}?
                              </AlertDialogTitle>
                              <AlertDialogDescription>
                                {registrationType === "visiting"
                                  ? "Removing this student will remove them from the visiting group and reset their visitor registration so they can join another group if needed."
                                  : "Removing this student will unlink them from this group and unlock any group-prefilled fields on their registration."}
                              </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                              <AlertDialogCancel>Cancel</AlertDialogCancel>
                              <AlertDialogAction
                                onClick={() => handleRemove(member.memberId)}>
                                Remove Member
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
      </CardContent>
    </Card>
  );
}
