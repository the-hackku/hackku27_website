"use client";

import { Maximize2, QrCode, Trash2, Users } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  assignGroupManager,
  removeGroupManager,
} from "@/app/actions/groupRegistration/members";
import { GroupMembersTable } from "@/components/group-registration/GroupMembersTable";
import { GroupProjectorOverlay } from "@/components/group-registration/GroupProjectorOverlay";
import { GroupQRCodeCard } from "@/components/group-registration/GroupQRCodeCard";
import { GroupSettingsForm } from "@/components/group-registration/GroupSettingsForm";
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
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { GroupRegistrationSummary } from "@/types/schemas/groupRegistrationOrg";

interface GroupManagerWorkspaceProps {
  initialGroups: GroupRegistrationSummary[];
  initialSelectedGroupId?: string;
  canManageManagers?: boolean;
}

export function GroupManagerWorkspace({
  initialGroups,
  initialSelectedGroupId,
  canManageManagers = false,
}: GroupManagerWorkspaceProps) {
  const router = useRouter();
  const [selectedGroupId, setSelectedGroupId] = useState<string>(
    initialSelectedGroupId ?? initialGroups[0]?.id ?? "",
  );
  const [projectorOpen, setProjectorOpen] = useState(false);
  const [managerEmail, setManagerEmail] = useState("");
  const [isManagerPending, startManagerTransition] = useTransition();

  const handleRefresh = useCallback(() => {
    router.refresh();
  }, [router]);

  const handleCloseProjector = useCallback(() => {
    setProjectorOpen(false);
  }, []);

  if (initialGroups.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Users />
          </EmptyMedia>
          <EmptyTitle>No Assigned Group Registrations</EmptyTitle>
          <EmptyDescription>
            You are not currently assigned as a manager for any group
            registrations. Contact a HackKU organizer if you need access.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  const activeGroup =
    initialGroups.find((g) => g.id === selectedGroupId) ?? initialGroups[0];

  const handleAssignManager = (event: React.FormEvent) => {
    event.preventDefault();
    startManagerTransition(async () => {
      const result = await assignGroupManager(activeGroup.id, managerEmail);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success("Manager assigned.");
      setManagerEmail("");
      router.refresh();
    });
  };

  const handleRemoveManager = (memberId: string) => {
    startManagerTransition(async () => {
      const result = await removeGroupManager(activeGroup.id, memberId);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success("Manager removed.");
      router.refresh();
    });
  };

  const studentCountTotal =
    activeGroup.members.length + activeGroup.pendingRequests.length;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <h2 className="text-xl font-semibold">{activeGroup.name}</h2>
            <Badge variant="secondary">
              {activeGroup.metadata.registrationType === "visiting"
                ? "Visiting"
                : "Participating"}
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            {activeGroup.metadata.headCount !== undefined
              ? `${activeGroup.members.length} / ${activeGroup.metadata.headCount} students joined`
              : `${activeGroup.members.length} student${activeGroup.members.length === 1 ? "" : "s"} joined`}
          </p>
        </div>

        {initialGroups.length > 1 ? (
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">Group:</span>
            <Select
              value={activeGroup.id}
              onValueChange={(val) => {
                if (val) {
                  setSelectedGroupId(val);
                }
              }}>
              <SelectTrigger className="w-72">
                <SelectValue placeholder="Select a group" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {initialGroups.map((group) => (
                    <SelectItem key={group.id} value={group.id}>
                      {group.name} ({group.metadata.registrationType})
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        ) : null}
      </div>

      {/* Action button row above tab bar */}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => setProjectorOpen(true)}>
          <Maximize2 data-icon="inline-start" />
          Projector View
        </Button>

        <Dialog>
          <DialogTrigger render={<Button variant="outline" size="sm" />}>
            <QrCode data-icon="inline-start" />
            Group Check-In
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Group Check-In — {activeGroup.name}</DialogTitle>
              <DialogDescription>
                Present this check-in code to HackKU volunteers when your group
                arrives.
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col items-center justify-center rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground">
              {/* TODO: Render QR code encoding activeGroup.id for volunteer group check-in */}
              Group check-in QR code coming soon.
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <GroupProjectorOverlay
        group={activeGroup}
        open={projectorOpen}
        onClose={handleCloseProjector}
      />

      <Tabs defaultValue="invite" className="w-full">
        <TabsList
          className={`grid w-full sm:inline-flex sm:w-fit ${
            canManageManagers ? "grid-cols-4" : "grid-cols-3"
          }`}>
          <TabsTrigger value="invite" className="text-xs sm:text-sm">
            Invite & QR
          </TabsTrigger>
          <TabsTrigger value="settings" className="text-xs sm:text-sm">
            Settings
          </TabsTrigger>
          <TabsTrigger value="members" className="text-xs sm:text-sm">
            Students ({studentCountTotal})
          </TabsTrigger>
          {canManageManagers ? (
            <TabsTrigger value="managers" className="text-xs sm:text-sm">
              Managers ({activeGroup.managers.length})
            </TabsTrigger>
          ) : null}
        </TabsList>

        <TabsContent value="invite" className="mt-4">
          <GroupQRCodeCard
            key={`qr-${activeGroup.id}-${activeGroup.slug}`}
            organizationId={activeGroup.id}
            groupName={activeGroup.name}
            slug={activeGroup.slug}
            onSlugRegenerated={handleRefresh}
          />
        </TabsContent>

        <TabsContent value="settings" className="mt-4">
          <GroupSettingsForm
            key={`settings-${activeGroup.id}-${JSON.stringify(activeGroup.metadata)}`}
            group={activeGroup}
            onUpdated={handleRefresh}
          />
        </TabsContent>

        <TabsContent value="members" className="mt-4">
          <GroupMembersTable
            organizationId={activeGroup.id}
            groupName={activeGroup.name}
            registrationType={activeGroup.metadata.registrationType}
            requireApproval={Boolean(activeGroup.metadata.requireApproval)}
            headCount={activeGroup.metadata.headCount}
            members={activeGroup.members}
            pendingRequests={activeGroup.pendingRequests}
            blockedUsers={activeGroup.blockedUsers}
            onMemberRemoved={handleRefresh}
            onRequestsChanged={handleRefresh}
          />
        </TabsContent>

        {canManageManagers ? (
          <TabsContent value="managers" className="mt-4">
            <Card>
              <CardHeader>
                <CardTitle>Group Managers</CardTitle>
                <CardDescription>
                  Assign teachers or group leaders (<code>org_manager</code>) to
                  manage <strong>{activeGroup.name}</strong>.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <form
                  onSubmit={handleAssignManager}
                  className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <Input
                    type="email"
                    placeholder="teacher@school.edu"
                    value={managerEmail}
                    onChange={(e) => setManagerEmail(e.target.value)}
                    required
                  />
                  <Button
                    type="submit"
                    disabled={isManagerPending || !managerEmail.trim()}>
                    {isManagerPending ? (
                      <Spinner data-icon="inline-start" />
                    ) : null}
                    Assign Manager
                  </Button>
                </form>

                <Separator />

                {activeGroup.managers.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No managers assigned yet.
                  </p>
                ) : (
                  <div className="flex flex-col gap-2">
                    {activeGroup.managers.map((mgr) => (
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
                          disabled={isManagerPending}
                          onClick={() => handleRemoveManager(mgr.memberId)}
                          aria-label={`Remove manager ${mgr.email}`}>
                          <Trash2 />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  );
}
