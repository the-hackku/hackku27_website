"use client";

import { PauseIcon, PlayIcon, RotateCcwIcon, TimerIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import constants from "@/constants";

function formatRemainingMs(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function PitchCountdownTimer() {
  const durationMs = constants.pitchCountdownDuration;
  const [remainingMs, setRemainingMs] = useState(durationMs);
  const [isRunning, setIsRunning] = useState(false);
  const [hasFinished, setHasFinished] = useState(false);
  const endTimeRef = useRef<number | null>(null);
  const hasVibratedRef = useRef(false);

  useEffect(() => {
    if (!isRunning) {
      return;
    }

    if (endTimeRef.current === null) {
      endTimeRef.current = Date.now() + remainingMs;
    }

    const intervalId = window.setInterval(() => {
      if (endTimeRef.current === null) {
        return;
      }
      const nextRemaining = Math.max(0, endTimeRef.current - Date.now());
      setRemainingMs(nextRemaining);

      if (nextRemaining === 0) {
        setIsRunning(false);
        setHasFinished(true);
        endTimeRef.current = null;
        if (
          !hasVibratedRef.current &&
          typeof navigator !== "undefined" &&
          typeof navigator.vibrate === "function"
        ) {
          hasVibratedRef.current = true;
          navigator.vibrate([300, 150, 300, 150, 400]);
        }
      }
    }, 250);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [isRunning, remainingMs]);

  const handleStartOrResume = () => {
    const startFrom = remainingMs === 0 ? durationMs : remainingMs;
    if (remainingMs === 0) {
      setRemainingMs(durationMs);
    }
    hasVibratedRef.current = false;
    setHasFinished(false);
    endTimeRef.current = Date.now() + startFrom;
    setIsRunning(true);
  };

  const handlePause = () => {
    if (endTimeRef.current !== null) {
      setRemainingMs(Math.max(0, endTimeRef.current - Date.now()));
    }
    endTimeRef.current = null;
    setIsRunning(false);
  };

  const handleReset = () => {
    endTimeRef.current = null;
    hasVibratedRef.current = false;
    setIsRunning(false);
    setHasFinished(false);
    setRemainingMs(durationMs);
  };

  const isStarted = isRunning || remainingMs < durationMs;

  return (
    <Card size="sm" className="w-full">
      <CardContent className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <TimerIcon className="size-4 text-muted-foreground" />
          <span className="text-sm font-medium">Pitch Timer</span>
          <span
            className={`font-mono text-base font-bold tabular-nums ${
              hasFinished ? "text-destructive" : ""
            }`}>
            {formatRemainingMs(remainingMs)}
          </span>
          {hasFinished ? (
            <Badge variant="destructive">Time&apos;s Up</Badge>
          ) : null}
        </div>
        <div className="flex items-center gap-1.5">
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
              variant={isStarted && !hasFinished ? "outline" : "default"}
              size="sm"
              onClick={handleStartOrResume}>
              <PlayIcon data-icon="inline-start" />
              {hasFinished
                ? "Restart"
                : isStarted
                  ? "Resume"
                  : "Start Countdown"}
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
        </div>
      </CardContent>
    </Card>
  );
}
