import type { getJudgingAdminDashboardData } from "@/app/actions/judging/admin/dashboard";
import type { EventTrack, JudgingPhase } from "@/db/schema";

export type JudgingAdminDashboardData = Awaited<
  ReturnType<typeof getJudgingAdminDashboardData>
>;

export type ActiveJudgeRow = JudgingAdminDashboardData["activeJudges"][number];
export type AllJudgeRow = JudgingAdminDashboardData["allJudges"][number];
export type JudgingProjectRow = JudgingAdminDashboardData["projects"][number];
export type JudgingPanelRow = JudgingAdminDashboardData["panels"][number];
export type JudgingChallengeRow =
  JudgingAdminDashboardData["challenges"][number];
export type JudgingAdminPermissions = JudgingAdminDashboardData["permissions"];
export type JudgingPanelCandidate =
  JudgingAdminDashboardData["panelOptions"]["candidates"][number];
export type JudgingChallengeOption =
  JudgingAdminDashboardData["panelOptions"]["challenges"][number];

export interface PhaseMeta {
  label: string;
  description: string;
  confirmWarning?: string;
}

export const PHASE_ORDER: readonly JudgingPhase[] = [
  "NOT_STARTED",
  "CHECK_IN",
  "MAIN_EXPO",
  "PODIUM",
  "FINALS",
  "ENDED",
];

export const PHASE_META: Record<JudgingPhase, PhaseMeta> = {
  NOT_STARTED: {
    label: "Not Started",
    description:
      "Judging has not started yet. Judges and teams cannot check in until you open Check-In.",
  },
  CHECK_IN: {
    label: "Check-In",
    description:
      "Check-In is open. Judges and project teams can check in at the venue before judging begins.",
    confirmWarning:
      "Opening Check-In allows judges and teams to mark themselves present before the expo begins.",
  },
  MAIN_EXPO: {
    label: "Main Expo",
    description:
      "Judges are actively visiting tables, comparing projects, and scoring entered challenges.",
    confirmWarning:
      "Starting Main Expo allows checked-in judges to start receiving project table assignments.",
  },
  PODIUM: {
    label: "Top-4 Podium",
    description:
      "Judges finish their current table and pick their Top 4 favorite projects from the ones they visited.",
    confirmWarning:
      "Moving to Top-4 Podium stops new project assignments and prompts judges to rank their favorite visited projects.",
  },
  FINALS: {
    label: "Finals",
    description:
      "Finals judge panels review the top shortlisted track and challenge finalists.",
    confirmWarning:
      "Entering Finals clears all active table assignments and resumes judging if paused.",
  },
  ENDED: {
    label: "Ended",
    description:
      "Judging is closed and all active table assignments have been cleared.",
    confirmWarning:
      "Ending judging closes all judging activity and clears all active table assignments. You can still return to Finals if needed.",
  },
};

export const TRACK_LABELS: Record<EventTrack, string> = {
  GENERAL: "General Track",
  THEME: "Theme Track",
};

export function formatDecimal(value: number, digits = 2): string {
  if (!Number.isFinite(value)) {
    return "—";
  }
  return value.toFixed(digits);
}

export function formatPercent(value: number): string {
  if (!Number.isFinite(value)) {
    return "—";
  }
  return `${(value * 100).toFixed(1)}%`;
}
