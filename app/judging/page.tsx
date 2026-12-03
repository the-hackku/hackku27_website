import { eq } from "drizzle-orm";
import { ShieldAlertIcon } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { JudgingSkeleton } from "@/components/judging/JudgingSkeleton";
import { JudgingWorkspace } from "@/components/judging/JudgingWorkspace";
import {
  type HackathonChallengeDTO,
  type JudgeIdentityDTO,
  type JudgingProjectDTO,
  type PodiumProjectDTO,
  toJudgingProjectDTO,
} from "@/components/judging/types";
import { Card, CardContent } from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { challenge as challengeTable } from "@/db/schema";
import { auth, hasPermissions } from "@/lib/auth/auth";
import { db } from "@/lib/db";

async function JudgingPageContent() {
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
      judgePodiums: {
        orderBy: {
          rank: "asc",
        },
      },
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

  if (!judgeInfo.isPresent) {
    redirect("/judging/checkin");
  }

  const [judgingConfig, hackathonChallenges, visits] = await Promise.all([
    db.query.judgingConfig.findFirst({
      where: {
        id: "singleton",
      },
    }),
    db
      .select({
        id: challengeTable.id,
        name: challengeTable.name,
        description: challengeTable.description,
      })
      .from(challengeTable)
      .where(eq(challengeTable.isSponsor, false)),
    db.query.projectVisit.findMany({
      where: {
        judgeId: judgeInfo.id,
      },
      orderBy: {
        createdAt: "asc",
      },
      with: {
        currentProject: true,
      },
    }),
  ]);

  const isSponsor =
    judgeInfo.track === null && judgeInfo.sponsorAssignmentId !== null;
  const expectedVisitType = isSponsor ? "SPONSOR" : "TRACK";

  const completedVisits = visits.filter(
    (visit) => visit.status === "COMPLETED" && visit.type === expectedVisitType,
  );
  const busyVisit = visits.find(
    (visit) => visit.status === "BUSY" && visit.type === expectedVisitType,
  );

  const initialPhase = judgingConfig?.phase ?? "NOT_STARTED";

  let initialCurrentProject: JudgingProjectDTO | null = null;
  if (
    initialPhase === "MAIN_EXPO" &&
    busyVisit?.currentProject &&
    busyVisit.currentProject.currentJudgeId === judgeInfo.id &&
    !busyVisit.currentProject.isAbsent &&
    !busyVisit.currentProject.isDisqualified
  ) {
    initialCurrentProject = toJudgingProjectDTO(busyVisit.currentProject);
  }

  const lastCompletedVisit =
    completedVisits.length > 0
      ? completedVisits[completedVisits.length - 1]
      : null;
  const initialPreviousProject: JudgingProjectDTO | null =
    !isSponsor && lastCompletedVisit?.currentProject
      ? toJudgingProjectDTO(lastCompletedVisit.currentProject)
      : null;

  const seenVisitedIds = new Set<string>();
  const initialVisitedProjects: PodiumProjectDTO[] = [];
  for (const visit of completedVisits) {
    const project = visit.currentProject;
    if (!seenVisitedIds.has(project.id)) {
      seenVisitedIds.add(project.id);
      initialVisitedProjects.push({
        id: project.id,
        name: project.name,
        location: project.location,
        description: project.description,
      });
    }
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

  const challenges: HackathonChallengeDTO[] = hackathonChallenges.map((c) => ({
    id: c.id,
    name: c.name,
    description: c.description,
  }));

  const initialPodiumIds = judgeInfo.judgePodiums.map(
    (entry) => entry.projectId,
  );

  return (
    <JudgingWorkspace
      judge={judge}
      challenges={challenges}
      initialPhase={initialPhase}
      initialCurrentProject={initialCurrentProject}
      initialPreviousProject={initialPreviousProject}
      initialCompletedCount={completedVisits.length}
      initialVisitedProjects={initialVisitedProjects}
      initialPodiumIds={initialPodiumIds}
    />
  );
}

export const metadata: Metadata = {
  title: "Judging | HackKU27",
};

export default function JudgingPage() {
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-4 pb-16">
      <Suspense fallback={<JudgingSkeleton />}>
        <JudgingPageContent />
      </Suspense>
    </div>
  );
}
