"use client";

import { AlertCircleIcon, CheckCircle2Icon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { checkInJudge } from "@/app/actions/judging/judge";
import {
  formatTrackLabel,
  type JudgeIdentityDTO,
} from "@/components/judging/types";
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

interface JudgeCheckInCardProps {
  judge: JudgeIdentityDTO;
}

export function JudgeCheckInCard({ judge }: JudgeCheckInCardProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const assignmentLabel = judge.sponsorChallenge
    ? `Sponsor · ${judge.sponsorChallenge.name}`
    : formatTrackLabel(judge.track);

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
    <Card className="w-full">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Badge variant="outline">Judge Check-In</Badge>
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
              Check in here now, then wait for organizers to announce the start
              of judging before requesting your first table.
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
          disabled={isPending}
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
  );
}
