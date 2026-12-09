import { getOrCreateJudgingConfig } from "@/app/actions/judging/judging";
import type { EventTrack } from "@/db/schema";

export const TRACKS: readonly EventTrack[] = ["GENERAL", "THEME"];

export const EXPECTED_VISITS_PER_JUDGE = 13;
export const MIN_VIEWS_FLOOR = 3;
export const TARGET_MAX_PROJECTS_PER_JUDGE = 3.0;
export const SPONSOR_TEAMS_PER_REP = 15;

export async function getJudgingAuditLogType(): Promise<
  "judging" | "judging_rehearsal"
> {
  const config = await getOrCreateJudgingConfig();
  return config.isRehearsal ? "judging_rehearsal" : "judging";
}
