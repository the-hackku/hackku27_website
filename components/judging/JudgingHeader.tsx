import { memo } from "react";
import { JudgingPhaseIcon } from "@/components/judging/JudgingPhaseIcon";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import type { JudgingPhase } from "@/db/schema";
import {
  formatPhaseLabel,
  formatTrackLabel,
  type JudgeIdentityDTO,
  type JudgingWorkspaceMode,
} from "@/types/components/judging";

interface JudgingHeaderProps {
  judge: JudgeIdentityDTO;
  mode: JudgingWorkspaceMode;
  completedCount: number;
}

function JudgingHeaderImpl({
  judge,
  mode,
  completedCount,
}: JudgingHeaderProps) {
  const assignmentLabel = judge.sponsorChallenge
    ? `Sponsor · ${judge.sponsorChallenge.name}`
    : formatTrackLabel(judge.track);

  const phaseForBadge: JudgingPhase =
    mode === "PODIUM"
      ? "PODIUM"
      : mode === "FINALS_PANEL"
        ? "FINALS"
        : mode === "THANK_YOU" || mode === "SPONSOR_COMPLETE"
          ? "ENDED"
          : "MAIN_EXPO";

  const phaseLabel =
    mode === "PODIUM"
      ? formatPhaseLabel("PODIUM")
      : mode === "FINALS_PANEL"
        ? formatPhaseLabel("FINALS")
        : mode === "SPONSOR_COMPLETE"
          ? "Expo Complete"
          : mode === "THANK_YOU"
            ? "Judging Complete"
            : formatPhaseLabel("MAIN_EXPO");

  return (
    <Card size="sm" className="w-full">
      <CardContent className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-base font-bold tracking-tight">HackKU Judging</h1>
          <Badge variant="secondary">{assignmentLabel}</Badge>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="outline">
            <JudgingPhaseIcon phase={phaseForBadge} data-icon="inline-start" />
            {phaseLabel}
          </Badge>
          <span className="text-xs font-medium text-muted-foreground tabular-nums">
            {completedCount} visited
          </span>
        </div>
      </CardContent>
    </Card>
  );
}

export const JudgingHeader = memo(JudgingHeaderImpl);
