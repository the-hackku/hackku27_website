import { and, eq } from "drizzle-orm";
import { ShieldAlertIcon } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { forbidden, redirect, unauthorized } from "next/navigation";
import { Suspense } from "react";
import { buildJudgeFinalsPanelStates } from "@/app/actions/judging/finals";
import {
  formatPanelLabel,
  getPanelChallengeIds,
  getPanelTracks,
} from "@/app/actions/judging/judging";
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
    return JUDGE_PROFILE_NOT_CONFIGURED_CARD;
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
            panelChallengeId: true,
            panelTracks: true,
            panelChallengeIds: true,
            panelUserIds: true,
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
          columns: {
            id: true,
            name: true,
            description: true,
            location: true,
            track: true,
            challengeIds: true,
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

  const challengeNameById = new Map(
    hackathonChallenges.map((c) => [c.id, c.name]),
  );
  const assignedFinalsPanels: JudgeFinalsPanelDTO[] = [];
  for (const panel of finalsPanels) {
    if (!panel.panelUserIds.includes(session.session.userId)) {
      continue;
    }
    assignedFinalsPanels.push({
      id: panel.id,
      label: formatPanelLabel(
        getPanelTracks(panel),
        getPanelChallengeIds(panel),
        challengeNameById,
      ),
    });
  }

  const expectedVisitType = isSponsor ? "SPONSOR" : "TRACK";

  let completedCount = 0;
  let lastCompletedVisit: (typeof visits)[number] | null = null;
  let busyVisit: (typeof visits)[number] | null = null;
  const visitedProjectIdSet = new Set<string>();
  const initialVisitedProjects: PodiumProjectDTO[] = [];

  for (const visit of visits) {
    if (
      visit.currentProject.isDemo !== isRehearsal ||
      visit.type !== expectedVisitType
    ) {
      continue;
    }
    if (visit.status === "COMPLETED") {
      completedCount += 1;
      lastCompletedVisit = visit;
      const project = visit.currentProject;
      if (!visitedProjectIdSet.has(project.id)) {
        visitedProjectIdSet.add(project.id);
        initialVisitedProjects.push({
          id: project.id,
          name: project.name,
          location: project.location,
          description: project.description,
          comment: visit.comment,
        });
      }
    } else if (visit.status === "BUSY" && busyVisit === null) {
      busyVisit = visit;
    }
  }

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

  const initialPreviousProject: JudgingProjectDTO | null =
    !isSponsor && lastCompletedVisit?.currentProject
      ? toJudgingProjectDTO(lastCompletedVisit.currentProject)
      : null;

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

  const challenges: HackathonChallengeDTO[] = hackathonChallenges;

  const initialPodiumIds = judgeInfo.judgePodiums.map(
    (entry) => entry.projectId,
  );

  const sponsorChallengeId = judgeInfo.sponsorAssignmentId;
  const sponsorCandidates: SponsorCandidateProjectDTO[] = [];
  if (needsSponsorWinnerData && sponsorChallengeId) {
    for (const p of sponsorScopedProjects) {
      if (p.challengeIds?.includes(sponsorChallengeId)) {
        sponsorCandidates.push({
          id: p.id,
          name: p.name,
          description: p.description,
          location: p.location,
          track: p.track,
          visitedByJudge: visitedProjectIdSet.has(p.id),
        });
      }
    }
  }
  const initialSponsorWinnerId = existingSponsorResult[0]?.projectId ?? null;

  return (
    <JudgingWorkspace
      judge={judge}
      challenges={challenges}
      initialPhase={initialPhase}
      isPaused={isPaused}
      initialCurrentProject={initialCurrentProject}
      initialPreviousProject={initialPreviousProject}
      initialCompletedCount={completedCount}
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
