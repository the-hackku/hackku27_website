"use client";

import {
  AlertTriangleIcon,
  AwardIcon,
  ChevronDownIcon,
  TrophyIcon,
} from "lucide-react";
import { useDeferredValue, useId, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { EventTrack } from "@/db/schema";
import {
  formatDecimal,
  formatPercent,
  type JudgingAdminDashboardData,
  TRACK_LABELS,
} from "@/types/components/admin/judgingAdmin";

interface ResultsFinalistsTabProps {
  results: JudgingAdminDashboardData["results"];
}

const TRACKS: readonly EventTrack[] = ["GENERAL", "THEME"];

const FIRST_PLACE_BADGE = <Badge variant="default">1st</Badge>;
const CHALLENGE_TYPE_BADGES = {
  sponsor: (
    <Badge variant="outline" className="text-[10px]">
      Sponsor
    </Badge>
  ),
  hackathon: (
    <Badge variant="outline" className="text-[10px]">
      Hackathon
    </Badge>
  ),
};
const NOT_SUBMITTED_SPAN = (
  <span className="text-xs text-muted-foreground">Not submitted yet</span>
);
const NOT_SELECTED_SPAN = (
  <span className="text-xs text-muted-foreground">Not selected</span>
);
const TRACK_FINALIST_BADGE = (
  <Badge variant="default">
    <TrophyIcon data-icon="inline-start" />
    Finalist
  </Badge>
);
const CHALLENGE_FINALIST_BADGE = <Badge variant="default">Finalist</Badge>;
const ABSENT_BADGE = <Badge variant="secondary">Absent</Badge>;
const DASH_SPAN = <span className="text-xs text-muted-foreground">—</span>;

export function ResultsFinalistsTab({ results }: ResultsFinalistsTabProps) {
  const [finalistsOnly, setFinalistsOnly] = useState(false);
  const deferredFinalistsOnly = useDeferredValue(finalistsOnly);
  const [tracksOpen, setTracksOpen] = useState(true);
  const [collapsedChallenges, setCollapsedChallenges] = useState<Set<string>>(
    () => new Set(),
  );
  const finalistsSwitchId = useId();

  const toggleChallenge = (challengeId: string, open: boolean) => {
    setCollapsedChallenges((prev) => {
      const next = new Set(prev);
      if (open) {
        next.delete(challengeId);
      } else {
        next.add(challengeId);
      }
      return next;
    });
  };

  const hasAnySubmittedWinners =
    results.submittedWinners.tracks.GENERAL.length > 0 ||
    results.submittedWinners.tracks.THEME.length > 0 ||
    results.submittedWinners.challenges.some((c) => c.winner !== null);

  const showWinnersCard =
    hasAnySubmittedWinners ||
    results.phase === "PODIUM" ||
    results.phase === "FINALS" ||
    results.phase === "ENDED";

  return (
    <div className="flex flex-col gap-6">
      {showWinnersCard ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg">
              <TrophyIcon className="size-5 text-amber-500" />
              Submitted Winners
            </CardTitle>
            <CardDescription>
              Final placements submitted by Finals panels (1st–3rd per track,
              1st per hackathon challenge) and Sponsor judges (1st per sponsor
              challenge).
            </CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="flex flex-col gap-3">
              <h3 className="text-xs font-medium text-muted-foreground uppercase">
                Track Finals Winners
              </h3>
              {TRACKS.map((track) => {
                const placements = results.submittedWinners.tracks[track];
                return (
                  <div
                    key={track}
                    className="flex flex-col gap-1.5 rounded-md border p-3">
                    <span className="text-sm font-semibold">
                      {TRACK_LABELS[track]}
                    </span>
                    {placements.length === 0
                      ? NOT_SUBMITTED_SPAN
                      : placements.map((p) => (
                          <div
                            key={p.rank}
                            className="flex items-center justify-between gap-2 text-sm">
                            <div className="flex items-center gap-2">
                              <Badge variant="secondary">#{p.rank}</Badge>
                              <span>{p.projectName}</span>
                            </div>
                            <span className="font-mono text-xs text-muted-foreground">
                              Table {p.location ?? "TBD"}
                            </span>
                          </div>
                        ))}
                  </div>
                );
              })}
            </div>

            <div className="flex flex-col gap-3">
              <h3 className="text-xs font-medium text-muted-foreground uppercase">
                Challenge Winners (1st Place)
              </h3>
              {results.submittedWinners.challenges.length === 0 ? (
                <p className="rounded-md border p-3 text-xs text-muted-foreground">
                  No challenges configured.
                </p>
              ) : (
                <div className="flex flex-col gap-2">
                  {results.submittedWinners.challenges.map((ch) => (
                    <div
                      key={ch.challengeId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium">
                          {ch.challengeName}
                        </span>
                        {
                          CHALLENGE_TYPE_BADGES[
                            ch.isSponsor ? "sponsor" : "hackathon"
                          ]
                        }
                      </div>
                      {ch.winner ? (
                        <div className="flex items-center gap-2 text-sm">
                          {FIRST_PLACE_BADGE}
                          <span className="font-medium">
                            {ch.winner.projectName}
                          </span>
                          <span className="font-mono text-xs text-muted-foreground">
                            ({ch.winner.location ?? "TBD"})
                          </span>
                        </div>
                      ) : (
                        NOT_SELECTED_SPAN
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      ) : null}

      <Collapsible
        open={tracksOpen}
        onOpenChange={setTracksOpen}
        className="flex flex-col gap-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2">
            <CollapsibleTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={
                    tracksOpen
                      ? "Collapse track rankings"
                      : "Expand track rankings"
                  }
                  className="mt-0.5 shrink-0"
                />
              }>
              <ChevronDownIcon
                className={`size-4 transition-transform ${
                  tracksOpen ? "" : "-rotate-90"
                }`}
              />
            </CollapsibleTrigger>
            <div>
              <h2 className="flex items-center gap-2 text-lg font-semibold">
                <TrophyIcon className="size-5 text-muted-foreground" />
                Track Rankings &amp; Finalists
              </h2>
              <p className="text-sm text-muted-foreground">
                Live project rankings for each track based on judge comparisons
                and Top-4 podium picks.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Switch
              id={finalistsSwitchId}
              checked={finalistsOnly}
              onCheckedChange={(checked) => setFinalistsOnly(checked)}
            />
            <Label htmlFor={finalistsSwitchId} className="cursor-pointer">
              Show Finalists Only
            </Label>
          </div>
        </div>

        <CollapsibleContent>
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
            {TRACKS.map((track) => {
              const trackData = results.tracks[track];
              const rows = deferredFinalistsOnly
                ? trackData.shortlist
                : trackData.projects;

              return (
                <Card key={track}>
                  <CardHeader>
                    <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                      <CardTitle>{TRACK_LABELS[track]}</CardTitle>
                      <Badge variant="outline">
                        Top {trackData.shortlistSize} finalists ·{" "}
                        {formatPercent(trackData.capture)} confidence
                      </Badge>
                    </div>
                    <CardDescription>
                      {trackData.projectCount} projects · {trackData.judgeCount}{" "}
                      judges · {trackData.comparisonCount} comparisons ·{" "}
                      {trackData.podiumCount} podiums submitted
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    {rows.length === 0 ? (
                      <p className="py-4 text-sm text-muted-foreground">
                        No ranked projects in this track yet.
                      </p>
                    ) : (
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead className="w-12">#</TableHead>
                            <TableHead>Project</TableHead>
                            <TableHead>Table</TableHead>
                            <TableHead className="text-right">Score</TableHead>
                            <TableHead className="text-right">
                              Finals Chance
                            </TableHead>
                            <TableHead className="text-right">
                              Reviews
                            </TableHead>
                            <TableHead>Status</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {rows.map((project) => (
                            <TableRow
                              key={project.projectId}
                              className="[content-visibility:auto] [contain-intrinsic-size:auto_44px]">
                              <TableCell className="font-mono tabular-nums">
                                {project.rank}
                              </TableCell>
                              <TableCell className="font-medium">
                                {project.name}
                              </TableCell>
                              <TableCell className="font-mono text-xs">
                                {project.location ?? "TBD"}
                              </TableCell>
                              <TableCell className="text-right font-mono text-xs tabular-nums">
                                {formatDecimal(project.theta, 2)}
                              </TableCell>
                              <TableCell className="text-right font-mono text-xs tabular-nums">
                                {formatPercent(project.topKProbability)}
                              </TableCell>
                              <TableCell className="text-right tabular-nums">
                                {project.completedViews}
                              </TableCell>
                              <TableCell>
                                <div className="flex flex-wrap gap-1">
                                  {project.isShortlisted
                                    ? TRACK_FINALIST_BADGE
                                    : null}
                                  {project.isAbsent ? ABSENT_BADGE : null}
                                  {!(project.isShortlisted || project.isAbsent)
                                    ? DASH_SPAN
                                    : null}
                                </div>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </CollapsibleContent>
      </Collapsible>

      <div className="flex flex-col gap-4">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <AwardIcon className="size-5 text-muted-foreground" />
            Hackathon Challenge Rankings &amp; Finalists
          </h2>
          <p className="text-sm text-muted-foreground">
            Top entries for each hackathon prize category, adjusted for judge
            scoring differences.
          </p>
        </div>

        {results.challenges.length === 0 ? (
          <Card>
            <CardContent className="py-6 text-sm text-muted-foreground">
              No hackathon challenges configured yet.
            </CardContent>
          </Card>
        ) : (
          <div className="flex flex-col gap-6">
            {results.challenges.map((challenge) => {
              const isOpen = !collapsedChallenges.has(challenge.challengeId);

              return (
                <Collapsible
                  key={challenge.challengeId}
                  open={isOpen}
                  onOpenChange={(open) =>
                    toggleChallenge(challenge.challengeId, open)
                  }>
                  <Card>
                    <CardHeader>
                      <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                        <div className="flex items-center gap-2">
                          <CollapsibleTrigger
                            render={
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={
                                  isOpen
                                    ? `Collapse ${challenge.name}`
                                    : `Expand ${challenge.name}`
                                }
                                className="shrink-0"
                              />
                            }>
                            <ChevronDownIcon
                              className={`size-4 transition-transform ${
                                isOpen ? "" : "-rotate-90"
                              }`}
                            />
                          </CollapsibleTrigger>
                          <CardTitle>{challenge.name}</CardTitle>
                        </div>
                        <Badge variant="outline">
                          {challenge.totalEntrants} entered projects
                        </Badge>
                      </div>
                      {challenge.description ? (
                        <CardDescription className="pl-10">
                          {challenge.description}
                        </CardDescription>
                      ) : null}
                    </CardHeader>
                    <CollapsibleContent>
                      <CardContent className="grid grid-cols-1 gap-6 xl:grid-cols-2">
                        {TRACKS.map((track) => {
                          const room = challenge.rooms[track];
                          const entrants = deferredFinalistsOnly
                            ? room.finalists
                            : room.entrants;

                          return (
                            <div key={track} className="flex flex-col gap-2">
                              <div className="flex items-center justify-between">
                                <h3 className="text-sm font-medium">
                                  {TRACK_LABELS[track]}
                                </h3>
                                <span className="text-xs text-muted-foreground">
                                  Up to {room.advanceCap} advance ·{" "}
                                  {room.finalists.length} advancing
                                </span>
                              </div>
                              {entrants.length === 0 ? (
                                <p className="rounded-md border p-3 text-xs text-muted-foreground">
                                  No entered projects in this track.
                                </p>
                              ) : (
                                <Table>
                                  <TableHeader>
                                    <TableRow>
                                      <TableHead className="w-10">#</TableHead>
                                      <TableHead>Project</TableHead>
                                      <TableHead className="text-right">
                                        Score
                                      </TableHead>
                                      <TableHead className="text-right">
                                        Avg. Quality
                                      </TableHead>
                                      <TableHead className="text-right">
                                        Reviews
                                      </TableHead>
                                      <TableHead>Status</TableHead>
                                    </TableRow>
                                  </TableHeader>
                                  <TableBody>
                                    {entrants.map((entrant) => (
                                      <TableRow
                                        key={entrant.projectId}
                                        className="[content-visibility:auto] [contain-intrinsic-size:auto_44px]">
                                        <TableCell className="font-mono tabular-nums">
                                          {entrant.rank}
                                        </TableCell>
                                        <TableCell>
                                          <div className="flex flex-col">
                                            <span className="font-medium">
                                              {entrant.name}
                                            </span>
                                            <span className="text-xs text-muted-foreground">
                                              Table {entrant.location ?? "TBD"}
                                            </span>
                                          </div>
                                        </TableCell>
                                        <TableCell className="text-right font-mono text-xs tabular-nums">
                                          {formatDecimal(entrant.merit, 2)}
                                        </TableCell>
                                        <TableCell className="text-right font-mono text-xs tabular-nums">
                                          {formatDecimal(
                                            entrant.meanExecution,
                                            2,
                                          )}{" "}
                                          / 3
                                        </TableCell>
                                        <TableCell className="text-right tabular-nums">
                                          {entrant.observationCount}
                                        </TableCell>
                                        <TableCell>
                                          <div className="flex flex-wrap gap-1">
                                            {entrant.advanced
                                              ? CHALLENGE_FINALIST_BADGE
                                              : null}
                                            {entrant.flagged ? (
                                              <Badge variant="destructive">
                                                <AlertTriangleIcon data-icon="inline-start" />
                                                Flagged (
                                                {entrant.zeroIntegrationJudges})
                                              </Badge>
                                            ) : null}
                                            {!(
                                              entrant.advanced ||
                                              entrant.flagged
                                            )
                                              ? DASH_SPAN
                                              : null}
                                          </div>
                                        </TableCell>
                                      </TableRow>
                                    ))}
                                  </TableBody>
                                </Table>
                              )}
                            </div>
                          );
                        })}
                      </CardContent>
                    </CollapsibleContent>
                  </Card>
                </Collapsible>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
