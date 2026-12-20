import { Check, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import {
  computeGroupProgressSteps,
  GROUP_PROGRESS_STAGE_LABELS,
  type GroupProgressStage,
  type GroupProgressStepStatus,
} from "@/types/schemas/groupRegistrationOrg";

interface GroupProgressTrackerProps {
  stage: GroupProgressStage;
  requireApproval?: boolean;
  variant?: "full" | "compact";
  className?: string;
}

function getConnectorClass(
  leftState: GroupProgressStepStatus["state"],
  rightState: GroupProgressStepStatus["state"],
): string {
  if (leftState === "completed" && rightState === "completed") {
    return "bg-primary";
  }
  if (leftState === "completed" && rightState === "current") {
    return "bg-primary/60";
  }
  if (leftState === "completed" && rightState === "blocked") {
    return "bg-destructive/50";
  }
  return "bg-border";
}

export function GroupProgressTracker({
  stage,
  requireApproval,
  variant = "full",
  className,
}: GroupProgressTrackerProps) {
  const steps = computeGroupProgressSteps(stage, { requireApproval });
  const stageLabel = GROUP_PROGRESS_STAGE_LABELS[stage];

  if (variant === "compact") {
    const badgeVariant =
      stage === "complete"
        ? "default"
        : stage === "approval_rejected" || stage === "blocked"
          ? "destructive"
          : "secondary";

    return (
      <div className={cn("flex flex-col gap-1.5", className)}>
        <div className="flex items-center gap-2">
          <Badge variant={badgeVariant} className="text-xs">
            {stageLabel}
          </Badge>
        </div>
        <ol
          aria-label={`Progress: ${stageLabel}`}
          className="flex items-center">
          {steps.map((step, index) => {
            const nextStep = steps[index + 1];
            return (
              <li
                key={step.id}
                title={`${step.label}: ${step.state}`}
                className="flex items-center">
                <span
                  className={cn(
                    "flex size-4 items-center justify-center rounded-full border text-[10px] font-medium transition-colors",
                    step.state === "completed" &&
                      "border-primary bg-primary text-primary-foreground",
                    step.state === "current" &&
                      "border-primary bg-primary/15 text-primary ring-2 ring-primary/25",
                    step.state === "blocked" &&
                      "border-destructive bg-destructive text-destructive-foreground",
                    step.state === "upcoming" &&
                      "border-muted-foreground/30 bg-background text-muted-foreground",
                  )}>
                  {step.state === "completed" ? (
                    <Check className="size-2.5" strokeWidth={3} />
                  ) : step.state === "blocked" ? (
                    <X className="size-2.5" strokeWidth={3} />
                  ) : step.state === "current" ? (
                    <span className="size-1.5 rounded-full bg-primary" />
                  ) : null}
                </span>
                {nextStep ? (
                  <span
                    aria-hidden="true"
                    className={cn(
                      "h-0.5 w-3.5 transition-colors",
                      getConnectorClass(step.state, nextStep.state),
                    )}
                  />
                ) : null}
              </li>
            );
          })}
        </ol>
      </div>
    );
  }

  return (
    <nav
      aria-label="Group registration progress"
      className={cn("w-full", className)}>
      <ol className="flex items-start justify-between">
        {steps.map((step, index) => {
          const prevStep = steps[index - 1];
          const nextStep = steps[index + 1];
          return (
            <li
              key={step.id}
              aria-current={step.state === "current" ? "step" : undefined}
              className="flex flex-1 flex-col items-center text-center">
              <div className="flex w-full items-center">
                <div
                  aria-hidden="true"
                  className={cn(
                    "h-0.5 flex-1 transition-colors",
                    index === 0
                      ? "bg-transparent"
                      : getConnectorClass(prevStep.state, step.state),
                  )}
                />
                <div
                  className={cn(
                    "flex size-7 shrink-0 items-center justify-center rounded-full border-2 text-xs font-semibold transition-colors",
                    step.state === "completed" &&
                      "border-primary bg-primary text-primary-foreground",
                    step.state === "current" &&
                      "border-primary bg-background text-primary ring-4 ring-primary/15",
                    step.state === "blocked" &&
                      "border-destructive bg-destructive text-destructive-foreground",
                    step.state === "upcoming" &&
                      "border-muted-foreground/30 bg-background text-muted-foreground",
                  )}>
                  {step.state === "completed" ? (
                    <Check className="size-3.5" strokeWidth={2.5} />
                  ) : step.state === "blocked" ? (
                    <X className="size-3.5" strokeWidth={2.5} />
                  ) : (
                    index + 1
                  )}
                </div>
                <div
                  aria-hidden="true"
                  className={cn(
                    "h-0.5 flex-1 transition-colors",
                    !nextStep
                      ? "bg-transparent"
                      : getConnectorClass(step.state, nextStep.state),
                  )}
                />
              </div>
              <span
                className={cn(
                  "mt-1.5 px-1 text-[11px] leading-tight sm:text-xs",
                  step.state === "current" && "font-semibold text-foreground",
                  step.state === "completed" && "font-medium text-foreground",
                  step.state === "blocked" && "font-semibold text-destructive",
                  step.state === "upcoming" && "text-muted-foreground",
                )}>
                {step.label}
              </span>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
