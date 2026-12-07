import { and, eq } from "drizzle-orm";
import { ShieldAlertIcon } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { forbidden, redirect, unauthorized } from "next/navigation";
import { Suspense } from "react";
import { buildJudgeFinalsPanelStates } from "@/app/actions/judging/finals";
import { JudgingSkeleton } from "@/components/judging/JudgingSkeleton";
import { JudgingWorkspace } from "@/components/judging/JudgingWorkspace";
import { Card, CardContent } from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  challenge as challengeTable,
  judgingResult as judgingResultTable,
} from "@/db/schema";
import { auth } from "@/lib/auth/auth";
import { db } from "@/lib/db";
import {
  type FinalsPanelStateDTO,
  type HackathonChallengeDTO,
  type JudgeFinalsPanelDTO,
  type JudgeIdentityDTO,
  type JudgingProjectDTO,
  type PodiumProjectDTO,
  type SponsorCandidateProjectDTO,
  toJudgingProjectDTO,
} from "@/types/components/judging";

async function JudgingPageContent() {
  const session = await auth.api.getSession({
    headers: await headers(),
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
        judgePodiums: {
          orderBy: {
            rank: "asc",
          },
        },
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

  const initialPhase = judgingConfig?.phase ?? "NOT_STARTED";
  const isPaused = judgingConfig?.isPaused ?? false;
  const isSponsor =
    judgeInfo.track === null && judgeInfo.sponsorAssignmentId !== null;
  const needsChallenges = initialPhase === "MAIN_EXPO";
  const needsFinalsPanels =
    initialPhase === "PODIUM" ||
    initialPhase === "FINALS" ||
    initialPhase === "ENDED";
  const needsSponsorWinnerData =
    isSponsor &&
    (initialPhase === "PODIUM" ||
      initialPhase === "FINALS" ||
      initialPhase === "ENDED");

  const [
    hackathonChallenges,
    visits,
    finalsPanels,
    initialFinalsPanelStates,
    sponsorScopedProjects,
    existingSponsorResult,
  ] = await Promise.all([
    needsChallenges
      ? db
          .select({
            id: challengeTable.id,
            name: challengeTable.name,
            description: challengeTable.description,
          })
          .from(challengeTable)
          .where(eq(challengeTable.isSponsor, false))
      : Promise.resolve([]),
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
    needsFinalsPanels
      ? db.query.judgeInfo.findMany({
          where: {
            isPanel: true,
            isDemo: isRehearsal,
          },
          columns: {
            id: true,
            panelType: true,
            panelUserIds: true,
          },
          with: {
            panelChallenge: {
              columns: {
                id: true,
                name: true,
              },
            },
          },
        })
      : Promise.resolve([]),
    initialPhase === "FINALS"
      ? buildJudgeFinalsPanelStates(
          session.session.userId,
          isRehearsal,
          initialPhase,
        )
      : Promise.resolve([] as FinalsPanelStateDTO[]),
    needsSponsorWinnerData
      ? db.query.project.findMany({
          where: {
            isDemo: isRehearsal,
            isDisqualified: false,
          },
          orderBy: {
            location: "asc",
            name: "asc",
          },
        })
      : Promise.resolve([]),
    needsSponsorWinnerData && judgeInfo.sponsorAssignmentId
      ? db
          .select({ projectId: judgingResultTable.projectId })
          .from(judgingResultTable)
          .where(
            and(
              eq(judgingResultTable.type, "SPONSOR"),
              eq(judgingResultTable.challengeId, judgeInfo.sponsorAssignmentId),
              eq(judgingResultTable.isDemo, isRehearsal),
            ),
          )
          .limit(1)
      : Promise.resolve([]),
  ]);

  const assignedFinalsPanels: JudgeFinalsPanelDTO[] = finalsPanels
    .filter((panel) => panel.panelUserIds.includes(session.session.userId))
    .map((panel) => ({
      id: panel.id,
      label:
        panel.panelType === "GENERAL"
          ? "General Track Finals"
          : panel.panelType === "THEME"
            ? "Theme Track Finals"
            : panel.panelType === "CHALLENGE" && panel.panelChallenge
              ? `${panel.panelChallenge.name} Finals`
              : "Finals Panel",
      isLeader: panel.panelUserIds[0] === session.session.userId,
    }));

  const expectedVisitType = isSponsor ? "SPONSOR" : "TRACK";

  const scopedVisits = visits.filter(
    (visit) => visit.currentProject.isDemo === isRehearsal,
  );
  const completedVisits = scopedVisits.filter(
    (visit) => visit.status === "COMPLETED" && visit.type === expectedVisitType,
  );
  const busyVisit = scopedVisits.find(
    (visit) => visit.status === "BUSY" && visit.type === expectedVisitType,
  );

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
        comment: visit.comment,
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

  const visitedProjectIdSet = new Set(
    completedVisits.map((v) => v.currentProjectId),
  );
  const sponsorChallengeId = judgeInfo.sponsorAssignmentId;
  const sponsorCandidates: SponsorCandidateProjectDTO[] =
    needsSponsorWinnerData && sponsorChallengeId
      ? sponsorScopedProjects
          .filter((p) => p.challengeIds?.includes(sponsorChallengeId))
          .map((p) => ({
            id: p.id,
            name: p.name,
            description: p.description,
            location: p.location,
            track: p.track,
            visitedByJudge: visitedProjectIdSet.has(p.id),
          }))
      : [];
  const initialSponsorWinnerId = existingSponsorResult[0]?.projectId ?? null;

  return (
    <JudgingWorkspace
      judge={judge}
      challenges={challenges}
      initialPhase={initialPhase}
      isPaused={isPaused}
      initialCurrentProject={initialCurrentProject}
      initialPreviousProject={initialPreviousProject}
      initialCompletedCount={completedVisits.length}
      initialVisitedProjects={initialVisitedProjects}
      initialPodiumIds={initialPodiumIds}
      finalsPanels={assignedFinalsPanels}
      initialFinalsPanelStates={initialFinalsPanelStates}
      sponsorCandidates={sponsorCandidates}
      initialSponsorWinnerId={initialSponsorWinnerId}
      isRehearsal={isRehearsal}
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
