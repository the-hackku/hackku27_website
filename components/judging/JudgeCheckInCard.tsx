"use client";

import {
  AlertCircleIcon,
  CheckCircle2Icon,
  FlaskConicalIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { checkInJudge } from "@/app/actions/judging/judge";
import { JudgingPhaseIcon } from "@/components/judging/JudgingPhaseIcon";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import type { JudgingPhase } from "@/db/schema";
import {
  formatPhaseLabel,
  formatTrackLabel,
  type JudgeIdentityDTO,
} from "@/types/components/judging";

interface JudgeCheckInCardProps {
  judge: JudgeIdentityDTO;
  phase: JudgingPhase;
  isGeoBlocked: boolean;
  isRehearsal: boolean;
}

export function JudgeCheckInCard({
  judge,
  phase,
  isGeoBlocked,
  isRehearsal,
}: JudgeCheckInCardProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const isCheckInClosed = phase === "NOT_STARTED" || phase === "ENDED";
  const isExpoAlreadyStarted =
    phase === "MAIN_EXPO" || phase === "PODIUM" || phase === "FINALS";

  const assignmentLabel = judge.sponsorChallenge
    ? `Sponsor · ${judge.sponsorChallenge.name}`
    : formatTrackLabel(judge.track);

  if (isGeoBlocked) {
    return (
      <Card className="w-full">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Badge variant="outline">
              <JudgingPhaseIcon phase={phase} data-icon="inline-start" />
              {formatPhaseLabel(phase)}
            </Badge>
            <Badge variant="secondary">{assignmentLabel}</Badge>
          </div>
          <CardTitle className="text-xl font-bold">
            Manual Check-In Required
          </CardTitle>
          <CardDescription>
            Self check-in is only available from within the United States.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Alert>
            <AlertCircleIcon />
            <AlertTitle>Please Speak with an Organizer</AlertTitle>
            <AlertDescription>
              Your location could not be verified as inside the United States
              (if you are using a VPN, try disabling it and refreshing).
              Otherwise, please find a HackKU organizer at the judging desk to
              be manually checked in.
            </AlertDescription>
          </Alert>
        </CardContent>
      </Card>
    );
  }

  if (isExpoAlreadyStarted) {
    return (
      <Card className="w-full">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Badge variant="outline">
              <JudgingPhaseIcon phase={phase} data-icon="inline-start" />
              {formatPhaseLabel(phase)}
            </Badge>
            <Badge variant="secondary">{assignmentLabel}</Badge>
          </div>
          <CardTitle className="text-xl font-bold">
            Self Check-In Closed
          </CardTitle>
          <CardDescription>
            Judging has already begun, so manual check-in is no longer
            available.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Alert>
            <AlertCircleIcon />
            <AlertTitle>Please Speak with an Organizer</AlertTitle>
            <AlertDescription>
              Find a HackKU organizer at the judging desk so they can manually
              check you in. Once checked in, refresh this page to enter the
              judging workspace.
            </AlertDescription>
          </Alert>
        </CardContent>
      </Card>
    );
  }

  const handleCheckIn = () => {
    setErrorMessage(null);
    startTransition(async () => {
      try {
        const result = await checkInJudge();
        if (!result.success) {
          setErrorMessage(result.error);
          toast.error(result.error);
          return;
        }
        toast.success("Checked in for judging");
        router.push("/judging");
        router.refresh();
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Unable to complete check-in.";
        setErrorMessage(message);
        toast.error(message);
      }
    });
  };

  return (
    <div className="flex w-full flex-col gap-4">
      {isRehearsal ? (
        <Alert className="border-amber-500/60 bg-amber-500/10 text-amber-950 dark:text-amber-100">
          <FlaskConicalIcon className="text-amber-600 dark:text-amber-400" />
          <AlertTitle className="font-semibold">Rehearsal Mode</AlertTitle>
          <AlertDescription>
            Judging is currently in demo/rehearsal mode. Geolocation check-in
            restrictions are bypassed and all demo data will be reset afterward.
          </AlertDescription>
        </Alert>
      ) : null}
      <Card className="w-full">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Badge variant="outline">
              <JudgingPhaseIcon phase={phase} data-icon="inline-start" />
              {formatPhaseLabel(phase)}
            </Badge>
            <Badge variant="secondary">{assignmentLabel}</Badge>
          </div>
          <CardTitle className="text-xl font-bold">
            Welcome, {judge.userName}
          </CardTitle>
          <CardDescription>
            Confirm your presence at the venue so the judging router can assign
            tables to you once the expo begins.
          </CardDescription>
        </CardHeader>

        <CardContent className="flex flex-col gap-4">
          <Separator />
          <ul className="flex flex-col gap-2 text-sm text-muted-foreground">
            <li className="flex items-start gap-2">
              <span className="font-semibold text-foreground">1.</span>
              <span>
                Check in here now, then wait for organizers to announce the
                start of judging before requesting your first table.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="font-semibold text-foreground">2.</span>
              <span>
                Each project visit holds an exclusive table lock for a ~5 minute
                pitch.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="font-semibold text-foreground">3.</span>
              <span>
                {judge.sponsorChallenge
                  ? "As a sponsor judge, tap Next Project after each demo to release the table and move to the next entrant."
                  : "From your second project onward, compare the current project against the previous one and score any entered challenges."}
              </span>
            </li>
          </ul>

          {isCheckInClosed ? (
            <Alert>
              <AlertCircleIcon />
              <AlertTitle>
                {phase === "ENDED"
                  ? "Judging Has Ended"
                  : "Check-In Not Open Yet"}
              </AlertTitle>
              <AlertDescription>
                {phase === "ENDED"
                  ? "Judging is now closed."
                  : "Please wait for organizers to open the Check-In phase, then refresh this page."}
              </AlertDescription>
            </Alert>
          ) : null}

          {errorMessage !== null ? (
            <Alert variant="destructive">
              <AlertCircleIcon />
              <AlertTitle>Check-In Failed</AlertTitle>
              <AlertDescription>{errorMessage}</AlertDescription>
            </Alert>
          ) : null}
        </CardContent>

        <CardFooter>
          <Button
            type="button"
            size="lg"
            className="min-h-12 w-full"
            disabled={isPending || isCheckInClosed}
            onClick={handleCheckIn}>
            {isPending ? (
              <>
                <Spinner data-icon="inline-start" />
                Checking In...
              </>
            ) : (
              <>
                <CheckCircle2Icon data-icon="inline-start" />
                Check In for Judging
              </>
            )}
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}
