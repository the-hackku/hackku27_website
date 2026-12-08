"use client";

import { format } from "date-fns";
import {
  ActivityIcon,
  AlertTriangleIcon,
  BanIcon,
  Building2Icon,
  CheckCircle2Icon,
  ClipboardCheckIcon,
  ClockIcon,
  FlagIcon,
  FlaskConicalIcon,
  FolderKanbanIcon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  ShieldAlertIcon,
  SparklesIcon,
  TrophyIcon,
  UserCheckIcon,
  UsersIcon,
  UserXIcon,
} from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import {
  pauseJudging,
  resumeJudging,
  transitionJudgingPhase,
} from "@/app/actions/judging/admin/lifecycle";
import {
  resetAndExitRehearsalMode,
  simulateRehearsalVisits,
  startRehearsalMode,
} from "@/app/actions/judging/admin/rehearsal";
import { JudgingPhaseIcon } from "@/components/judging/JudgingPhaseIcon";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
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
import {
  type JudgingAdminDashboardData,
  PHASE_META,
  PHASE_ORDER,
  TRACK_LABELS,
} from "@/types/components/admin/judgingAdmin";
import type { TransitionJudgingPhaseInput } from "@/types/schemas/judging";

type TransitionTargetPhase = TransitionJudgingPhaseInput["phase"];

interface OverviewLifecycleTabProps {
  status: JudgingAdminDashboardData["status"];
  capacity: JudgingAdminDashboardData["capacity"];
  canManage: boolean;
  onMutated(): Promise<void>;
}

const TRANSITION_TARGETS: readonly TransitionTargetPhase[] = [
  "CHECK_IN",
  "MAIN_EXPO",
  "PODIUM",
  "FINALS",
  "ENDED",
];

function getTrackCapacityBadge(status: "OK" | "BELOW_TARGET" | "BELOW_FLOOR") {
  if (status === "BELOW_FLOOR") {
    return (
      <Badge variant="destructive">
        <ShieldAlertIcon data-icon="inline-start" />
        Critically Short
      </Badge>
    );
  }
  if (status === "BELOW_TARGET") {
    return (
      <Badge variant="secondary">
        <AlertTriangleIcon data-icon="inline-start" />
        Needs More Judges
      </Badge>
    );
  }
  return (
    <Badge variant="outline">
      <CheckCircle2Icon data-icon="inline-start" />
      Good
    </Badge>
  );
}

export function OverviewLifecycleTab({
  status,
  capacity,
  canManage,
  onMutated,
}: OverviewLifecycleTabProps) {
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [confirmPhase, setConfirmPhase] =
    useState<TransitionTargetPhase | null>(null);
  const [endConfirmText, setEndConfirmText] = useState("");
  const endConfirmInputId = useId();

  const [startRehearsalOpen, setStartRehearsalOpen] = useState(false);
  const [keepRehearsalLogs, setKeepRehearsalLogs] = useState(true);
  const keepLogsSwitchId = useId();

  const [exitRehearsalOpen, setExitRehearsalOpen] = useState(false);
  const [exitRehearsalText, setExitRehearsalText] = useState("");
  const exitRehearsalInputId = useId();

  const isEndConfirmationRequired = confirmPhase === "ENDED";
  const isEndConfirmationValid =
    !isEndConfirmationRequired ||
    endConfirmText.trim().toLowerCase() === "end judging";
  const isExitRehearsalValid =
    exitRehearsalText.trim().toLowerCase() === "reset rehearsal";

  async function handleStartRehearsal() {
    setPendingAction("start-rehearsal");
    try {
      const result = await startRehearsalMode({ keepRehearsalLogs });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(
        `Rehearsal mode started with ${result.demoProjectCount} demo projects.`,
      );
      setStartRehearsalOpen(false);
      await onMutated();
    } catch {
      toast.error("Failed to start rehearsal mode.");
    } finally {
      setPendingAction(null);
    }
  }

  async function handleSimulateVisits() {
    setPendingAction("simulate-rehearsal");
    try {
      const result = await simulateRehearsalVisits();
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(
        `Simulated ${result.visitsCreated} rehearsal visits and podiums.`,
      );
      await onMutated();
    } catch {
      toast.error("Failed to simulate rehearsal visits.");
    } finally {
      setPendingAction(null);
    }
  }

  async function handleExitRehearsal() {
    setPendingAction("exit-rehearsal");
    try {
      const result = await resetAndExitRehearsalMode();
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success("Rehearsal mode ended and all demo data has been reset.");
      setExitRehearsalOpen(false);
      setExitRehearsalText("");
      await onMutated();
    } catch {
      toast.error("Failed to exit rehearsal mode.");
    } finally {
      setPendingAction(null);
    }
  }

  const { config, summary } = status;
  const currentPhaseIndex = PHASE_ORDER.indexOf(config.phase);
  const canPauseOrResume =
    config.phase !== "NOT_STARTED" && config.phase !== "ENDED";

  async function handleTogglePause() {
    setPendingAction("pause-toggle");
    try {
      const result = config.isPaused
        ? await resumeJudging()
        : await pauseJudging();
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(config.isPaused ? "Judging resumed." : "Judging paused.");
      await onMutated();
    } catch {
      toast.error("Failed to update judging pause state.");
    } finally {
      setPendingAction(null);
    }
  }

  async function handleConfirmPhaseTransition() {
    if (!confirmPhase) {
      return;
    }
    const targetPhase = confirmPhase;
    setPendingAction(`phase-${targetPhase}`);
    try {
      const result = await transitionJudgingPhase({ phase: targetPhase });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(`Moved judging to ${PHASE_META[targetPhase].label}.`);
      setConfirmPhase(null);
      setEndConfirmText("");
      await onMutated();
    } catch {
      toast.error("Failed to change judging phase.");
    } finally {
      setPendingAction(null);
    }
  }

  const isMainExpo = config.phase === "MAIN_EXPO";
  const isPodium = config.phase === "PODIUM";
  const isFinals = config.phase === "FINALS";

  const projectSummaryItems = [
    {
      label: "Total Projects",
      value: summary.totalProjects,
      icon: FolderKanbanIcon,
      dimmed: false,
    },
    {
      label: "Absent Projects",
      value: summary.absentProjects,
      icon: UserXIcon,
      dimmed: false,
    },
    {
      label: "Disqualified",
      value: summary.disqualifiedProjects,
      icon: BanIcon,
      dimmed: false,
    },
    {
      label: "Flagged Projects",
      value: summary.flaggedProjects,
      icon: FlagIcon,
      dimmed: !isMainExpo,
    },
  ];

  const judgeSummaryItems = [
    {
      label: "Checked-In Judges",
      value: summary.presentJudges,
      icon: UserCheckIcon,
      dimmed: false,
    },
    {
      label: "Completed Reviews",
      value: summary.completedVisits,
      icon: ClipboardCheckIcon,
      dimmed: !isMainExpo,
    },
    {
      label: "Submitted Podiums",
      value: summary.lockedPodiums,
      icon: TrophyIcon,
      dimmed: !isPodium,
    },
    {
      label: "Active Judge Visits",
      value: summary.busyVisits,
      icon: ActivityIcon,
      dimmed: !(isMainExpo || isFinals),
    },
    {
      label: "Failed Judge Visits",
      value: summary.failedJudgeVisits,
      icon: AlertTriangleIcon,
      dimmed: false,
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-col gap-1">
              <CardTitle className="flex items-center gap-2">
                <ClockIcon className="size-5 text-muted-foreground" />
                Judging Stage Controls
              </CardTitle>
              <CardDescription>
                {PHASE_META[config.phase].description}
              </CardDescription>
            </div>
            {config.isPaused ? (
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="destructive">Paused</Badge>
              </div>
            ) : null}
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          <div className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
            <div className="rounded-lg border p-3">
              <p className="text-xs text-muted-foreground">Judging Started</p>
              <p className="font-medium">
                {config.startedAt
                  ? format(new Date(config.startedAt), "MMM d, p")
                  : "—"}
              </p>
            </div>
            <div className="rounded-lg border p-3">
              <p className="text-xs text-muted-foreground">
                Current Stage Started
              </p>
              <p className="font-medium">
                {config.phaseStartedAt
                  ? format(new Date(config.phaseStartedAt), "MMM d, p")
                  : "—"}
              </p>
            </div>
            <div className="rounded-lg border p-3">
              <p className="text-xs text-muted-foreground">Judging Ended</p>
              <p className="font-medium">
                {config.endedAt
                  ? format(new Date(config.endedAt), "MMM d, p")
                  : "—"}
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-3">
            <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Move to Stage
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {TRANSITION_TARGETS.map((phase) => {
                const targetIndex = PHASE_ORDER.indexOf(phase);
                const isCurrent = config.phase === phase;
                const isDisabled =
                  !canManage ||
                  pendingAction !== null ||
                  isCurrent ||
                  (config.phase === "ENDED" && phase !== "FINALS") ||
                  (config.phase === "NOT_STARTED" &&
                    phase !== "CHECK_IN" &&
                    phase !== "MAIN_EXPO");
                const isNextStep = targetIndex === currentPhaseIndex + 1;

                return (
                  <Button
                    key={phase}
                    variant={
                      phase === "ENDED"
                        ? "destructive"
                        : isNextStep
                          ? "default"
                          : "outline"
                    }
                    disabled={isDisabled}
                    onClick={() => {
                      setEndConfirmText("");
                      setConfirmPhase(phase);
                    }}>
                    {pendingAction === `phase-${phase}` ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <JudgingPhaseIcon
                        phase={phase}
                        data-icon="inline-start"
                      />
                    )}
                    {phase === "CHECK_IN" && config.phase === "NOT_STARTED"
                      ? "Open Check-In"
                      : phase === "MAIN_EXPO" && config.phase === "CHECK_IN"
                        ? "Start Main Expo"
                        : phase === "FINALS" && config.phase === "ENDED"
                          ? "Return to Finals"
                          : `Set ${PHASE_META[phase].label}`}
                  </Button>
                );
              })}

              {canPauseOrResume ? (
                <Button
                  variant={config.isPaused ? "default" : "secondary"}
                  disabled={!canManage || pendingAction !== null}
                  onClick={handleTogglePause}>
                  {pendingAction === "pause-toggle" ? (
                    <Spinner data-icon="inline-start" />
                  ) : config.isPaused ? (
                    <PlayIcon data-icon="inline-start" />
                  ) : (
                    <PauseIcon data-icon="inline-start" />
                  )}
                  {config.isPaused ? "Resume Judging" : "Pause Judging"}
                </Button>
              ) : null}
            </div>
          </div>

          <div className="flex flex-col gap-3 border-t pt-4">
            <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Demo / Rehearsal Mode
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {config.isRehearsal ? (
                <>
                  <Button
                    variant="outline"
                    disabled={!canManage || pendingAction !== null}
                    onClick={handleSimulateVisits}>
                    {pendingAction === "simulate-rehearsal" ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <SparklesIcon data-icon="inline-start" />
                    )}
                    Simulate Visits &amp; Podiums
                  </Button>
                  <Button
                    variant="destructive"
                    disabled={!canManage || pendingAction !== null}
                    onClick={() => {
                      setExitRehearsalText("");
                      setExitRehearsalOpen(true);
                    }}>
                    {pendingAction === "exit-rehearsal" ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <RotateCcwIcon data-icon="inline-start" />
                    )}
                    Exit Rehearsal &amp; Reset
                  </Button>
                </>
              ) : (
                <Button
                  variant="outline"
                  disabled={
                    !canManage ||
                    pendingAction !== null ||
                    (config.phase !== "NOT_STARTED" &&
                      config.phase !== "CHECK_IN") ||
                    summary.completedVisits > 0
                  }
                  onClick={() => {
                    setKeepRehearsalLogs(true);
                    setStartRehearsalOpen(true);
                  }}>
                  <FlaskConicalIcon data-icon="inline-start" />
                  Start Rehearsal Mode
                </Button>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            Projects
          </h3>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {projectSummaryItems.map((item) => {
              const Icon = item.icon;
              return (
                <Card
                  key={item.label}
                  size="sm"
                  className={
                    item.dimmed ? "opacity-45 transition-opacity" : ""
                  }>
                  <CardHeader>
                    <div className="flex items-center justify-between gap-2">
                      <CardDescription>{item.label}</CardDescription>
                      <Icon className="size-4 text-muted-foreground" />
                    </div>
                    <CardTitle className="text-2xl tabular-nums">
                      {item.value}
                    </CardTitle>
                  </CardHeader>
                </Card>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            Judges
          </h3>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {judgeSummaryItems.map((item) => {
              const Icon = item.icon;
              return (
                <Card
                  key={item.label}
                  size="sm"
                  className={
                    item.dimmed ? "opacity-45 transition-opacity" : ""
                  }>
                  <CardHeader>
                    <div className="flex items-center justify-between gap-2">
                      <CardDescription>{item.label}</CardDescription>
                      <Icon className="size-4 text-muted-foreground" />
                    </div>
                    <CardTitle className="text-2xl tabular-nums">
                      {item.value}
                    </CardTitle>
                  </CardHeader>
                </Card>
              );
            })}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <UsersIcon className="size-5 text-muted-foreground" />
              Track Judge Coverage
            </CardTitle>
            <CardDescription>
              Checks whether enough judges have checked in so every project in
              each track gets reviewed multiple times.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Track</TableHead>
                  <TableHead className="text-right">Projects</TableHead>
                  <TableHead className="text-right">Judges</TableHead>
                  <TableHead className="text-right">Projects / Judge</TableHead>
                  <TableHead className="text-right">
                    Min / Ideal Judges
                  </TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {capacity.tracks.map((track) => (
                  <TableRow key={track.track}>
                    <TableCell className="font-medium">
                      {TRACK_LABELS[track.track]}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {track.projectCount}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {track.judgeCount}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {track.projectsPerJudge !== null
                        ? track.projectsPerJudge.toFixed(1)
                        : "—"}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {track.minJudgesForFloor} / {track.targetJudges}
                    </TableCell>
                    <TableCell>{getTrackCapacityBadge(track.status)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Building2Icon className="size-5 text-muted-foreground" />
              Sponsor Judge Coverage
            </CardTitle>
            <CardDescription>
              We recommend 1 sponsor judge for every 15 projects entered in a
              sponsor challenge.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {capacity.sponsors.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No sponsor challenges configured.
              </p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Sponsor Challenge</TableHead>
                    <TableHead className="text-right">Projects</TableHead>
                    <TableHead className="text-right">Judges</TableHead>
                    <TableHead className="text-right">Recommended</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {capacity.sponsors.map((sponsor) => (
                    <TableRow key={sponsor.challengeId}>
                      <TableCell className="font-medium">
                        {sponsor.challengeName}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {sponsor.entrantCount}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {sponsor.repCount}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {sponsor.recommendedReps}
                      </TableCell>
                      <TableCell>
                        {sponsor.status === "UNDERSTAFFED" ? (
                          <Badge variant="destructive">
                            <AlertTriangleIcon data-icon="inline-start" />
                            Needs Judges
                          </Badge>
                        ) : (
                          <Badge variant="outline">
                            <CheckCircle2Icon data-icon="inline-start" />
                            Good
                          </Badge>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>

      <AlertDialog
        open={confirmPhase !== null}
        onOpenChange={(open) => {
          if (!open) {
            setConfirmPhase(null);
            setEndConfirmText("");
          }
        }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              {confirmPhase ? (
                <JudgingPhaseIcon phase={confirmPhase} className="size-5" />
              ) : null}
              Move to {confirmPhase ? PHASE_META[confirmPhase].label : ""}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmPhase ? PHASE_META[confirmPhase].confirmWarning : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {config.phase === "FINALS" &&
          summary.finalsVisits > 0 &&
          confirmPhase !== null &&
          confirmPhase !== "ENDED" ? (
            <Alert variant="destructive">
              <AlertTriangleIcon className="size-4" />
              <AlertTitle>Finals Data Will Be Deleted</AlertTitle>
              <AlertDescription>
                There {summary.finalsVisits === 1 ? "is" : "are"}{" "}
                {summary.finalsVisits} recorded Finals{" "}
                {summary.finalsVisits === 1 ? "visit" : "visits"}. Transitioning
                out of Finals will delete all Finals visits and submitted Track
                and Hackathon Challenge Finals results so finalists can be
                recalculated.
              </AlertDescription>
            </Alert>
          ) : null}
          {isEndConfirmationRequired ? (
            <Field className="py-2">
              <FieldLabel htmlFor={endConfirmInputId}>
                Type{" "}
                <span className="rounded bg-muted px-1.5 py-0.5 font-mono font-semibold text-foreground">
                  end judging
                </span>{" "}
                to confirm
              </FieldLabel>
              <Input
                id={endConfirmInputId}
                value={endConfirmText}
                onChange={(e) => setEndConfirmText(e.target.value)}
                placeholder="end judging"
                autoComplete="off"
              />
            </Field>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pendingAction !== null}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              variant={
                confirmPhase === "ENDED" ||
                (config.phase === "FINALS" &&
                  summary.finalsVisits > 0 &&
                  confirmPhase !== null)
                  ? "destructive"
                  : "default"
              }
              disabled={pendingAction !== null || !isEndConfirmationValid}
              onClick={handleConfirmPhaseTransition}>
              {pendingAction !== null ? (
                <Spinner data-icon="inline-start" />
              ) : null}
              Confirm
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={startRehearsalOpen} onOpenChange={setStartRehearsalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FlaskConicalIcon className="size-5 text-amber-500" />
              Start Rehearsal Mode?
            </DialogTitle>
            <DialogDescription>
              This seeds 32 synthetic demo projects across General and Theme
              tracks and hides all real submissions until you exit rehearsal
              mode.
            </DialogDescription>
          </DialogHeader>

          <div className="flex items-center justify-between rounded-lg border p-3">
            <div className="flex flex-col gap-0.5">
              <Label htmlFor={keepLogsSwitchId} className="cursor-pointer">
                Keep Rehearsal Audit Logs
              </Label>
              <p className="text-xs text-muted-foreground">
                When enabled, rehearsal logs remain archived in the database
                under a separate rehearsal log type after exiting. Turn off to
                delete them on reset.
              </p>
            </div>
            <Switch
              id={keepLogsSwitchId}
              disabled={pendingAction !== null}
              checked={keepRehearsalLogs}
              onCheckedChange={(checked) => setKeepRehearsalLogs(checked)}
            />
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              disabled={pendingAction !== null}
              onClick={() => setStartRehearsalOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={pendingAction !== null}
              onClick={handleStartRehearsal}>
              {pendingAction === "start-rehearsal" ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <FlaskConicalIcon data-icon="inline-start" />
              )}
              Start Rehearsal
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={exitRehearsalOpen}
        onOpenChange={(open) => {
          setExitRehearsalOpen(open);
          if (!open) {
            setExitRehearsalText("");
          }
        }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Exit Rehearsal Mode &amp; Reset?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This deletes all demo projects, demo visits/podiums/flags,
              temporary rehearsal judges, and demo finals panels, resets real
              judges&apos; check-in and podium locks (retaining their
              assignments), and returns judging to Not Started.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Field className="py-2">
            <FieldLabel htmlFor={exitRehearsalInputId}>
              Type{" "}
              <span className="rounded bg-muted px-1.5 py-0.5 font-mono font-semibold text-foreground">
                reset rehearsal
              </span>{" "}
              to confirm
            </FieldLabel>
            <Input
              id={exitRehearsalInputId}
              value={exitRehearsalText}
              onChange={(e) => setExitRehearsalText(e.target.value)}
              placeholder="reset rehearsal"
              autoComplete="off"
            />
          </Field>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pendingAction !== null}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={pendingAction !== null || !isExitRehearsalValid}
              onClick={(event) => {
                event.preventDefault();
                handleExitRehearsal();
              }}>
              {pendingAction === "exit-rehearsal" ? (
                <Spinner data-icon="inline-start" />
              ) : null}
              Exit &amp; Reset
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
