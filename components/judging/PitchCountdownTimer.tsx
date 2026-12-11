"use client";

import {
  HelpCircleIcon,
  MessageSquareIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  TimerIcon,
  XIcon,
} from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { judging } from "@/constants";

interface PitchCountdownTimerProps {
  questionMode?: QuestionBankMode;
  suppressOvertimeVibrations?: boolean;
}

const QUESTION_POOLS: Record<QuestionBankMode, readonly string[]> = {
  GENERIC: [...judging.questionBank.generic],
  GENERAL: [...judging.questionBank.generic, ...judging.questionBank.general],
  THEME: [...judging.questionBank.generic, ...judging.questionBank.theme],
};

const OVERTIME_BADGE = <Badge variant="destructive">Overtime</Badge>;
const QA_PROMPT_BADGE = (
  <Badge
    variant="outline"
    className="border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-400">
    <MessageSquareIcon data-icon="inline-start" />
    Good time for Q&amp;A
  </Badge>
);
const QA_PROMPT_MESSAGE = (
  <p className="text-xs text-amber-700 dark:text-amber-400">
    3:30 elapsed — consider wrapping up the pitch and asking questions.
  </p>
);

function getDisplaySecond(ms: number): number {
  return ms < 0 ? -Math.floor(Math.abs(ms) / 1000) : Math.ceil(ms / 1000);
}

function triggerVibration(pattern: number | number[]) {
  if (
    typeof navigator !== "undefined" &&
    typeof navigator.vibrate === "function"
  ) {
    navigator.vibrate(pattern);
  }
}

function formatSignedMs(ms: number): string {
  const isNegative = ms < 0;
  const absSeconds = isNegative
    ? Math.floor(Math.abs(ms) / 1000)
    : Math.ceil(ms / 1000);
  const minutes = Math.floor(absSeconds / 60);
  const seconds = absSeconds % 60;
  const prefix = isNegative ? "-" : "";
  return `${prefix}${minutes}:${String(seconds).padStart(2, "0")}`;
}

function PitchCountdownTimerImpl({
  questionMode = "GENERIC",
  suppressOvertimeVibrations = false,
}: PitchCountdownTimerProps) {
  const durationMs = judging.pitchCountdownDuration;
  const qaPromptAtMs = judging.pitchQuestionPromptAt;
  const overtimeIntervalMs = judging.pitchOvertimeVibrationInterval;

  const [remainingMs, setRemainingMs] = useState(durationMs);
  const [isRunning, setIsRunning] = useState(false);
  const [currentQuestion, setCurrentQuestion] = useState<string | null>(null);

  const endTimeRef = useRef<number | null>(null);
  const remainingMsRef = useRef(durationMs);
  const lastDisplaySecondRef = useRef(getDisplaySecond(durationMs));
  const hasVibratedQaRef = useRef<boolean>(false);
  const lastOvertimeMilestoneRef = useRef(-1);
  const suppressRef = useRef(suppressOvertimeVibrations);
  const usedQuestionIndicesRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    suppressRef.current = suppressOvertimeVibrations;
    // When re-enabling vibrations after lock renewal, sync milestone to current overtime bucket so we vibrate on the next 2-minute boundary.
    if (!suppressOvertimeVibrations && endTimeRef.current !== null) {
      const currentRemaining = endTimeRef.current - Date.now();
      if (currentRemaining <= 0) {
        lastOvertimeMilestoneRef.current = Math.floor(
          Math.abs(currentRemaining) / judging.pitchOvertimeVibrationInterval,
        );
      }
    }
  }, [suppressOvertimeVibrations]);

  const questionPool = QUESTION_POOLS[questionMode];

  useEffect(() => {
    if (!isRunning) {
      return;
    }

    if (endTimeRef.current === null) {
      endTimeRef.current = Date.now() + remainingMsRef.current;
    }

    const intervalId = window.setInterval(() => {
      if (endTimeRef.current === null) {
        return;
      }
      const nextRemaining = endTimeRef.current - Date.now();
      remainingMsRef.current = nextRemaining;

      const nextDisplaySecond = getDisplaySecond(nextRemaining);
      if (nextDisplaySecond !== lastDisplaySecondRef.current) {
        lastDisplaySecondRef.current = nextDisplaySecond;
        setRemainingMs(nextRemaining);
      }

      const elapsedMs = durationMs - nextRemaining;

      // 3:30 elapsed Q&A cue vibration
      if (
        !hasVibratedQaRef.current &&
        elapsedMs >= qaPromptAtMs &&
        nextRemaining > 0
      ) {
        hasVibratedQaRef.current = true;
        if (!suppressRef.current) {
          triggerVibration([180]);
        }
      }

      // 0:00 and every 2 minutes into negative overtime (-2:00, -4:00, ...)
      if (nextRemaining <= 0) {
        const milestone = Math.floor(
          Math.abs(nextRemaining) / overtimeIntervalMs,
        );
        if (milestone > lastOvertimeMilestoneRef.current) {
          lastOvertimeMilestoneRef.current = milestone;
          if (!suppressRef.current) {
            triggerVibration(
              milestone === 0 ? [300, 150, 300, 150, 400] : [250, 120, 250],
            );
          }
        }
      }
    }, 250);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [isRunning]);

  const handleStartOrResume = () => {
    endTimeRef.current = Date.now() + remainingMsRef.current;
    setIsRunning(true);
  };

  const handlePause = () => {
    if (endTimeRef.current !== null) {
      const nextRemaining = endTimeRef.current - Date.now();
      remainingMsRef.current = nextRemaining;
      lastDisplaySecondRef.current = getDisplaySecond(nextRemaining);
      setRemainingMs(nextRemaining);
    }
    endTimeRef.current = null;
    setIsRunning(false);
  };

  const handleReset = () => {
    endTimeRef.current = null;
    remainingMsRef.current = durationMs;
    lastDisplaySecondRef.current = getDisplaySecond(durationMs);
    hasVibratedQaRef.current = false;
    lastOvertimeMilestoneRef.current = -1;
    setIsRunning(false);
    setRemainingMs(durationMs);
  };

  const handlePickQuestion = () => {
    if (questionPool.length === 0) {
      return;
    }
    if (usedQuestionIndicesRef.current.size >= questionPool.length) {
      usedQuestionIndicesRef.current.clear();
    }
    const available: number[] = [];
    for (let i = 0; i < questionPool.length; i++) {
      if (!usedQuestionIndicesRef.current.has(i)) {
        available.push(i);
      }
    }
    const chosenIdx = available[Math.floor(Math.random() * available.length)];
    usedQuestionIndicesRef.current.add(chosenIdx);
    setCurrentQuestion(questionPool[chosenIdx]);
  };

  const isStarted = isRunning || remainingMs < durationMs;
  const elapsedMs = durationMs - remainingMs;
  const isOvertime = remainingMs <= 0;
  const isQaPromptActive = !isOvertime && elapsedMs >= qaPromptAtMs;

  return (
    <Card size="sm" className="w-full">
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <TimerIcon className="size-4 text-muted-foreground" />
            <span className="text-sm font-medium">Pitch Timer</span>
            <span
              className={`font-mono text-base font-bold tabular-nums ${
                isOvertime
                  ? "text-destructive"
                  : isQaPromptActive
                    ? "text-amber-600 dark:text-amber-400"
                    : ""
              }`}>
              {formatSignedMs(remainingMs)}
            </span>
            {isOvertime
              ? OVERTIME_BADGE
              : isQaPromptActive
                ? QA_PROMPT_BADGE
                : null}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {isRunning ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handlePause}>
                <PauseIcon data-icon="inline-start" />
                Pause
              </Button>
            ) : (
              <Button
                type="button"
                variant={isStarted ? "outline" : "default"}
                size="sm"
                onClick={handleStartOrResume}>
                <PlayIcon data-icon="inline-start" />
                {isStarted ? "Resume" : "Start Countdown"}
              </Button>
            )}
            {isStarted ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleReset}>
                <RotateCcwIcon data-icon="inline-start" />
                Reset
              </Button>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={handlePickQuestion}>
              <HelpCircleIcon data-icon="inline-start" />
              Give me a question
            </Button>
          </div>
        </div>

        {isQaPromptActive ? QA_PROMPT_MESSAGE : null}

        {currentQuestion ? (
          <div className="flex items-start justify-between gap-2 rounded-md border bg-muted/40 p-2.5 text-sm">
            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-muted-foreground uppercase">
                Suggested Question
              </span>
              <p className="leading-snug">{currentQuestion}</p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Another question"
                onClick={handlePickQuestion}>
                <RefreshCwIcon className="size-3.5" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Dismiss question"
                onClick={() => setCurrentQuestion(null)}>
                <XIcon className="size-3.5" />
              </Button>
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

export const PitchCountdownTimer = memo(PitchCountdownTimerImpl);
export type QuestionBankMode = "GENERIC" | "GENERAL" | "THEME";
