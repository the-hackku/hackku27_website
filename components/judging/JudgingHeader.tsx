import {
  formatPhaseLabel,
  formatTrackLabel,
  type JudgeIdentityDTO,
  type JudgingWorkspaceMode,
} from "@/components/judging/types";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";

interface JudgingHeaderProps {
  judge: JudgeIdentityDTO;
  mode: JudgingWorkspaceMode;
  completedCount: number;
}

export function JudgingHeader({
  judge,
  mode,
  completedCount,
}: JudgingHeaderProps) {
  const assignmentLabel = judge.sponsorChallenge
    ? `Sponsor · ${judge.sponsorChallenge.name}`
    : formatTrackLabel(judge.track);

  const phaseLabel =
    mode === "PODIUM"
      ? formatPhaseLabel("PODIUM")
      : mode === "SPONSOR_COMPLETE"
        ? "Expo Complete"
        : formatPhaseLabel("MAIN_EXPO");

  return (
    <Card size="sm" className="w-full">
      <CardContent className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-base font-bold tracking-tight">HackKU Judging</h1>
          <Badge variant="secondary">{assignmentLabel}</Badge>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="outline">{phaseLabel}</Badge>
          <span className="text-xs font-medium text-muted-foreground tabular-nums">
            {completedCount} visited
          </span>
        </div>
      </CardContent>
    </Card>
  );
}
