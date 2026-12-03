import { ShieldAlertIcon } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { JudgeCheckInCard } from "@/components/judging/JudgeCheckInCard";
import { JudgingSkeleton } from "@/components/judging/JudgingSkeleton";
import type { JudgeIdentityDTO } from "@/components/judging/types";
import { Card, CardContent } from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { auth, hasPermissions } from "@/lib/auth/auth";
import { db } from "@/lib/db";

async function JudgeCheckInContent() {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["participate"] });
  if (!session) {
    return null;
  }

  const judgeInfo = await db.query.judgeInfo.findFirst({
    where: {
      userId: session.session.userId,
    },
    with: {
      user: {
        columns: {
          name: true,
          email: true,
        },
      },
      sponsorAssignment: true,
    },
  });

  if (!judgeInfo) {
    return (
      <Card className="w-full">
        <CardContent>
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <ShieldAlertIcon />
              </EmptyMedia>
              <EmptyTitle>Judge Profile Not Configured</EmptyTitle>
              <EmptyDescription>
                Your account has judging permissions, but no track or sponsor
                assignment has been created yet. Please speak with a HackKU
                organizer.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </CardContent>
      </Card>
    );
  }

  if (judgeInfo.isPresent) {
    redirect("/judging");
  }

  const userEmail = judgeInfo.user?.email ?? "Judge";
  const judge: JudgeIdentityDTO = {
    judgeInfoId: judgeInfo.id,
    userName: judgeInfo.user?.name || userEmail,
    userEmail,
    track: judgeInfo.track,
    sponsorChallenge: judgeInfo.sponsorAssignment
      ? {
          id: judgeInfo.sponsorAssignment.id,
          name: judgeInfo.sponsorAssignment.name,
        }
      : null,
    isPresent: judgeInfo.isPresent,
    isPodiumLocked: judgeInfo.isPodiumLocked,
  };

  return <JudgeCheckInCard judge={judge} />;
}

export const metadata: Metadata = {
  title: "Judge Check-In | HackKU27",
};

export default function JudgeCheckInPage() {
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-4 px-4 pb-16">
      <Suspense fallback={<JudgingSkeleton />}>
        <JudgeCheckInContent />
      </Suspense>
    </div>
  );
}
