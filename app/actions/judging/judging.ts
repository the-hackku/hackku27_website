import { forbidden } from "next/navigation";
import type { JudgingConfigSelect } from "@/db/schema";
import { getAuthorizedSession } from "@/lib/auth/auth";
import { db } from "@/lib/db";

export const DEFAULT_JUDGING_CONFIG: Omit<JudgingConfigSelect, "updatedAt"> & {
  updatedAt: Date;
} = {
  id: "singleton",
  phase: "NOT_STARTED",
  isPaused: false,
  isRehearsal: false,
  keepRehearsalLogs: true,
  startedAt: null,
  phaseStartedAt: null,
  endedAt: null,
  updatedAt: new Date(0),
};

export function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.length > 0) {
    return error.message;
  }
  return fallback;
}

export async function getOrCreateJudgingConfig(): Promise<JudgingConfigSelect> {
  const existing = await db.query.judgingConfig.findFirst({
    where: {
      id: "singleton",
    },
  });
  return existing ?? DEFAULT_JUDGING_CONFIG;
}

export async function getAuthenticatedJudge() {
  const session = await getAuthorizedSession({ skipCache: true });

  const [judgeInfo, config] = await Promise.all([
    db.query.judgeInfo.findFirst({
      where: {
        userId: session.session.userId,
      },
      with: {
        currentlyJudgingProject: true,
        sponsorAssignment: true,
      },
    }),
    getOrCreateJudgingConfig(),
  ]);

  if (!judgeInfo || (!config.isRehearsal && judgeInfo?.isDemo)) {
    forbidden();
  }
  return judgeInfo;
}

export async function getAuthenticatedJudgingUser() {
  const session = await getAuthorizedSession(
    { skipCache: true },
    { judging: ["participate"] },
  );

  const { userId } = session.session;
  const [judgeInfo, config] = await Promise.all([
    db.query.judgeInfo.findFirst({
      where: { userId },
      with: {
        currentlyJudgingProject: true,
        sponsorAssignment: true,
      },
    }),
    getOrCreateJudgingConfig(),
  ]);

  if (!judgeInfo || (!config.isRehearsal && judgeInfo?.isDemo)) {
    forbidden();
  }

  return { userId, judgeInfo, config };
}
