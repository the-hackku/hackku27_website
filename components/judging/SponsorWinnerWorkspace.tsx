"use client";

import { CheckCircle2Icon, SearchIcon, TrophyIcon } from "lucide-react";
import { useDeferredValue, useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { setSponsorWinner } from "@/app/actions/judging/finals";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import type { SponsorCandidateProjectDTO } from "@/types/components/judging";

interface SponsorWinnerWorkspaceProps {
  challengeName: string;
  candidates: SponsorCandidateProjectDTO[];
  initialWinnerProjectId: string | null;
  canEdit: boolean;
}

const WINNER_STATUS_BADGES = {
  selected: (
    <Badge variant="default">
      <CheckCircle2Icon data-icon="inline-start" />
      Winner Selected
    </Badge>
  ),
  none: <Badge variant="outline">No Winner Yet</Badge>,
};

const VISITED_BADGE = (
  <Badge variant="secondary" className="text-[10px]">
    Visited
  </Badge>
);

export function SponsorWinnerWorkspace({
  challengeName,
  candidates,
  initialWinnerProjectId,
  canEdit,
}: SponsorWinnerWorkspaceProps) {
  const [selectedProjectId, setSelectedProjectId] = useState<string>(
    initialWinnerProjectId ?? "",
  );
  const [savedProjectId, setSavedProjectId] = useState<string | null>(
    initialWinnerProjectId,
  );
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [saving, startSaveTransition] = useTransition();

  const candidateById = useMemo(
    () => new Map(candidates.map((c) => [c.id, c])),
    [candidates],
  );

  const filteredCandidates = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    if (!q) {
      return candidates;
    }
    return candidates.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        (c.location?.toLowerCase().includes(q) ?? false) ||
        c.description.toLowerCase().includes(q),
    );
  }, [candidates, deferredSearch]);

  const savedProject = savedProjectId
    ? (candidateById.get(savedProjectId) ?? null)
    : null;

  const handleSave = () => {
    if (!selectedProjectId) {
      toast.error("Select a project first.");
      return;
    }
    startSaveTransition(async () => {
      try {
        const result = await setSponsorWinner({ projectId: selectedProjectId });
        if (!result.success) {
          toast.error(result.error);
          return;
        }
        setSavedProjectId(selectedProjectId);
        toast.success("Sponsor challenge winner saved.");
      } catch {
        toast.error("Failed to save sponsor winner.");
      }
    });
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-lg">
            <TrophyIcon className="size-5 text-amber-500" />
            {challengeName} · Select Winner
          </CardTitle>
          {WINNER_STATUS_BADGES[savedProject ? "selected" : "none"]}
        </div>
        <CardDescription>
          {canEdit
            ? "Choose the 1st place winner for your sponsor challenge. You can change your selection anytime before judging ends."
            : "Judging has ended. Your final sponsor challenge winner is locked in."}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {savedProject ? (
          <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/30 px-3 py-2.5">
            <div className="flex flex-col">
              <span className="text-xs font-medium text-muted-foreground uppercase">
                Current 1st Place Winner
              </span>
              <span className="text-sm font-semibold">{savedProject.name}</span>
            </div>
            <span className="font-mono text-xs text-muted-foreground">
              Table {savedProject.location ?? "TBD"}
            </span>
          </div>
        ) : null}

        {canEdit ? (
          <>
            <div className="relative">
              <SearchIcon className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search entered projects by name or table..."
                className="pl-8"
              />
            </div>

            {filteredCandidates.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted-foreground">
                No matching projects entered in this sponsor challenge.
              </p>
            ) : (
              <div className="flex max-h-80 flex-col gap-2 overflow-y-auto pr-1">
                {filteredCandidates.map((candidate) => {
                  const isSelected = selectedProjectId === candidate.id;
                  return (
                    <button
                      key={candidate.id}
                      type="button"
                      onClick={() => setSelectedProjectId(candidate.id)}
                      className={`flex items-start justify-between gap-3 rounded-md border p-3 text-left transition-colors [content-visibility:auto] [contain-intrinsic-size:auto_72px] ${
                        isSelected
                          ? "border-primary bg-primary/5 ring-1 ring-primary/30"
                          : "hover:bg-muted/50"
                      }`}>
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <span className="truncate text-sm font-medium">
                          {candidate.name}
                        </span>
                        <span className="line-clamp-2 text-xs text-muted-foreground">
                          {candidate.description}
                        </span>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <span className="font-mono text-xs text-muted-foreground">
                          Table {candidate.location ?? "TBD"}
                        </span>
                        {candidate.visitedByJudge ? VISITED_BADGE : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            <Button
              disabled={
                saving ||
                !selectedProjectId ||
                selectedProjectId === savedProjectId
              }
              onClick={handleSave}>
              {saving ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <TrophyIcon data-icon="inline-start" />
              )}
              {savedProjectId ? "Update Winner" : "Save Winner"}
            </Button>
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}
