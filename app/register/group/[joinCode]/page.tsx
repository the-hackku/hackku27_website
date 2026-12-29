import { ArrowRight, Ban, Clock, Users } from "lucide-react";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import {
  evaluateGroupJoin,
  getPublicGroupInfo,
  joinGroupRegistration,
} from "@/app/actions/groupRegistration/join";
import { GroupJoinView } from "@/components/group-registration/GroupJoinView";
import { GroupProgressTracker } from "@/components/group-registration/GroupProgressTracker";
import { GroupCardSkeleton } from "@/components/group-registration/GroupSkeletons";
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
import { auth } from "@/lib/auth/auth";
import { SIGN_IN_PROVIDER_LABELS } from "@/types/schemas/groupRegistrationOrg";

interface GroupJoinPageProps {
  params: Promise<{ joinCode: string }>;
}

async function GroupJoinContent({ params }: GroupJoinPageProps) {
  const [{ joinCode }, session] = await Promise.all([
    params,
    auth.api.getSession({
      headers: await headers(),
    }),
  ]);

  // Unauthenticated visitor: return ONLY minimal public info (name, requiredSignInProvider, isClosed).
  if (!session?.session) {
    const publicInfo = await getPublicGroupInfo(joinCode);

    if (!publicInfo.exists) {
      return (
        <div className="container mx-auto max-w-2xl px-4 py-12">
          <Card className="w-full max-w-lg mx-auto">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Ban className="text-destructive" />
                Group Link Not Found
              </CardTitle>
              <CardDescription>
                This group registration link is invalid or has been replaced
                with a new join code.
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
        </div>
      );
    }

    if (publicInfo.isClosed) {
      return (
        <div className="container mx-auto max-w-2xl px-4 py-12">
          <Card className="w-full max-w-lg mx-auto">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Clock className="text-destructive" />
                Group Registration Closed
              </CardTitle>
              <CardDescription>{publicInfo.name}</CardDescription>
            </CardHeader>
            <CardContent>
              <Alert variant="destructive">
                <AlertTitle>Registration Cutoff Passed</AlertTitle>
                <AlertDescription>
                  The cutoff time for {publicInfo.name} has passed and new
                  members can no longer join using this link.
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
          </Card>
        </div>
      );
    }

    if (publicInfo.isFull) {
      return (
        <div className="container mx-auto max-w-2xl px-4 py-12">
          <Card className="w-full max-w-lg mx-auto">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Users className="text-destructive" />
                Group Registration Full
              </CardTitle>
              <CardDescription>{publicInfo.name}</CardDescription>
            </CardHeader>
            <CardContent>
              <Alert variant="destructive">
                <AlertTitle>Maximum Head Count Reached</AlertTitle>
                <AlertDescription>
                  {publicInfo.name} has reached its maximum member cap and is no
                  longer accepting new members. Contact your group leader if you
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
          </Card>
        </div>
      );
    }

    const signInHref = `/signin?callbackURL=${encodeURIComponent(
      `/register/group/${joinCode}`,
    )}&joinCode=${encodeURIComponent(joinCode)}`;

    return (
      <div className="container mx-auto flex max-w-2xl flex-col gap-6 px-4 py-12">
        <GroupProgressTracker stage="sign_in" className="mx-auto max-w-lg" />
        <Card className="w-full max-w-lg mx-auto">
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <CardTitle>Join {publicInfo.name}</CardTitle>
              {publicInfo.requiredSignInProvider ? (
                <Badge variant="secondary">
                  {SIGN_IN_PROVIDER_LABELS[publicInfo.requiredSignInProvider]}{" "}
                  required
                </Badge>
              ) : null}
            </div>
            <CardDescription>
              Sign in or create an account to join this HackKU group
              registration.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground">
              {publicInfo.requiredSignInProvider
                ? `This group requires signing in with ${SIGN_IN_PROVIDER_LABELS[publicInfo.requiredSignInProvider]}.`
                : "Continue to sign in and verify your eligibility for this group."}
            </p>
          </CardContent>
          <CardFooter>
            <Button nativeButton={false} render={<Link href={signInHref} />}>
              Continue to Sign In
              <ArrowRight data-icon="inline-end" />
            </Button>
          </CardFooter>
        </Card>
      </div>
    );
  }

  // Authenticated visitor: run full server-side evaluation.
  const evaluation = await evaluateGroupJoin(joinCode);

  if (evaluation.status === "already_member") {
    redirect(evaluation.isRegistered ? "/profile" : "/register");
  }

  // Brand-new account created via the group link (verified via httpOnly cookie) = implicit consent.
  if (evaluation.status === "ready_implicit_join") {
    const joinResult = await joinGroupRegistration(joinCode, {
      implicit: true,
    });
    if (joinResult.success) {
      redirect(joinResult.data.redirectTo);
    }
    return (
      <div className="container mx-auto max-w-2xl px-4 py-12">
        <GroupJoinView
          joinCode={joinCode}
          evaluation={{
            status: "join_failed",
            groupName: evaluation.groupName,
            error: joinResult.error,
            groupDetails: evaluation.groupDetails,
          }}
        />
      </div>
    );
  }

  return (
    <div className="container mx-auto max-w-2xl px-4 py-12">
      <GroupJoinView joinCode={joinCode} evaluation={evaluation} />
    </div>
  );
}

export default function GroupJoinPage(props: GroupJoinPageProps) {
  return (
    <Suspense fallback={<GroupCardSkeleton />}>
      <GroupJoinContent {...props} />
    </Suspense>
  );
}
