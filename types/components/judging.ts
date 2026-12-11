import type { EventTrack, JudgingPhase, ProjectSelect } from "@/db/schema";
import type { ComparisonRatingInput } from "@/types/schemas/judging";

export interface JudgingProjectDTO {
  id: string;
  name: string;
  description: string;
  repoURL: string;
  location: string | null;
  challengeIds: string[];
  judgeLockExpiresAt: string | null;
}

export interface HackathonChallengeDTO {
  id: string;
  name: string;
  description: string | null;
}

export interface JudgeIdentityDTO {
  judgeInfoId: string;
  userName: string;
  userEmail: string;
  track: EventTrack | null;
  sponsorChallenge: {
    id: string;
    name: string;
  } | null;
  isPresent: boolean;
  isPodiumLocked: boolean;
}

export interface PodiumProjectDTO {
  id: string;
  name: string;
  location: string | null;
  description: string;
  comment?: string | null;
}

export interface JudgeFinalsPanelDTO {
  id: string;
  label: string;
}

export interface FinalsPanelFinalistDTO {
  id: string;
  name: string;
  description: string;
  repoURL: string;
  location: string | null;
  track: EventTrack | null;
  assignmentLabels: string[];
  visitStatus: "UNVISITED" | "BUSY" | "COMPLETED" | "ABSENT";
}

export interface FinalsPanelWinnerDTO {
  rank: number;
  projectId: string;
  projectName: string;
  location: string | null;
}

export interface FinalsPanelAssignmentDTO {
  key: string;
  type: "TRACK" | "CHALLENGE";
  track: EventTrack | null;
  challengeId: string | null;
  label: string;
  maxPlacements: number;
  finalistIds: string[];
  submittedWinners: FinalsPanelWinnerDTO[];
}

export interface FinalsPanelMemberDTO {
  id: string;
  name: string;
  isReady: boolean;
}

export interface FinalsPanelStateDTO {
  id: string;
  label: string;
  assignments: FinalsPanelAssignmentDTO[];
  members: FinalsPanelMemberDTO[];
  isCurrentUserReady: boolean;
  readyCount: number;
  finalists: FinalsPanelFinalistDTO[];
  currentProject: JudgingProjectDTO | null;
  visitedCount: number;
  totalFinalists: number;
  allVisited: boolean;
}

export interface SponsorCandidateProjectDTO {
  id: string;
  name: string;
  description: string;
  location: string | null;
  track: EventTrack | null;
  visitedByJudge: boolean;
}

export type JudgingWorkspaceMode =
  | "WAITING"
  | "ACTIVE_PROJECT"
  | "PODIUM"
  | "SPONSOR_COMPLETE"
  | "FINALS_PANEL"
  | "THANK_YOU";

export const PAIRWISE_OPTIONS: ReadonlyArray<{
  value: ComparisonRatingInput;
  label: string;
  shortHint: string;
}> = [
  { value: -2, label: "Much Worse", shortHint: "Clearly weaker" },
  { value: -1, label: "Slightly Worse", shortHint: "A bit weaker" },
  { value: 1, label: "Slightly Better", shortHint: "A bit stronger" },
  { value: 2, label: "Much Better", shortHint: "Clearly stronger" },
];

export const INTEGRATION_RUBRIC_OPTIONS: ReadonlyArray<{
  value: 0 | 1 | 2 | 3;
  label: string;
}> = [
  { value: 0, label: "None / Superficial" },
  { value: 1, label: "Partial" },
  { value: 2, label: "Solid Use" },
  { value: 3, label: "Central Pillar" },
];

export const EXECUTION_RUBRIC_OPTIONS: ReadonlyArray<{
  value: 0 | 1 | 2 | 3;
  label: string;
}> = [
  { value: 0, label: "Mocked / Broken" },
  { value: 1, label: "Basic / Rough" },
  { value: 2, label: "Functional" },
  { value: 3, label: "Standout" },
];

export function toJudgingProjectDTO(project: ProjectSelect): JudgingProjectDTO {
  return {
    id: project.id,
    name: project.name,
    description: project.description,
    repoURL: project.repoURL,
    location: project.location,
    challengeIds: project.challengeIds ?? [],
    judgeLockExpiresAt: project.judgeLockExpiresAt
      ? project.judgeLockExpiresAt.toISOString()
      : null,
  };
}

export function formatTrackLabel(track: EventTrack | null): string {
  if (track === "GENERAL") {
    return "General Track";
  }
  if (track === "THEME") {
    return "Theme Track";
  }
  return "Unassigned";
}

export function formatPhaseLabel(phase: JudgingPhase): string {
  switch (phase) {
    case "NOT_STARTED":
      return "Waiting to Start";
    case "MAIN_EXPO":
      return "Phase 1 · Main Expo";
    case "PODIUM":
      return "Phase 2 · Top-4 Podium";
    case "FINALS":
      return "Phase 3 · Finals";
    case "CHECK_IN":
      return "Check-In Open";
    case "ENDED":
      return "Judging Ended";
  }
}
