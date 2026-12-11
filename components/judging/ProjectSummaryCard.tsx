import { ExternalLinkIcon, MapPinIcon } from "lucide-react";
import { memo } from "react";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { JudgingProjectDTO } from "@/types/components/judging";

interface ProjectSummaryCardProps {
  variant: "current" | "previous";
  project: JudgingProjectDTO;
}

function isSafeHttpUrl(url: string): boolean {
  return url.startsWith("https://") || url.startsWith("http://");
}

const VARIANT_BADGES = {
  current: <Badge variant="default">Current Project</Badge>,
  previous: <Badge variant="outline">Previous Project</Badge>,
};

function ProjectSummaryCardImpl({ variant, project }: ProjectSummaryCardProps) {
  const isCurrent = variant === "current";
  const tableLabel = project.location
    ? `Table ${project.location}`
    : "Table Unassigned";

  return (
    <Card
      size={isCurrent ? "default" : "sm"}
      className={cn(
        "w-full",
        isCurrent ? "ring-2 ring-primary" : "bg-muted/50",
      )}>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          {VARIANT_BADGES[variant]}
          <Badge
            variant="secondary"
            className={cn(isCurrent ? "px-3 py-1 text-sm font-bold" : "")}>
            <MapPinIcon data-icon="inline-start" />
            {tableLabel}
          </Badge>
        </div>
        <CardTitle
          className={cn(
            isCurrent
              ? "text-xl font-bold tracking-tight"
              : "text-base font-semibold",
          )}>
          {project.name}
        </CardTitle>
        {!isCurrent ? (
          <CardDescription className="line-clamp-2">
            {project.description}
          </CardDescription>
        ) : null}
      </CardHeader>

      {isCurrent ? (
        <CardContent className="flex flex-col gap-3">
          <p className="text-sm leading-relaxed whitespace-pre-line text-muted-foreground">
            {project.description}
          </p>
          {isSafeHttpUrl(project.repoURL) ? (
            <div>
              <a
                href={project.repoURL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-primary underline underline-offset-4">
                View Project Repository
                <ExternalLinkIcon className="size-3.5" />
              </a>
            </div>
          ) : null}
        </CardContent>
      ) : null}
    </Card>
  );
}

export const ProjectSummaryCard = memo(ProjectSummaryCardImpl);
