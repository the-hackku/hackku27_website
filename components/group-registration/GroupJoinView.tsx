"use client";

import {
  AlertTriangle,
  ArrowRight,
  Ban,
  Clock,
  LogOut,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  joinGroupRegistration,
  requestGroupApproval,
} from "@/app/actions/groupRegistration/join";
import { GroupProgressTracker } from "@/components/group-registration/GroupProgressTracker";
import { useTurnstile } from "@/components/hooks/useTurnstile";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { authClient } from "@/lib/auth/auth-client";
import {
  type GroupJoinDetails,
  type GroupJoinEvaluation,
  getGroupProgressStageFromEvaluation,
  SIGN_IN_PROVIDER_LABELS,
} from "@/types/schemas/groupRegistrationOrg";
import { TURNSTILE_ACTIONS } from "@/types/turnstile";

function GroupCapacityAndCutoffInfo({
  groupDetails,
}: {
  groupDetails?: GroupJoinDetails;
}) {
  const [formattedCutoff, setFormattedCutoff] = useState<string | null>(null);

  useEffect(() => {
    if (!groupDetails?.visitStartTime) {
      setFormattedCutoff(null);
      return;
    }
    const cutoffDate = new Date(groupDetails.visitStartTime);
    if (Number.isNaN(cutoffDate.getTime())) {
      setFormattedCutoff(null);
      return;
    }
    setFormattedCutoff(
      cutoffDate.toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      }),
    );
  }, [groupDetails?.visitStartTime]);

  if (
    !groupDetails ||
    (groupDetails.headCount === undefined && !groupDetails.visitStartTime)
  ) {
    return null;
  }

  const spotsRemaining =
    groupDetails.headCount !== undefined
      ? Math.max(0, groupDetails.headCount - groupDetails.memberCount)
      : null;

  return (
    <div className="flex flex-wrap items-center justify-center gap-2 text-xs">
      {spotsRemaining !== null && groupDetails.headCount !== undefined ? (
        <Badge
          variant={spotsRemaining === 0 ? "destructive" : "secondary"}
          className="gap-1.5">
          <Users className="size-3.5" />
          {spotsRemaining === 0
            ? `Full (${groupDetails.memberCount} / ${groupDetails.headCount})`
            : `${spotsRemaining} of ${groupDetails.headCount} spots remaining`}
        </Badge>
      ) : null}
      {formattedCutoff ? (
        <Badge variant="outline" className="gap-1.5">
          <Clock className="size-3.5" />
          Closes {formattedCutoff}
        </Badge>
      ) : null}
    </div>
  );
}

interface GroupJoinViewProps {
  joinCode: string;
  evaluation: GroupJoinEvaluation;
}

export function GroupJoinView({ joinCode, evaluation }: GroupJoinViewProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [signingOut, setSigningOut] = useState(false);
  const needsJoinTurnstile =
    evaluation.status === "ready_consent_new" ||
    evaluation.status === "ready_consent_overwrite";
  const needsApprovalTurnstile =
    evaluation.status === "approval_required" ||
    evaluation.status === "approval_rejected";
  const joinTurnstile = useTurnstile(
    needsJoinTurnstile ? TURNSTILE_ACTIONS.groupJoin : undefined,
  );
  const approvalTurnstile = useTurnstile(
    needsApprovalTurnstile ? TURNSTILE_ACTIONS.groupApprovalRequest : undefined,
  );

  const handleSignOutAndRevisit = async () => {
    setSigningOut(true);
    try {
      await authClient.signOut();
      const target = `/signin?callbackURL=${encodeURIComponent(
        `/register/group/${joinCode}`,
      )}&joinCode=${encodeURIComponent(joinCode)}`;
      router.push(target);
      router.refresh();
    } catch {
      toast.error("Failed to sign out. Please try again.");
      setSigningOut(false);
    }
  };

  const handleAcceptJoin = () => {
    startTransition(async () => {
      let turnstileToken: string;
      try {
        turnstileToken = await joinTurnstile.execute();
      } catch (error) {
        toast.error(
          error instanceof Error
            ? error.message
            : "Bot verification failed. Please try again.",
        );
        return;
      }

      try {
        const result = await joinGroupRegistration(joinCode, {
          acceptedConsent: true,
          turnstileToken,
        });
        if (!result.success) {
          toast.error(result.error);
          return;
        }
        toast.success("You have joined the group registration!");
        router.push(result.data.redirectTo);
        router.refresh();
      } finally {
        joinTurnstile.reset();
      }
    });
  };

  const handleRequestApproval = () => {
    startTransition(async () => {
      let turnstileToken: string;
      try {
        turnstileToken = await approvalTurnstile.execute();
      } catch (error) {
        toast.error(
          error instanceof Error
            ? error.message
            : "Bot verification failed. Please try again.",
        );
        return;
      }

      try {
        const result = await requestGroupApproval(joinCode, turnstileToken);
        if (!result.success) {
          toast.error(result.error);
          return;
        }
        toast.success("Approval request sent to your group leader.");
        router.refresh();
      } finally {
        approvalTurnstile.reset();
      }
    });
  };

  const progressStage = getGroupProgressStageFromEvaluation(evaluation);
  const groupDetails =
    evaluation.status === "not_found" ? undefined : evaluation.groupDetails;

  const renderWithProgress = (card: React.ReactNode) => {
    if (!progressStage) {
      return card;
    }
    return (
      <div className="flex flex-col gap-6">
        {needsJoinTurnstile ? (
          <div
            ref={joinTurnstile.containerRef}
            className="sr-only"
            aria-hidden="true"
          />
        ) : null}
        {needsApprovalTurnstile ? (
          <div
            ref={approvalTurnstile.containerRef}
            className="sr-only"
            aria-hidden="true"
          />
        ) : null}
        <div className="mx-auto flex w-full max-w-lg flex-col gap-3">
          <GroupProgressTracker
            stage={progressStage}
            requireApproval={groupDetails?.requireApproval}
          />
          <GroupCapacityAndCutoffInfo groupDetails={groupDetails} />
        </div>
        {card}
      </div>
    );
  };

  if (evaluation.status === "not_found") {
    return (
      <Card className="w-full max-w-lg mx-auto">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Ban className="text-destructive" />
            Group Link Not Found
          </CardTitle>
          <CardDescription>
            This group registration link is invalid or has been replaced with a
            new join code.
          </CardDescription>
        </CardHeader>
        <CardFooter>
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href="/" />}>
            Return Home
          </Button>
        </CardFooter>
      </Card>
    );
  }

  if (evaluation.status === "already_manager") {
    return (
      <Card className="w-full max-w-lg mx-auto">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ShieldCheck />
            You Manage This Group
          </CardTitle>
          <CardDescription>{evaluation.groupName}</CardDescription>
        </CardHeader>
        <CardContent>
          <Alert>
            <AlertTitle>Group Manager Account</AlertTitle>
            <AlertDescription>
              You are already assigned as a manager for{" "}
              <strong>{evaluation.groupName}</strong>. Share this link with your
              students, or open the manager dashboard to manage settings and
              members.
            </AlertDescription>
          </Alert>
        </CardContent>
        <CardFooter className="flex flex-wrap gap-2">
          <Button
            nativeButton={false}
            render={<Link href="/group-registrations" />}>
            Open Manager Dashboard
            <ArrowRight data-icon="inline-end" />
          </Button>
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href="/" />}>
            Return Home
          </Button>
        </CardFooter>
      </Card>
    );
  }

  if (evaluation.status === "join_failed") {
    return renderWithProgress(
      <Card className="w-full max-w-lg mx-auto">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <AlertTriangle className="text-destructive" />
            Unable to Complete Group Join
          </CardTitle>
          <CardDescription>{evaluation.groupName}</CardDescription>
        </CardHeader>
        <CardContent>
          <Alert variant="destructive">
            <AlertTitle>Join Failed</AlertTitle>
            <AlertDescription>{evaluation.error}</AlertDescription>
          </Alert>
        </CardContent>
        <CardFooter className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => router.refresh()}>
            <RefreshCw data-icon="inline-start" />
            Try Again
          </Button>
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href="/" />}>
            Return Home
          </Button>
        </CardFooter>
      </Card>,
    );
  }

  if (evaluation.status === "approval_blocked") {
    return renderWithProgress(
      <Card className="w-full max-w-lg mx-auto">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Ban className="text-destructive" />
            Blocked From Group Registration
          </CardTitle>
          <CardDescription>{evaluation.groupName}</CardDescription>
        </CardHeader>
        <CardContent>
          <Alert variant="destructive">
            <AlertTitle>Access Restricted</AlertTitle>
            <AlertDescription>
              A group leader has blocked your account from joining{" "}
              <strong>{evaluation.groupName}</strong>. Contact your group leader
              if you believe this was a mistake.
            </AlertDescription>
          </Alert>
        </CardContent>
        <CardFooter>
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href="/" />}>
            Return Home
          </Button>
        </CardFooter>
      </Card>,
    );
  }

  if (evaluation.status === "closed") {
    return renderWithProgress(
      <Card className="w-full max-w-lg mx-auto">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Clock className="text-destructive" />
            Group Registration Closed
          </CardTitle>
          <CardDescription>{evaluation.groupName}</CardDescription>
        </CardHeader>
        <CardContent>
          <Alert variant="destructive">
            <AlertTitle>Registration Cutoff Passed</AlertTitle>
            <AlertDescription>
              The cutoff time for {evaluation.groupName} has passed and new
              members can no longer join using this link. Contact your group
              leader if you believe this is a mistake.
            </AlertDescription>
          </Alert>
        </CardContent>
        <CardFooter>
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href="/" />}>
            Return Home
          </Button>
        </CardFooter>
      </Card>,
    );
  }

  if (evaluation.status === "full") {
    return renderWithProgress(
      <Card className="w-full max-w-lg mx-auto">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Users className="text-destructive" />
            Group Registration Full
          </CardTitle>
          <CardDescription>{evaluation.groupName}</CardDescription>
        </CardHeader>
        <CardContent>
          <Alert variant="destructive">
            <AlertTitle>Maximum Head Count Reached</AlertTitle>
            <AlertDescription>
              {evaluation.groupName} has reached its maximum member cap and is
              no longer accepting new members. Contact your group leader if you
              believe this is a mistake.
            </AlertDescription>
          </Alert>
        </CardContent>
        <CardFooter>
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href="/" />}>
            Return Home
          </Button>
        </CardFooter>
      </Card>,
    );
  }

  if (
    evaluation.status === "wrong_provider" ||
    evaluation.status === "wrong_domain"
  ) {
    const providerLabel =
      evaluation.status === "wrong_provider"
        ? SIGN_IN_PROVIDER_LABELS[evaluation.requiredSignInProvider]
        : null;

    return renderWithProgress(
      <Card className="w-full max-w-lg mx-auto">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ShieldAlert className="text-destructive" />
            Account Does Not Meet Group Requirements
          </CardTitle>
          <CardDescription>{evaluation.groupName}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Alert variant="destructive">
            <AlertTitle>
              {evaluation.status === "wrong_provider"
                ? `${providerLabel} Sign-In Required`
                : "Email Domain Not Allowed"}
            </AlertTitle>
            <AlertDescription>
              {evaluation.status === "wrong_provider"
                ? `${evaluation.groupName} requires members to sign in with ${providerLabel}. Your current account is not linked to ${providerLabel}.`
                : `${evaluation.groupName} requires an email address ending in @${evaluation.allowedEmailDomain}, but you are signed in as ${evaluation.userEmail}.`}
            </AlertDescription>
          </Alert>
          <p className="text-sm text-muted-foreground">
            Please sign out and revisit this invite link using an eligible
            account. If you unintentionally created your current account, you
            can delete it from your user settings page.
          </p>
        </CardContent>
        <CardFooter className="flex flex-wrap gap-2">
          <Button
            onClick={handleSignOutAndRevisit}
            disabled={signingOut}
            variant="destructive">
            {signingOut ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <LogOut data-icon="inline-start" />
            )}
            Sign Out & Try Again
          </Button>
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href="/" />}>
            Cancel
          </Button>
        </CardFooter>
      </Card>,
    );
  }

  if (evaluation.status === "in_other_group") {
    return renderWithProgress(
      <Card className="w-full max-w-lg mx-auto">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Users className="text-destructive" />
            Already in Another Group Registration
          </CardTitle>
          <CardDescription>{evaluation.groupName}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <Alert variant="destructive">
            <AlertTitle>Single Group Limit</AlertTitle>
            <AlertDescription>
              You are already a member of{" "}
              <strong>{evaluation.currentGroupName}</strong>. Each participant
              can belong to only one group registration at a time.
            </AlertDescription>
          </Alert>
          <p className="text-sm text-muted-foreground">
            Please reach out to your current group&apos;s leader to be removed
            from {evaluation.currentGroupName} before joining{" "}
            {evaluation.groupName}.
          </p>
        </CardContent>
        <CardFooter>
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href="/" />}>
            Return Home
          </Button>
        </CardFooter>
      </Card>,
    );
  }

  if (evaluation.status === "conflict_hacker_to_visiting") {
    return renderWithProgress(
      <Card className="w-full max-w-lg mx-auto">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <AlertTriangle className="text-destructive" />
            Registration Type Conflict
          </CardTitle>
          <CardDescription>{evaluation.groupName}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Alert variant="destructive">
            <AlertTitle>Already Registered</AlertTitle>
            <AlertDescription>
              Your account is already registered, so it cannot join the visiting
              group <strong>{evaluation.groupName}</strong>.
            </AlertDescription>
          </Alert>
          <p className="text-sm text-muted-foreground">
            If you meant to join as a visitor under a different account, sign
            out and revisit this link. If this account was created
            unintentionally, you can delete it from your user settings page.
          </p>
        </CardContent>
        <CardFooter className="flex flex-wrap gap-2">
          <Button
            onClick={handleSignOutAndRevisit}
            disabled={signingOut}
            variant="destructive">
            {signingOut ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <LogOut data-icon="inline-start" />
            )}
            Sign Out & Try Again
          </Button>
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href="/" />}>
            Return Home
          </Button>
        </CardFooter>
      </Card>,
    );
  }

  if (evaluation.status === "conflict_visitor_to_participating") {
    return renderWithProgress(
      <Card className="w-full max-w-lg mx-auto">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <AlertTriangle className="text-destructive" />
            Visitor Registration Conflict
          </CardTitle>
          <CardDescription>{evaluation.groupName}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <Alert variant="destructive">
            <AlertTitle>Currently Registered as a Visitor</AlertTitle>
            <AlertDescription>
              You are currently registered as a visitor
              {evaluation.currentGroupName ? (
                <>
                  {" "}
                  with <strong>{evaluation.currentGroupName}</strong>
                </>
              ) : null}{" "}
              and cannot join a participating group registration while your
              visitor registration is active.
            </AlertDescription>
          </Alert>
          <p className="text-sm text-muted-foreground">
            Please reach out to your visiting group&apos;s leader to be removed
            {evaluation.currentGroupName
              ? ` from ${evaluation.currentGroupName}`
              : ""}{" "}
            first, then revisit this invite link.
          </p>
        </CardContent>
        <CardFooter>
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href="/" />}>
            Return Home
          </Button>
        </CardFooter>
      </Card>,
    );
  }

  if (evaluation.status === "conflict_incompatible_role") {
    return renderWithProgress(
      <Card className="w-full max-w-lg mx-auto">
        <CardHeader>
          <CardTitle>Incompatible Registration Role</CardTitle>
          <CardDescription>{evaluation.groupName}</CardDescription>
        </CardHeader>
        <CardContent>
          <Alert variant="destructive">
            <AlertTitle>Cannot Join Group</AlertTitle>
            <AlertDescription>
              Your account is already registered with role{" "}
              <strong>{evaluation.currentRole}</strong>, which is not compatible
              with this group registration.
            </AlertDescription>
          </Alert>
        </CardContent>
        <CardFooter>
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href="/" />}>
            Return Home
          </Button>
        </CardFooter>
      </Card>,
    );
  }

  if (evaluation.status === "approval_required") {
    return renderWithProgress(
      <Card className="w-full max-w-lg mx-auto">
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2">
              <ShieldCheck />
              Approval Required
            </CardTitle>
            <Badge variant="secondary">
              {evaluation.registrationType === "visiting"
                ? "Visiting Group"
                : "Participating Group"}
            </Badge>
          </div>
          <CardDescription>{evaluation.groupName}</CardDescription>
        </CardHeader>
        <CardContent>
          <Alert>
            <AlertTitle>Group Leader Approval Required</AlertTitle>
            <AlertDescription>
              <strong>{evaluation.groupName}</strong> requires approval from a
              group leader before you can join and register. Click below to
              submit a request under this account.
            </AlertDescription>
          </Alert>
        </CardContent>
        <CardFooter className="flex flex-wrap gap-2">
          <Button onClick={handleRequestApproval} disabled={isPending}>
            {isPending ? <Spinner data-icon="inline-start" /> : null}
            Request Approval
          </Button>
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href="/" />}>
            Cancel
          </Button>
        </CardFooter>
      </Card>,
    );
  }

  if (evaluation.status === "approval_pending") {
    return renderWithProgress(
      <Card className="w-full max-w-lg mx-auto">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Clock />
            Approval Pending
          </CardTitle>
          <CardDescription>{evaluation.groupName}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <Alert>
            <AlertTitle>Waiting for Group Leader Approval</AlertTitle>
            <AlertDescription>
              Your request to join <strong>{evaluation.groupName}</strong> has
              been submitted. Once your group leader approves your request,
              refresh or revisit this page under this account to proceed.
            </AlertDescription>
          </Alert>
        </CardContent>
        <CardFooter className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => router.refresh()}>
            <RefreshCw data-icon="inline-start" />
            Refresh Status
          </Button>
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href="/" />}>
            Return Home
          </Button>
        </CardFooter>
      </Card>,
    );
  }

  if (evaluation.status === "approval_rejected") {
    return renderWithProgress(
      <Card className="w-full max-w-lg mx-auto">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Ban className="text-destructive" />
            Approval Request Declined
          </CardTitle>
          <CardDescription>{evaluation.groupName}</CardDescription>
        </CardHeader>
        <CardContent>
          <Alert variant="destructive">
            <AlertTitle>Request Not Approved</AlertTitle>
            <AlertDescription>
              Your previous request to join{" "}
              <strong>{evaluation.groupName}</strong> was declined. If you
              believe this was a mistake, you can submit a new approval request
              or contact your group leader.
            </AlertDescription>
          </Alert>
        </CardContent>
        <CardFooter className="flex flex-wrap gap-2">
          <Button onClick={handleRequestApproval} disabled={isPending}>
            {isPending ? <Spinner data-icon="inline-start" /> : null}
            Request Approval Again
          </Button>
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href="/" />}>
            Return Home
          </Button>
        </CardFooter>
      </Card>,
    );
  }

  if (evaluation.status === "ready_consent_new") {
    return renderWithProgress(
      <Card className="w-full max-w-lg mx-auto">
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <CardTitle>Join {evaluation.groupName}</CardTitle>
            <Badge variant="secondary">
              {evaluation.registrationType === "visiting"
                ? "Visiting Group"
                : "Participating Group"}
            </Badge>
          </div>
          <CardDescription>
            Confirm that you want to join this group registration.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Alert>
            <AlertTitle>Group Leader Registration Control</AlertTitle>
            <AlertDescription>
              By joining <strong>{evaluation.groupName}</strong>, group leaders
              can control your registration. They will be able to view your
              membership status, prefill and lock certain registration answers,
              and manage your removal from the group.
            </AlertDescription>
          </Alert>
        </CardContent>
        <CardFooter className="flex flex-wrap gap-2">
          <Button onClick={handleAcceptJoin} disabled={isPending}>
            {isPending ? <Spinner data-icon="inline-start" /> : null}
            Accept & Continue to Registration
            <ArrowRight data-icon="inline-end" />
          </Button>
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href="/" />}>
            Decline
          </Button>
        </CardFooter>
      </Card>,
    );
  }

  if (evaluation.status === "ready_consent_overwrite") {
    return renderWithProgress(
      <Card className="w-full max-w-2xl mx-auto">
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <CardTitle>
              Move Registration Under {evaluation.groupName}
            </CardTitle>
            <Badge variant="secondary">Participating Group</Badge>
          </div>
          <CardDescription>
            You are already registered. Review the changes below before moving
            your registration under this group.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Alert>
            <AlertTitle>Registration Control & Overwritten Fields</AlertTitle>
            <AlertDescription>
              By joining <strong>{evaluation.groupName}</strong>, you may lose
              some control over your registration. Your group leader can manage
              your group membership and update locked fields on your
              registration.
            </AlertDescription>
          </Alert>

          {evaluation.overwrittenFields.length > 0 ? (
            <div className="flex flex-col gap-2">
              <p className="text-sm font-medium">
                The following fields will be overwritten and locked:
              </p>
              <div className="rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Field</TableHead>
                      <TableHead>Current Value</TableHead>
                      <TableHead>New Group Value</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {evaluation.overwrittenFields.map((item) => (
                      <TableRow key={item.field}>
                        <TableCell className="font-medium">
                          {item.label}
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          {item.currentValue}
                        </TableCell>
                        <TableCell className="font-medium">
                          {item.newValue}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              No existing registration fields will be overwritten at this time,
              though your group leader may lock fields in the future.
            </p>
          )}
          <Separator />
        </CardContent>
        <CardFooter className="flex flex-wrap gap-2">
          <Button onClick={handleAcceptJoin} disabled={isPending}>
            {isPending ? <Spinner data-icon="inline-start" /> : null}
            Move Registration Under Group
            <ArrowRight data-icon="inline-end" />
          </Button>
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href="/" />}>
            Cancel
          </Button>
        </CardFooter>
      </Card>,
    );
  }

  return null;
}
