import { ShieldAlertIcon } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { forbidden, redirect, unauthorized } from "next/navigation";
import { Suspense } from "react";
import { JudgeCheckInCard } from "@/components/judging/JudgeCheckInCard";
import { JudgingSkeleton } from "@/components/judging/JudgingSkeleton";
import { Card, CardContent } from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { auth } from "@/lib/auth/auth";
import { db } from "@/lib/db";
import type { JudgeIdentityDTO } from "@/types/components/judging";

const JUDGE_PROFILE_NOT_CONFIGURED_CARD = (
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

async function JudgeCheckInContent() {
  const requestHeaders = await headers();
  const session = await auth.api.getSession({
    headers: requestHeaders,
    query: { disableCookieCache: true },
  });
  if (!session) {
    unauthorized();
  }

  const [permResult, judgeInfo, judgingConfig] = await Promise.all([
    auth.api.userHasPermission({
      body: {
        userId: session.session.userId,
        permissions: { judging: ["participate"] },
      },
    }),
    db.query.judgeInfo.findFirst({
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
    }),
    db.query.judgingConfig.findFirst({
      where: {
        id: "singleton",
      },
    }),
  ]);

  const isRehearsal = judgingConfig?.isRehearsal ?? false;
  const isRehearsalDemoJudge = isRehearsal && Boolean(judgeInfo?.isDemo);
  if (!(permResult.success || isRehearsalDemoJudge)) {
    forbidden();
  }

  const country =
    requestHeaders.get("x-vercel-ip-country")?.trim().toUpperCase() ?? null;
  const isOutsideUS = isRehearsal
    ? false
    : process.env.NODE_ENV === "development"
      ? country !== null && country !== "US"
      : country !== "US";

  if (!judgeInfo) {
    return JUDGE_PROFILE_NOT_CONFIGURED_CARD;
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

  const phase = judgingConfig?.phase ?? "NOT_STARTED";

  return (
    <JudgeCheckInCard
      judge={judge}
      phase={phase}
      isGeoBlocked={isOutsideUS}
      isRehearsal={isRehearsal}
    />
  );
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
