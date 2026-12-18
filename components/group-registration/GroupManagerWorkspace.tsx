"use client";

import { Users } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { GroupMembersTable } from "@/components/group-registration/GroupMembersTable";
import { GroupQRCodeCard } from "@/components/group-registration/GroupQRCodeCard";
import { GroupSettingsForm } from "@/components/group-registration/GroupSettingsForm";
import { Badge } from "@/components/ui/badge";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { GroupRegistrationSummary } from "@/types/schemas/groupRegistrationOrg";

interface GroupManagerWorkspaceProps {
  initialGroups: GroupRegistrationSummary[];
  initialSelectedGroupId?: string;
}

export function GroupManagerWorkspace({
  initialGroups,
  initialSelectedGroupId,
}: GroupManagerWorkspaceProps) {
  const router = useRouter();
  const [selectedGroupId, setSelectedGroupId] = useState<string>(
    initialSelectedGroupId ?? initialGroups[0]?.id ?? "",
  );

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

  const handleRefresh = () => {
    router.refresh();
  };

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

      <Tabs defaultValue="invite" className="w-full">
        <TabsList>
          <TabsTrigger value="invite">Invite & QR Code</TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
          <TabsTrigger value="members">
            Members ({activeGroup.members.length})
          </TabsTrigger>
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
            headCount={activeGroup.metadata.headCount}
            members={activeGroup.members}
            onMemberRemoved={handleRefresh}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
