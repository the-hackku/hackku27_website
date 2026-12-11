"use client";

import { format } from "date-fns";
import {
  FlaskConicalIcon,
  LockOpenIcon,
  SearchIcon,
  TrophyIcon,
  UserCheckIcon,
  UserPlusIcon,
  UsersIcon,
  UserXIcon,
} from "lucide-react";
import { useDeferredValue, useEffect, useId, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  adminSetJudgePresence,
  adminSetupJudgeInfo,
  adminUpdateJudgeAssignment,
  batchSetJudgePresence,
  batchSetupJudgeInfo,
  getJudgeJudgingDetails,
} from "@/app/actions/judging/admin/judges";
import { adminUnlockProject } from "@/app/actions/judging/admin/projects";
import { addRehearsalJudge } from "@/app/actions/judging/admin/rehearsal";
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
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
import type { EventTrack } from "@/db/schema";
import {
  type ActiveJudgeRow,
  type AllJudgeRow,
  formatDecimal,
  type JudgingChallengeRow,
  TRACK_LABELS,
} from "@/types/components/admin/judgingAdmin";

interface ActiveJudgesTabProps {
  judges: ActiveJudgeRow[];
  allJudges: AllJudgeRow[];
  rehearsalCandidates: Array<{
    id: string;
    name: string;
    email: string;
    role: string;
  }>;
  sponsorChallenges: JudgingChallengeRow[];
  isRehearsal: boolean;
  canManage: boolean;
  onMutated(): Promise<void>;
}

const ASSIGNMENT_FILTER_ITEMS = [
  { label: "All Assignments", value: "ALL" },
  { label: "General Track", value: "GENERAL" },
  { label: "Theme Track", value: "THEME" },
  { label: "Sponsor Judges", value: "SPONSOR" },
];

const ALL_JUDGES_PRESENCE_FILTER_ITEMS = [
  { label: "Not Checked In", value: "NOT_CHECKED_IN" },
  { label: "Checked In", value: "CHECKED_IN" },
  { label: "Needs Setup", value: "NEEDS_SETUP" },
  { label: "All Judges", value: "ALL" },
];

type JudgeJudgingDetailsData = Extract<
  Awaited<ReturnType<typeof getJudgeJudgingDetails>>,
  { success: true }
>["data"];

const COMPARISON_LABELS: Record<number, string> = {
  [-2]: "Much worse than prev (-2)",
  [-1]: "Worse than prev (-1)",
  1: "Better than prev (+1)",
  2: "Much better than prev (+2)",
};

const DEMO_BADGE = (
  <Badge variant="secondary" className="text-[10px]">
    Demo
  </Badge>
);
const UNASSIGNED_BADGE = <Badge variant="outline">Unassigned</Badge>;
const WAITING_SPAN = <span className="text-muted-foreground">Waiting</span>;
const PODIUM_STATUS_BADGE = {
  submitted: <Badge variant="default">Submitted</Badge>,
  pending: <Badge variant="outline">Pending</Badge>,
};
const STARTS_IN_MAIN_EXPO_SPAN = (
  <span className="text-muted-foreground">Starts in Main Expo</span>
);
const NA_SPAN = <span className="text-xs text-muted-foreground">N/A</span>;
const CHECKED_IN_BADGE = <Badge variant="default">Checked In</Badge>;
const NOT_CHECKED_IN_BADGE = <Badge variant="secondary">Not Checked In</Badge>;

const MAX_REHEARSAL_CANDIDATES_SHOWN = 50;

export function ActiveJudgesTab({
  judges,
  allJudges,
  rehearsalCandidates,
  sponsorChallenges,
  isRehearsal,
  canManage,
  onMutated,
}: ActiveJudgesTabProps) {
  const [search, setSearch] = useState("");
  const [assignmentFilter, setAssignmentFilter] = useState<string>("ALL");

  const [allJudgesSearch, setAllJudgesSearch] = useState("");
  const [presenceFilter, setPresenceFilter] =
    useState<string>("NOT_CHECKED_IN");

  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [judgeDetails, setJudgeDetails] =
    useState<JudgeJudgingDetailsData | null>(null);

  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [setupAssignment, setSetupAssignment] =
    useState<string>("TRACK:GENERAL");
  const [setupCheckInNow, setSetupCheckInNow] = useState(false);
  const setupCheckInSwitchId = useId();

  const [selectedActiveIds, setSelectedActiveIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [selectedAllUserIds, setSelectedAllUserIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [batchSetupOpen, setBatchSetupOpen] = useState(false);
  const [batchSetupAssignment, setBatchSetupAssignment] =
    useState<string>("TRACK:GENERAL");
  const [batchSetupCheckInNow, setBatchSetupCheckInNow] = useState(false);
  const batchSetupSwitchId = useId();

  const [editAssignment, setEditAssignment] = useState<string>("TRACK:GENERAL");

  const [addRehearsalOpen, setAddRehearsalOpen] = useState(false);
  const [rehearsalUserSearch, setRehearsalUserSearch] = useState("");
  const [rehearsalSelectedUserId, setRehearsalSelectedUserId] = useState<
    string | null
  >(null);
  const [rehearsalAssignment, setRehearsalAssignment] =
    useState<string>("TRACK:GENERAL");
  const [rehearsalCheckInNow, setRehearsalCheckInNow] = useState(true);
  const rehearsalCheckInSwitchId = useId();

  const deferredSearch = useDeferredValue(search);
  const deferredAllJudgesSearch = useDeferredValue(allJudgesSearch);
  const deferredRehearsalUserSearch = useDeferredValue(rehearsalUserSearch);

  const allJudgesByUserId = useMemo(
    () => new Map(allJudges.map((j) => [j.userId, j])),
    [allJudges],
  );

  const selectedJudge: AllJudgeRow | null = selectedUserId
    ? (allJudgesByUserId.get(selectedUserId) ?? null)
    : null;
  const selectedJudgeInfoId = selectedJudge?.judgeInfoId ?? null;

  useEffect(() => {
    if (!selectedJudge) {
      return;
    }
    if (selectedJudge.sponsorAssignment) {
      setEditAssignment(`SPONSOR:${selectedJudge.sponsorAssignment.id}`);
    } else if (selectedJudge.track === "THEME") {
      setEditAssignment("TRACK:THEME");
    } else {
      setEditAssignment("TRACK:GENERAL");
    }
  }, [selectedJudge]);

  const setupAssignmentItems = useMemo(
    () => [
      { label: "Track: General", value: "TRACK:GENERAL" },
      { label: "Track: Theme", value: "TRACK:THEME" },
      ...sponsorChallenges.map((challenge) => ({
        label: `Sponsor: ${challenge.name}`,
        value: `SPONSOR:${challenge.id}`,
      })),
    ],
    [sponsorChallenges],
  );

  useEffect(() => {
    if (!selectedJudgeInfoId) {
      setJudgeDetails(null);
      setDetailsError(null);
      setDetailsLoading(false);
      return;
    }

    let cancelled = false;
    setDetailsLoading(true);
    setDetailsError(null);
    setJudgeDetails(null);

    getJudgeJudgingDetails({ judgeInfoId: selectedJudgeInfoId })
      .then((result) => {
        if (cancelled) {
          return;
        }
        if (!result.success) {
          setDetailsError(result.error);
          return;
        }
        setJudgeDetails(result.data);
      })
      .catch(() => {
        if (!cancelled) {
          setDetailsError("Failed to load judge details.");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setDetailsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [selectedJudgeInfoId]);

  const filteredJudges = useMemo(() => {
    const normalizedSearch = deferredSearch.trim().toLowerCase();
    return judges.filter((judge) => {
      if (assignmentFilter === "GENERAL" && judge.track !== "GENERAL") {
        return false;
      }
      if (assignmentFilter === "THEME" && judge.track !== "THEME") {
        return false;
      }
      if (assignmentFilter === "SPONSOR" && !judge.sponsorAssignment) {
        return false;
      }
      if (normalizedSearch.length === 0) {
        return true;
      }
      return (
        judge.name.toLowerCase().includes(normalizedSearch) ||
        (judge.email?.toLowerCase().includes(normalizedSearch) ?? false) ||
        (judge.sponsorAssignment?.name
          .toLowerCase()
          .includes(normalizedSearch) ??
          false) ||
        (judge.currentlyJudgingProject?.name
          .toLowerCase()
          .includes(normalizedSearch) ??
          false) ||
        (judge.currentlyJudgingProject?.location
          ?.toLowerCase()
          .includes(normalizedSearch) ??
          false)
      );
    });
  }, [judges, assignmentFilter, deferredSearch]);

  const filteredAllJudges = useMemo(() => {
    const normalizedAllSearch = deferredAllJudgesSearch.trim().toLowerCase();
    return allJudges.filter((judge) => {
      if (presenceFilter === "NOT_CHECKED_IN" && judge.isPresent === true) {
        return false;
      }
      if (presenceFilter === "CHECKED_IN" && judge.isPresent !== true) {
        return false;
      }
      if (presenceFilter === "NEEDS_SETUP" && judge.judgeInfoId !== null) {
        return false;
      }
      if (normalizedAllSearch.length === 0) {
        return true;
      }
      return (
        judge.name.toLowerCase().includes(normalizedAllSearch) ||
        (judge.email?.toLowerCase().includes(normalizedAllSearch) ?? false) ||
        judge.role.toLowerCase().includes(normalizedAllSearch) ||
        (judge.sponsorAssignment?.name
          .toLowerCase()
          .includes(normalizedAllSearch) ??
          false) ||
        (judge.track?.toLowerCase().includes(normalizedAllSearch) ?? false)
      );
    });
  }, [allJudges, presenceFilter, deferredAllJudgesSearch]);

  const filteredRehearsalCandidates = useMemo(() => {
    if (!addRehearsalOpen) {
      return [];
    }
    const q = deferredRehearsalUserSearch.trim().toLowerCase();
    const matches: ActiveJudgesTabProps["rehearsalCandidates"] = [];
    for (const u of rehearsalCandidates) {
      if (
        q.length === 0 ||
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.role.toLowerCase().includes(q)
      ) {
        matches.push(u);
        if (matches.length >= MAX_REHEARSAL_CANDIDATES_SHOWN) {
          break;
        }
      }
    }
    return matches;
  }, [addRehearsalOpen, rehearsalCandidates, deferredRehearsalUserSearch]);

  function openJudgeDialog(userId: string) {
    setSetupAssignment("TRACK:GENERAL");
    setSetupCheckInNow(false);
    setSelectedUserId(userId);
  }

  const allActiveVisibleSelected =
    filteredJudges.length > 0 &&
    filteredJudges.every((j) => selectedActiveIds.has(j.judgeInfoId));

  const allJudgesVisibleSelected =
    filteredAllJudges.length > 0 &&
    filteredAllJudges.every((j) => selectedAllUserIds.has(j.userId));

  const { selectedAllJudgeInfoIds, selectedAllMissingProfileUserIds } =
    useMemo(() => {
      const judgeInfoIds: string[] = [];
      const missingProfileUserIds: string[] = [];
      for (const userId of selectedAllUserIds) {
        const judge = allJudgesByUserId.get(userId);
        if (!judge) {
          continue;
        }
        if (judge.judgeInfoId !== null) {
          judgeInfoIds.push(judge.judgeInfoId);
        } else {
          missingProfileUserIds.push(judge.userId);
        }
      }
      return {
        selectedAllJudgeInfoIds: judgeInfoIds,
        selectedAllMissingProfileUserIds: missingProfileUserIds,
      };
    }, [selectedAllUserIds, allJudgesByUserId]);

  async function handleBatchPresence(
    judgeInfoIds: string[],
    nextPresent: boolean,
    clearSelection: () => void,
  ) {
    if (judgeInfoIds.length === 0) {
      toast.error("No selected judges have a judge profile yet.");
      return;
    }
    setActionBusy(nextPresent ? "batch-checkin" : "batch-checkout");
    try {
      const result = await batchSetJudgePresence({
        judgeInfoIds,
        isPresent: nextPresent,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(
        `${nextPresent ? "Checked in" : "Checked out"} ${result.count} judge(s).`,
      );
      clearSelection();
      await onMutated();
    } catch {
      toast.error("Failed to update judge presence.");
    } finally {
      setActionBusy(null);
    }
  }

  async function handleBatchCreateProfiles() {
    if (selectedAllMissingProfileUserIds.length === 0) {
      toast.error("All selected users already have judge profiles.");
      return;
    }
    setActionBusy("batch-setup");
    try {
      const track = batchSetupAssignment.startsWith("TRACK:")
        ? (batchSetupAssignment.slice("TRACK:".length) as EventTrack)
        : null;
      const sponsorAssignmentId = batchSetupAssignment.startsWith("SPONSOR:")
        ? batchSetupAssignment.slice("SPONSOR:".length)
        : null;

      const result = await batchSetupJudgeInfo({
        userIds: selectedAllMissingProfileUserIds,
        track,
        sponsorAssignmentId,
        isPresent: batchSetupCheckInNow,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(`Created judge profiles for ${result.count} user(s).`);
      setBatchSetupOpen(false);
      setSelectedAllUserIds(new Set());
      await onMutated();
    } catch {
      toast.error("Failed to create judge profiles.");
    } finally {
      setActionBusy(null);
    }
  }

  async function handleUnlock(projectId: string, projectName: string) {
    setActionBusy("unlock");
    try {
      const result = await adminUnlockProject({ projectId });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(`Released table lock for ${projectName}.`);
      await onMutated();
    } catch {
      toast.error("Failed to release table lock.");
    } finally {
      setActionBusy(null);
    }
  }

  async function handleSetPresence(
    judgeInfoId: string,
    judgeName: string,
    nextPresent: boolean,
  ) {
    setActionBusy("presence");
    try {
      const result = await adminSetJudgePresence({
        judgeInfoId,
        isPresent: nextPresent,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(
        nextPresent ? `Checked in ${judgeName}.` : `Checked out ${judgeName}.`,
      );
      await onMutated();
    } catch {
      toast.error("Failed to update judge check-in status.");
    } finally {
      setActionBusy(null);
    }
  }

  async function handleUpdateAssignment(
    judgeInfoId: string,
    judgeName: string,
  ) {
    setActionBusy("edit-assignment");
    try {
      const track = editAssignment.startsWith("TRACK:")
        ? (editAssignment.slice("TRACK:".length) as EventTrack)
        : null;
      const sponsorAssignmentId = editAssignment.startsWith("SPONSOR:")
        ? editAssignment.slice("SPONSOR:".length)
        : null;

      const result = await adminUpdateJudgeAssignment({
        judgeInfoId,
        track,
        sponsorAssignmentId,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(`Updated assignment for ${judgeName}.`);
      await onMutated();
    } catch {
      toast.error("Failed to update judge assignment.");
    } finally {
      setActionBusy(null);
    }
  }

  async function handleAddRehearsalJudge() {
    if (!rehearsalSelectedUserId) {
      toast.error("Select a user first.");
      return;
    }
    setActionBusy("add-rehearsal-judge");
    try {
      const track = rehearsalAssignment.startsWith("TRACK:")
        ? (rehearsalAssignment.slice("TRACK:".length) as EventTrack)
        : null;
      const sponsorAssignmentId = rehearsalAssignment.startsWith("SPONSOR:")
        ? rehearsalAssignment.slice("SPONSOR:".length)
        : null;

      const result = await addRehearsalJudge({
        userId: rehearsalSelectedUserId,
        track,
        sponsorAssignmentId,
        isPresent: rehearsalCheckInNow,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success("Added rehearsal judge.");
      setAddRehearsalOpen(false);
      setRehearsalSelectedUserId(null);
      setRehearsalUserSearch("");
      await onMutated();
    } catch {
      toast.error("Failed to add rehearsal judge.");
    } finally {
      setActionBusy(null);
    }
  }

  async function handleSetupJudge(userId: string, userName: string) {
    setActionBusy("setup");
    try {
      const track = setupAssignment.startsWith("TRACK:")
        ? (setupAssignment.slice("TRACK:".length) as EventTrack)
        : null;
      const sponsorAssignmentId = setupAssignment.startsWith("SPONSOR:")
        ? setupAssignment.slice("SPONSOR:".length)
        : null;

      const result = await adminSetupJudgeInfo({
        userId,
        track,
        sponsorAssignmentId,
        isPresent: setupCheckInNow,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(`Set up judge profile for ${userName}.`);
      await onMutated();
    } catch {
      toast.error("Failed to set up judge profile.");
    } finally {
      setActionBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-col gap-1">
              <CardTitle className="flex items-center gap-2">
                <UserCheckIcon className="size-5 text-muted-foreground" />
                Checked-In Judges ({filteredJudges.length})
              </CardTitle>
              <CardDescription>
                Click any judge to view their full judging history, release a
                table lock, or check them out.
              </CardDescription>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="relative">
                <SearchIcon className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search judge or project..."
                  className="w-full pl-8 sm:w-56"
                />
              </div>
              <Select
                items={ASSIGNMENT_FILTER_ITEMS}
                value={assignmentFilter}
                onValueChange={(value) => {
                  if (value) {
                    setAssignmentFilter(value);
                  }
                }}>
                <SelectTrigger className="w-full sm:w-44">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {ASSIGNMENT_FILTER_ITEMS.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={
                  !canManage ||
                  selectedActiveIds.size === 0 ||
                  actionBusy !== null
                }
                onClick={() =>
                  handleBatchPresence(Array.from(selectedActiveIds), true, () =>
                    setSelectedActiveIds(new Set()),
                  )
                }>
                <UserCheckIcon data-icon="inline-start" />
                Check-in
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={
                  !canManage ||
                  selectedActiveIds.size === 0 ||
                  actionBusy !== null
                }
                onClick={() =>
                  handleBatchPresence(
                    Array.from(selectedActiveIds),
                    false,
                    () => setSelectedActiveIds(new Set()),
                  )
                }>
                <UserXIcon data-icon="inline-start" />
                Check-out
              </Button>
            </div>
            <span className="text-xs text-muted-foreground tabular-nums">
              {selectedActiveIds.size} selected
            </span>
          </div>
        </CardHeader>
        <CardContent>
          {filteredJudges.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              No checked-in judges match the current filters.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10">
                    <Checkbox
                      aria-label="Select all checked-in judges"
                      checked={allActiveVisibleSelected}
                      onCheckedChange={() => {
                        setSelectedActiveIds((prev) => {
                          const next = new Set(prev);
                          if (allActiveVisibleSelected) {
                            for (const j of filteredJudges) {
                              next.delete(j.judgeInfoId);
                            }
                          } else {
                            for (const j of filteredJudges) {
                              next.add(j.judgeInfoId);
                            }
                          }
                          return next;
                        });
                      }}
                    />
                  </TableHead>
                  <TableHead>Judge</TableHead>
                  <TableHead>Assignment</TableHead>
                  <TableHead>Current Table</TableHead>
                  <TableHead className="text-right">Reviewed</TableHead>
                  <TableHead className="text-right">Flags</TableHead>
                  <TableHead>Top-4 Podium</TableHead>
                  <TableHead>Activity Summary</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredJudges.map((judge) => {
                  const currentProject = judge.currentlyJudgingProject;

                  return (
                    <TableRow
                      key={judge.judgeInfoId}
                      className="cursor-pointer [content-visibility:auto] [contain-intrinsic-size:auto_56px]"
                      onClick={() => {
                        if (judge.userId) {
                          openJudgeDialog(judge.userId);
                        }
                      }}>
                      <TableCell onClick={(e) => e.stopPropagation()}>
                        <Checkbox
                          aria-label={`Select ${judge.name}`}
                          checked={selectedActiveIds.has(judge.judgeInfoId)}
                          onCheckedChange={() =>
                            setSelectedActiveIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(judge.judgeInfoId)) {
                                next.delete(judge.judgeInfoId);
                              } else {
                                next.add(judge.judgeInfoId);
                              }
                              return next;
                            })
                          }
                        />
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col">
                          <span className="flex items-center gap-1.5 font-medium">
                            {judge.name}
                            {judge.isDemo ? DEMO_BADGE : null}
                          </span>
                          {judge.email ? (
                            <span className="text-xs text-muted-foreground">
                              {judge.email}
                            </span>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {judge.track ? (
                            <Badge variant="outline">
                              {TRACK_LABELS[judge.track]}
                            </Badge>
                          ) : null}
                          {judge.sponsorAssignment ? (
                            <Badge variant="secondary">
                              Sponsor: {judge.sponsorAssignment.name}
                            </Badge>
                          ) : null}
                          {!(judge.track || judge.sponsorAssignment)
                            ? UNASSIGNED_BADGE
                            : null}
                        </div>
                      </TableCell>
                      <TableCell>
                        {currentProject ? (
                          <div className="flex flex-col">
                            <span className="font-medium">
                              {currentProject.name}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              Table {currentProject.location ?? "TBD"} · Ends{" "}
                              {currentProject.judgeLockExpiresAt
                                ? format(
                                    new Date(currentProject.judgeLockExpiresAt),
                                    "pp",
                                  )
                                : "—"}
                            </span>
                          </div>
                        ) : (
                          WAITING_SPAN
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {judge.completedVisits}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {judge.flagCount}
                      </TableCell>
                      <TableCell>
                        {
                          PODIUM_STATUS_BADGE[
                            judge.isPodiumLocked ? "submitted" : "pending"
                          ]
                        }
                      </TableCell>
                      <TableCell className="text-xs tabular-nums">
                        {judge.algorithmData ? (
                          <span>
                            {judge.algorithmData.comparisonCount} comparisons ·
                            Consistency{" "}
                            {formatDecimal(judge.algorithmData.gamma)} · Scoring
                            bias{" "}
                            {judge.algorithmData.challengeLeniency >= 0
                              ? "+"
                              : ""}
                            {formatDecimal(
                              judge.algorithmData.challengeLeniency,
                            )}
                          </span>
                        ) : (
                          STARTS_IN_MAIN_EXPO_SPAN
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-col gap-1">
              <CardTitle className="flex items-center gap-2">
                <UsersIcon className="size-5 text-muted-foreground" />
                All Judges ({filteredAllJudges.length})
              </CardTitle>
              <CardDescription>
                Everyone with judging permissions. Click any user to set up
                their judge profile, manually check them in or out, or inspect
                their judging history.
              </CardDescription>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="relative">
                <SearchIcon className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
                <Input
                  value={allJudgesSearch}
                  onChange={(e) => setAllJudgesSearch(e.target.value)}
                  placeholder="Search name, email, role..."
                  className="w-full pl-8 sm:w-56"
                />
              </div>
              <Select
                items={ALL_JUDGES_PRESENCE_FILTER_ITEMS}
                value={presenceFilter}
                onValueChange={(value) => {
                  if (value) {
                    setPresenceFilter(value);
                  }
                }}>
                <SelectTrigger className="w-full sm:w-44">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {ALL_JUDGES_PRESENCE_FILTER_ITEMS.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              {isRehearsal ? (
                <Button
                  variant="outline"
                  disabled={!canManage}
                  onClick={() => {
                    setRehearsalUserSearch("");
                    setRehearsalSelectedUserId(null);
                    setRehearsalAssignment("TRACK:GENERAL");
                    setRehearsalCheckInNow(true);
                    setAddRehearsalOpen(true);
                  }}>
                  <FlaskConicalIcon data-icon="inline-start" />
                  Add Rehearsal Judge
                </Button>
              ) : null}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="default"
                size="sm"
                disabled={
                  !canManage ||
                  selectedAllJudgeInfoIds.length === 0 ||
                  actionBusy !== null
                }
                onClick={() =>
                  handleBatchPresence(selectedAllJudgeInfoIds, true, () =>
                    setSelectedAllUserIds(new Set()),
                  )
                }>
                <UserCheckIcon data-icon="inline-start" />
                Check-in
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={
                  !canManage ||
                  selectedAllJudgeInfoIds.length === 0 ||
                  actionBusy !== null
                }
                onClick={() =>
                  handleBatchPresence(selectedAllJudgeInfoIds, false, () =>
                    setSelectedAllUserIds(new Set()),
                  )
                }>
                <UserXIcon data-icon="inline-start" />
                Check-out
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={
                  !canManage ||
                  selectedAllMissingProfileUserIds.length === 0 ||
                  actionBusy !== null
                }
                onClick={() => {
                  setBatchSetupAssignment("TRACK:GENERAL");
                  setBatchSetupCheckInNow(false);
                  setBatchSetupOpen(true);
                }}>
                <UserPlusIcon data-icon="inline-start" />
                Create Profile
              </Button>
            </div>
            <span className="text-xs text-muted-foreground tabular-nums">
              {selectedAllUserIds.size} selected
            </span>
          </div>
        </CardHeader>
        <CardContent>
          {filteredAllJudges.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              No judges match the current filters.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10">
                    <Checkbox
                      aria-label="Select all visible judges"
                      checked={allJudgesVisibleSelected}
                      onCheckedChange={() => {
                        setSelectedAllUserIds((prev) => {
                          const next = new Set(prev);
                          if (allJudgesVisibleSelected) {
                            for (const j of filteredAllJudges) {
                              next.delete(j.userId);
                            }
                          } else {
                            for (const j of filteredAllJudges) {
                              next.add(j.userId);
                            }
                          }
                          return next;
                        });
                      }}
                    />
                  </TableHead>
                  <TableHead>Judge</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Assignment</TableHead>
                  <TableHead>Check-In</TableHead>
                  <TableHead className="text-right">Reviewed</TableHead>
                  <TableHead className="text-right">Flags</TableHead>
                  <TableHead>Top-4 Podium</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredAllJudges.map((judge) => {
                  const hasProfile = judge.judgeInfoId !== null;

                  return (
                    <TableRow
                      key={judge.userId}
                      className="cursor-pointer [content-visibility:auto] [contain-intrinsic-size:auto_56px]"
                      onClick={() => openJudgeDialog(judge.userId)}>
                      <TableCell onClick={(e) => e.stopPropagation()}>
                        <Checkbox
                          aria-label={`Select ${judge.name}`}
                          checked={selectedAllUserIds.has(judge.userId)}
                          onCheckedChange={() =>
                            setSelectedAllUserIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(judge.userId)) {
                                next.delete(judge.userId);
                              } else {
                                next.add(judge.userId);
                              }
                              return next;
                            })
                          }
                        />
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col">
                          <span className="flex items-center gap-1.5 font-medium">
                            {judge.name}
                            {judge.isDemo ? DEMO_BADGE : null}
                          </span>
                          {judge.email ? (
                            <span className="text-xs text-muted-foreground">
                              {judge.email}
                            </span>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className="capitalize">
                          {judge.role}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {!hasProfile ? (
                          NA_SPAN
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {judge.track ? (
                              <Badge variant="outline">
                                {TRACK_LABELS[judge.track]}
                              </Badge>
                            ) : null}
                            {judge.sponsorAssignment ? (
                              <Badge variant="secondary">
                                Sponsor: {judge.sponsorAssignment.name}
                              </Badge>
                            ) : null}
                            {!(judge.track || judge.sponsorAssignment)
                              ? UNASSIGNED_BADGE
                              : null}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        {!hasProfile
                          ? NA_SPAN
                          : judge.isPresent
                            ? CHECKED_IN_BADGE
                            : NOT_CHECKED_IN_BADGE}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {hasProfile ? (
                          judge.completedVisits
                        ) : (
                          <span className="text-xs text-muted-foreground">
                            N/A
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {hasProfile ? (
                          judge.flagCount
                        ) : (
                          <span className="text-xs text-muted-foreground">
                            N/A
                          </span>
                        )}
                      </TableCell>
                      <TableCell>
                        {!hasProfile
                          ? NA_SPAN
                          : PODIUM_STATUS_BADGE[
                              judge.isPodiumLocked ? "submitted" : "pending"
                            ]}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={selectedJudge !== null}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedUserId(null);
          }
        }}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
          {selectedJudge ? (
            selectedJudge.judgeInfoId === null ? (
              <>
                <DialogHeader>
                  <div className="flex flex-wrap items-center gap-2">
                    <DialogTitle>{selectedJudge.name}</DialogTitle>
                    <Badge variant="outline" className="capitalize">
                      {selectedJudge.role}
                    </Badge>
                    <Badge variant="secondary">Profile Not Set Up</Badge>
                  </div>
                  <DialogDescription>
                    {selectedJudge.email ?? "No email on file"}
                  </DialogDescription>
                </DialogHeader>

                <div className="flex flex-col gap-4 text-sm">
                  <p className="text-muted-foreground">
                    This user has judging permissions, but does not have a judge
                    profile configured yet. Set up their track or sponsor
                    assignment below so they can participate in judging.
                  </p>

                  <FieldGroup>
                    <Field>
                      <FieldLabel>Judge Assignment</FieldLabel>
                      <Select
                        items={setupAssignmentItems}
                        disabled={!canManage || actionBusy !== null}
                        value={setupAssignment}
                        onValueChange={(value) => {
                          if (value) {
                            setSetupAssignment(value);
                          }
                        }}>
                        <SelectTrigger className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            {setupAssignmentItems.map((item) => (
                              <SelectItem key={item.value} value={item.value}>
                                {item.label}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    </Field>

                    <div className="flex items-center justify-between rounded-lg border p-3">
                      <div className="flex flex-col gap-0.5">
                        <Label
                          htmlFor={setupCheckInSwitchId}
                          className="cursor-pointer">
                          Check In Immediately
                        </Label>
                        <p className="text-xs text-muted-foreground">
                          Mark this judge as present right away after creating
                          their profile.
                        </p>
                      </div>
                      <Switch
                        id={setupCheckInSwitchId}
                        disabled={!canManage || actionBusy !== null}
                        checked={setupCheckInNow}
                        onCheckedChange={(checked) =>
                          setSetupCheckInNow(checked)
                        }
                      />
                    </div>
                  </FieldGroup>
                </div>

                <DialogFooter>
                  <Button
                    variant="outline"
                    disabled={actionBusy !== null}
                    onClick={() => setSelectedUserId(null)}>
                    Close
                  </Button>
                  <Button
                    disabled={!canManage || actionBusy !== null}
                    onClick={() =>
                      handleSetupJudge(selectedJudge.userId, selectedJudge.name)
                    }>
                    {actionBusy === "setup" ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <UserPlusIcon data-icon="inline-start" />
                    )}
                    Set Up Judge Profile
                  </Button>
                </DialogFooter>
              </>
            ) : (
              <>
                <DialogHeader>
                  <div className="flex flex-wrap items-center gap-2">
                    <DialogTitle>{selectedJudge.name}</DialogTitle>
                    {selectedJudge.track ? (
                      <Badge variant="outline">
                        {TRACK_LABELS[selectedJudge.track]}
                      </Badge>
                    ) : null}
                    {selectedJudge.sponsorAssignment ? (
                      <Badge variant="secondary">
                        Sponsor: {selectedJudge.sponsorAssignment.name}
                      </Badge>
                    ) : null}
                    {selectedJudge.isPresent ? (
                      <Badge variant="default">Checked In</Badge>
                    ) : (
                      <Badge variant="secondary">Not Checked In</Badge>
                    )}
                    {selectedJudge.isPodiumLocked ? (
                      <Badge variant="default">Podium Submitted</Badge>
                    ) : (
                      <Badge variant="outline">Podium Pending</Badge>
                    )}
                  </div>
                  <DialogDescription>
                    {selectedJudge.email ?? "No email on file"}
                  </DialogDescription>
                </DialogHeader>

                <div className="flex flex-col gap-5 text-sm">
                  <div className="grid grid-cols-2 gap-3 rounded-md border bg-muted/30 p-3 sm:grid-cols-4">
                    <div className="flex flex-col">
                      <span className="text-xs text-muted-foreground">
                        Reviewed
                      </span>
                      <span className="text-base font-semibold tabular-nums">
                        {selectedJudge.completedVisits ?? 0}
                      </span>
                    </div>
                    <div className="flex flex-col">
                      <span className="text-xs text-muted-foreground">
                        Flags
                      </span>
                      <span className="text-base font-semibold tabular-nums">
                        {selectedJudge.flagCount ?? 0}
                      </span>
                    </div>
                    <div className="flex flex-col">
                      <span className="text-xs text-muted-foreground">
                        Comparisons
                      </span>
                      <span className="text-base font-semibold tabular-nums">
                        {selectedJudge.algorithmData
                          ? selectedJudge.algorithmData.comparisonCount
                          : "—"}
                      </span>
                    </div>
                    <div className="flex flex-col">
                      <span className="text-xs text-muted-foreground">
                        Consistency / Bias
                      </span>
                      <span className="text-base font-semibold tabular-nums">
                        {selectedJudge.algorithmData
                          ? `${formatDecimal(selectedJudge.algorithmData.gamma)} / ${
                              selectedJudge.algorithmData.challengeLeniency >= 0
                                ? "+"
                                : ""
                            }${formatDecimal(
                              selectedJudge.algorithmData.challengeLeniency,
                            )}`
                          : "—"}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-col gap-2 rounded-md border p-3">
                    <FieldLabel>Edit Judge Assignment</FieldLabel>
                    <div className="flex flex-wrap items-center gap-2">
                      <Select
                        items={setupAssignmentItems}
                        disabled={!canManage || actionBusy !== null}
                        value={editAssignment}
                        onValueChange={(value) => {
                          if (value) {
                            setEditAssignment(value);
                          }
                        }}>
                        <SelectTrigger className="w-full sm:w-64">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            {setupAssignmentItems.map((item) => (
                              <SelectItem key={item.value} value={item.value}>
                                {item.label}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!canManage || actionBusy !== null}
                        onClick={() => {
                          if (selectedJudge.judgeInfoId) {
                            handleUpdateAssignment(
                              selectedJudge.judgeInfoId,
                              selectedJudge.name,
                            );
                          }
                        }}>
                        {actionBusy === "edit-assignment" ? (
                          <Spinner data-icon="inline-start" />
                        ) : null}
                        Save Assignment
                      </Button>
                    </div>
                  </div>

                  {selectedJudge.currentlyJudgingProject ? (
                    <div className="rounded-md border p-3">
                      <span className="text-xs font-medium text-muted-foreground">
                        Currently Judging
                      </span>
                      <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-medium">
                            {selectedJudge.currentlyJudgingProject.name}
                          </span>
                          <span className="ml-2 text-xs text-muted-foreground">
                            Table{" "}
                            {selectedJudge.currentlyJudgingProject.location ??
                              "TBD"}{" "}
                            · Lock ends{" "}
                            {selectedJudge.currentlyJudgingProject
                              .judgeLockExpiresAt
                              ? format(
                                  new Date(
                                    selectedJudge.currentlyJudgingProject
                                      .judgeLockExpiresAt,
                                  ),
                                  "pp",
                                )
                              : "—"}
                          </span>
                        </div>
                      </div>
                    </div>
                  ) : null}

                  {detailsLoading ? (
                    <div className="flex items-center justify-center gap-2 py-8 text-muted-foreground">
                      <Spinner />
                      <span>Loading judging history...</span>
                    </div>
                  ) : detailsError ? (
                    <p className="py-4 text-center text-destructive">
                      {detailsError}
                    </p>
                  ) : judgeDetails ? (
                    <>
                      {judgeDetails.panels.length > 0 ? (
                        <div className="flex flex-col gap-2">
                          <h3 className="flex items-center gap-1.5 text-sm font-semibold">
                            <UsersIcon className="size-4 text-muted-foreground" />
                            Finals Panels ({judgeDetails.panels.length})
                          </h3>
                          <div className="flex flex-wrap gap-2">
                            {judgeDetails.panels.map((panel) => (
                              <Badge
                                key={panel.id}
                                variant="outline"
                                className="py-1">
                                {panel.label}
                              </Badge>
                            ))}
                          </div>
                        </div>
                      ) : null}

                      <div className="flex flex-col gap-2">
                        <h3 className="flex items-center gap-1.5 text-sm font-semibold">
                          <TrophyIcon className="size-4 text-muted-foreground" />
                          Top-4 Podium ({judgeDetails.podium.length})
                        </h3>
                        {judgeDetails.podium.length === 0 ? (
                          <p className="text-xs text-muted-foreground">
                            No podium picks submitted yet.
                          </p>
                        ) : (
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            {judgeDetails.podium.map((entry) => (
                              <div
                                key={entry.projectId}
                                className="flex items-center gap-2 rounded-md border px-3 py-2">
                                <Badge variant="default" className="font-mono">
                                  #{entry.rank}
                                </Badge>
                                <div className="flex flex-col">
                                  <span className="font-medium">
                                    {entry.projectName}
                                  </span>
                                  <span className="text-xs text-muted-foreground">
                                    Table {entry.location ?? "TBD"}
                                  </span>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-col gap-2">
                        <h3 className="text-sm font-semibold">
                          Judging History ({judgeDetails.visits.length})
                        </h3>
                        {judgeDetails.visits.length === 0 ? (
                          <p className="text-xs text-muted-foreground">
                            This judge has not visited any projects yet.
                          </p>
                        ) : (
                          <Table>
                            <TableHeader>
                              <TableRow>
                                <TableHead>Project</TableHead>
                                <TableHead>Status</TableHead>
                                <TableHead>Comparison / Scores</TableHead>
                                <TableHead className="text-right">
                                  Time
                                </TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {judgeDetails.visits.map((visit) => (
                                <TableRow key={visit.id}>
                                  <TableCell>
                                    <div className="flex flex-col">
                                      <span className="font-medium">
                                        {visit.currentProject.name}
                                      </span>
                                      <span className="text-xs text-muted-foreground">
                                        Table{" "}
                                        {visit.currentProject.location ?? "TBD"}
                                        {visit.previousProject
                                          ? ` · vs ${visit.previousProject.name}`
                                          : ""}
                                      </span>
                                      {visit.comment ? (
                                        <span className="mt-1 text-xs italic text-muted-foreground">
                                          &ldquo;{visit.comment}&rdquo;
                                        </span>
                                      ) : null}
                                    </div>
                                  </TableCell>
                                  <TableCell>
                                    <Badge
                                      variant={
                                        visit.status === "COMPLETED"
                                          ? "default"
                                          : visit.status === "ABSENT"
                                            ? "secondary"
                                            : "outline"
                                      }>
                                      {visit.status}
                                    </Badge>
                                  </TableCell>
                                  <TableCell className="text-xs">
                                    <div className="flex flex-col gap-1">
                                      {visit.rating !== null ? (
                                        <span>
                                          {COMPARISON_LABELS[visit.rating] ??
                                            `Rating: ${visit.rating}`}
                                        </span>
                                      ) : visit.status === "COMPLETED" ? (
                                        <span className="text-muted-foreground">
                                          {visit.type === "SPONSOR"
                                            ? "Sponsor visit"
                                            : "First project (baseline)"}
                                        </span>
                                      ) : (
                                        <span className="text-muted-foreground">
                                          —
                                        </span>
                                      )}
                                      {visit.challengeScores.length > 0 ? (
                                        <div className="flex flex-wrap gap-1">
                                          {visit.challengeScores.map(
                                            (score) => (
                                              <Badge
                                                key={score.challengeId}
                                                variant="outline"
                                                className="text-[11px]">
                                                {score.challengeName}: I{" "}
                                                {score.integration}/3 · E{" "}
                                                {score.execution}/3
                                              </Badge>
                                            ),
                                          )}
                                        </div>
                                      ) : null}
                                    </div>
                                  </TableCell>
                                  <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
                                    {format(new Date(visit.createdAt), "p")}
                                  </TableCell>
                                </TableRow>
                              ))}
                            </TableBody>
                          </Table>
                        )}
                      </div>
                    </>
                  ) : null}
                </div>

                <DialogFooter className="flex-wrap gap-2">
                  <div className="flex flex-col gap-2 rounded-md border p-3">
                    <FieldLabel>Edit Judge Assignment</FieldLabel>
                    <div className="flex flex-wrap items-center gap-2">
                      <Select
                        items={setupAssignmentItems}
                        disabled={!canManage || actionBusy !== null}
                        value={editAssignment}
                        onValueChange={(value) => {
                          if (value) {
                            setEditAssignment(value);
                          }
                        }}>
                        <SelectTrigger className="w-full sm:w-64">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            {setupAssignmentItems.map((item) => (
                              <SelectItem key={item.value} value={item.value}>
                                {item.label}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!canManage || actionBusy !== null}
                        onClick={() => {
                          if (selectedJudge.judgeInfoId) {
                            handleUpdateAssignment(
                              selectedJudge.judgeInfoId,
                              selectedJudge.name,
                            );
                          }
                        }}>
                        {actionBusy === "edit-assignment" ? (
                          <Spinner data-icon="inline-start" />
                        ) : null}
                        Save Assignment
                      </Button>
                    </div>
                  </div>

                  {selectedJudge.currentlyJudgingProject ? (
                    <Button
                      variant="outline"
                      disabled={!canManage || actionBusy !== null}
                      onClick={() => {
                        if (selectedJudge.currentlyJudgingProject) {
                          handleUnlock(
                            selectedJudge.currentlyJudgingProject.id,
                            selectedJudge.currentlyJudgingProject.name,
                          );
                        }
                      }}>
                      {actionBusy === "unlock" ? (
                        <Spinner data-icon="inline-start" />
                      ) : (
                        <LockOpenIcon data-icon="inline-start" />
                      )}
                      Release Table
                    </Button>
                  ) : null}

                  <Button
                    variant={selectedJudge.isPresent ? "secondary" : "default"}
                    disabled={!canManage || actionBusy !== null}
                    onClick={() => {
                      if (selectedJudge.judgeInfoId) {
                        handleSetPresence(
                          selectedJudge.judgeInfoId,
                          selectedJudge.name,
                          !selectedJudge.isPresent,
                        );
                      }
                    }}>
                    {actionBusy === "presence" ? (
                      <Spinner data-icon="inline-start" />
                    ) : selectedJudge.isPresent ? (
                      <UserXIcon data-icon="inline-start" />
                    ) : (
                      <UserCheckIcon data-icon="inline-start" />
                    )}
                    {selectedJudge.isPresent ? "Check Out" : "Check In"}
                  </Button>

                  <Button
                    variant="outline"
                    disabled={actionBusy !== null}
                    onClick={() => setSelectedUserId(null)}>
                    Close
                  </Button>
                </DialogFooter>
              </>
            )
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={batchSetupOpen} onOpenChange={setBatchSetupOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Create Judge Profiles ({selectedAllMissingProfileUserIds.length})
            </DialogTitle>
            <DialogDescription>
              Choose a track or sponsor assignment for the selected users who do
              not yet have a judge profile.
            </DialogDescription>
          </DialogHeader>

          <FieldGroup>
            <Field>
              <FieldLabel>Judge Assignment</FieldLabel>
              <Select
                items={setupAssignmentItems}
                disabled={actionBusy !== null}
                value={batchSetupAssignment}
                onValueChange={(value) => {
                  if (value) {
                    setBatchSetupAssignment(value);
                  }
                }}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {setupAssignmentItems.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>

            <div className="flex items-center justify-between rounded-lg border p-3">
              <div className="flex flex-col gap-0.5">
                <Label htmlFor={batchSetupSwitchId} className="cursor-pointer">
                  Check In Immediately
                </Label>
                <p className="text-xs text-muted-foreground">
                  Mark all created judges as present right away.
                </p>
              </div>
              <Switch
                id={batchSetupSwitchId}
                disabled={actionBusy !== null}
                checked={batchSetupCheckInNow}
                onCheckedChange={(checked) => setBatchSetupCheckInNow(checked)}
              />
            </div>
          </FieldGroup>

          <DialogFooter>
            <Button
              variant="outline"
              disabled={actionBusy !== null}
              onClick={() => setBatchSetupOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={actionBusy !== null}
              onClick={handleBatchCreateProfiles}>
              {actionBusy === "batch-setup" ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <UserPlusIcon data-icon="inline-start" />
              )}
              Create Profiles
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={addRehearsalOpen} onOpenChange={setAddRehearsalOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FlaskConicalIcon className="size-5 text-amber-500" />
              Add Rehearsal Judge
            </DialogTitle>
            <DialogDescription>
              Pick any user to grant them a temporary demo judge profile for
              this rehearsal. Their role will not be modified, and the demo
              profile will be removed on reset.
            </DialogDescription>
          </DialogHeader>

          <FieldGroup>
            <Field>
              <FieldLabel>Select User</FieldLabel>
              <div className="relative">
                <SearchIcon className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
                <Input
                  value={rehearsalUserSearch}
                  onChange={(e) => setRehearsalUserSearch(e.target.value)}
                  placeholder="Search any user by name, email, role..."
                  className="pl-8"
                />
              </div>
              <div className="max-h-48 overflow-y-auto rounded-md border p-2">
                {filteredRehearsalCandidates.length === 0 ? (
                  <p className="py-4 text-center text-xs text-muted-foreground">
                    No eligible users match your search.
                  </p>
                ) : (
                  <div className="flex flex-col gap-1">
                    {filteredRehearsalCandidates.map((u) => {
                      const isSelected = rehearsalSelectedUserId === u.id;
                      return (
                        <button
                          key={u.id}
                          type="button"
                          onClick={() => setRehearsalSelectedUserId(u.id)}
                          className={`flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors [content-visibility:auto] [contain-intrinsic-size:auto_48px] ${
                            isSelected
                              ? "bg-primary text-primary-foreground"
                              : "hover:bg-muted/60"
                          }`}>
                          <div className="flex min-w-0 flex-col">
                            <span className="truncate font-medium">
                              {u.name}
                            </span>
                            <span
                              className={`truncate text-xs ${
                                isSelected
                                  ? "text-primary-foreground/80"
                                  : "text-muted-foreground"
                              }`}>
                              {u.email}
                            </span>
                          </div>
                          <Badge
                            variant={isSelected ? "secondary" : "outline"}
                            className="capitalize">
                            {u.role}
                          </Badge>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </Field>

            <Field>
              <FieldLabel>Rehearsal Assignment</FieldLabel>
              <Select
                items={setupAssignmentItems}
                disabled={actionBusy !== null}
                value={rehearsalAssignment}
                onValueChange={(value) => {
                  if (value) {
                    setRehearsalAssignment(value);
                  }
                }}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {setupAssignmentItems.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>

            <div className="flex items-center justify-between rounded-lg border p-3">
              <div className="flex flex-col gap-0.5">
                <Label
                  htmlFor={rehearsalCheckInSwitchId}
                  className="cursor-pointer">
                  Check In Immediately
                </Label>
                <p className="text-xs text-muted-foreground">
                  Mark this rehearsal judge as present right away.
                </p>
              </div>
              <Switch
                id={rehearsalCheckInSwitchId}
                disabled={actionBusy !== null}
                checked={rehearsalCheckInNow}
                onCheckedChange={(checked) => setRehearsalCheckInNow(checked)}
              />
            </div>
          </FieldGroup>

          <DialogFooter>
            <Button
              variant="outline"
              disabled={actionBusy !== null}
              onClick={() => setAddRehearsalOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!rehearsalSelectedUserId || actionBusy !== null}
              onClick={handleAddRehearsalJudge}>
              {actionBusy === "add-rehearsal-judge" ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <FlaskConicalIcon data-icon="inline-start" />
              )}
              Add Rehearsal Judge
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
