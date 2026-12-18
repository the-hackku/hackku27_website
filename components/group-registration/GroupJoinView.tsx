"use client";

import {
  AlertTriangle,
  ArrowRight,
  Ban,
  Clock,
  LogOut,
  ShieldAlert,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { joinGroupRegistration } from "@/app/actions/groupRegistration/join";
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
  type GroupJoinEvaluation,
  SIGN_IN_PROVIDER_LABELS,
} from "@/types/schemas/groupRegistrationOrg";

interface GroupJoinViewProps {
  joinCode: string;
  evaluation: GroupJoinEvaluation;
}

export function GroupJoinView({ joinCode, evaluation }: GroupJoinViewProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [signingOut, setSigningOut] = useState(false);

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
      const result = await joinGroupRegistration(joinCode, {
        acceptedConsent: true,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success("You have joined the group registration!");
      router.push(result.data.redirectTo);
      router.refresh();
    });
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
          <Button variant="outline" render={<Link href="/" />}>
            Return Home
          </Button>
        </CardFooter>
      </Card>
    );
  }

  if (evaluation.status === "closed") {
    return (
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
          <Button variant="outline" render={<Link href="/" />}>
            Return Home
          </Button>
        </CardFooter>
      </Card>
    );
  }

  if (evaluation.status === "full") {
    return (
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
          <Button variant="outline" render={<Link href="/" />}>
            Return Home
          </Button>
        </CardFooter>
      </Card>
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

    return (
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
            Sign Out & Revisit Link
          </Button>
          <Button variant="outline" render={<Link href="/" />}>
            Cancel
          </Button>
        </CardFooter>
      </Card>
    );
  }

  if (evaluation.status === "in_other_group") {
    return (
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
          <Button variant="outline" render={<Link href="/" />}>
            Return Home
          </Button>
        </CardFooter>
      </Card>
    );
  }

  if (evaluation.status === "conflict_hacker_to_visiting") {
    return (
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
            <AlertTitle>
              Already Registered as a Participating Hacker
            </AlertTitle>
            <AlertDescription>
              Your account is already registered as a participating hacker, so
              it cannot join the visiting group{" "}
              <strong>{evaluation.groupName}</strong>.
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
            Sign Out & Revisit Link
          </Button>
          <Button variant="outline" render={<Link href="/" />}>
            Return Home
          </Button>
        </CardFooter>
      </Card>
    );
  }

  if (evaluation.status === "conflict_visitor_to_participating") {
    return (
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
              You are currently registered as a visitor and cannot join a
              participating group registration while your visitor registration
              is active.
            </AlertDescription>
          </Alert>
          <p className="text-sm text-muted-foreground">
            Please reach out to your visiting group&apos;s leader to be removed
            first, then revisit this invite link.
          </p>
        </CardContent>
        <CardFooter>
          <Button variant="outline" render={<Link href="/" />}>
            Return Home
          </Button>
        </CardFooter>
      </Card>
    );
  }

  if (evaluation.status === "conflict_incompatible_role") {
    return (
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
          <Button variant="outline" render={<Link href="/" />}>
            Return Home
          </Button>
        </CardFooter>
      </Card>
    );
  }

  if (evaluation.status === "ready_consent_new") {
    return (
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
            <AlertTitle>Shared Registration Control</AlertTitle>
            <AlertDescription>
              By joining <strong>{evaluation.groupName}</strong>, you may lose
              partial control over your registration. Your group leader will be
              able to view your membership status, prefill and lock certain
              registration answers, and manage your removal from the group.
            </AlertDescription>
          </Alert>
        </CardContent>
        <CardFooter className="flex flex-wrap gap-2">
          <Button onClick={handleAcceptJoin} disabled={isPending}>
            {isPending ? <Spinner data-icon="inline-start" /> : null}
            Accept & Continue to Registration
            <ArrowRight data-icon="inline-end" />
          </Button>
          <Button variant="outline" render={<Link href="/" />}>
            Decline
          </Button>
        </CardFooter>
      </Card>
    );
  }

  if (evaluation.status === "ready_consent_overwrite") {
    return (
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
          <Button variant="outline" render={<Link href="/" />}>
            Cancel
          </Button>
        </CardFooter>
      </Card>
    );
  }

  return null;
}
