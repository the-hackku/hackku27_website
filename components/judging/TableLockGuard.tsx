"use client";

import { AlertTriangleIcon, ClockIcon, RefreshCwIcon } from "lucide-react";
import {
  memo,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useTransition,
} from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { judging } from "@/constants";

interface TableLockGuardProps {
  lockExpiresAt: string | null;
  isTrackJudge?: boolean;
  onExtendLock(): Promise<
    | { success: true; judgeLockExpiresAt: string }
    | { success: false; error: string }
  >;
  onLockExtensionFailed(): Promise<void>;
  onLockWarningChange?(isWarningActive: boolean): void;
}

function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function triggerLockAlertVibration() {
  if (
    typeof navigator !== "undefined" &&
    typeof navigator.vibrate === "function"
  ) {
    navigator.vibrate([250, 120, 250, 120, 350]);
  }
}

function TableLockGuardImpl({
  lockExpiresAt,
  isTrackJudge = false,
  onExtendLock,
  onLockExtensionFailed,
  onLockWarningChange,
}: TableLockGuardProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [isExtending, startExtendTransition] = useTransition();
  const vibratedForExpiryRef = useRef<string | null>(null);

  const expiresMs = lockExpiresAt ? new Date(lockExpiresAt).getTime() : null;

  useEffect(() => {
    if (expiresMs === null) {
      return;
    }

    let timeoutId: number | undefined;
    let intervalId: number | undefined;

    const startWarningTicker = () => {
      setNowMs(Date.now());
      intervalId = window.setInterval(() => {
        const current = Date.now();
        setNowMs(current);
        if (current >= expiresMs && intervalId !== undefined) {
          window.clearInterval(intervalId);
          intervalId = undefined;
        }
      }, 1000);
    };

    const current = Date.now();
    setNowMs(current);
    const msUntilWarning = expiresMs - judging.lockWarningThreshold - current;

    if (current >= expiresMs) {
      return;
    }

    if (msUntilWarning > 0) {
      timeoutId = window.setTimeout(startWarningTicker, msUntilWarning);
    } else {
      startWarningTicker();
    }

    return () => {
      if (timeoutId !== undefined) {
        window.clearTimeout(timeoutId);
      }
      if (intervalId !== undefined) {
        window.clearInterval(intervalId);
      }
    };
  }, [expiresMs]);

  const remainingMs = expiresMs !== null ? expiresMs - nowMs : null;
  const isExpired = remainingMs !== null && remainingMs <= 0;
  const isWarning =
    remainingMs !== null &&
    remainingMs > 0 &&
    remainingMs <= judging.lockWarningThreshold;
  const isAlertActive = isWarning || isExpired;

  const notifyLockWarningChange = useEffectEvent((active: boolean) => {
    onLockWarningChange?.(active);
  });

  useEffect(() => {
    notifyLockWarningChange(isAlertActive);
  }, [isAlertActive]);

  useEffect(() => {
    return () => {
      notifyLockWarningChange(false);
    };
  }, []);

  useEffect(() => {
    if (
      isAlertActive &&
      lockExpiresAt &&
      vibratedForExpiryRef.current !== lockExpiresAt
    ) {
      vibratedForExpiryRef.current = lockExpiresAt;
      triggerLockAlertVibration();
    }
  }, [isAlertActive, lockExpiresAt]);

  const handleExtend = (fromExpiredDialog: boolean) => {
    startExtendTransition(async () => {
      try {
        const result = await onExtendLock();
        if (result.success) {
          toast.success("Table lock extended for another 10 minutes.");
          return;
        }
        toast.error(result.error);
        if (fromExpiredDialog) {
          await onLockExtensionFailed();
        }
      } catch {
        toast.error("Failed to extend table lock.");
        if (fromExpiredDialog) {
          await onLockExtensionFailed();
        }
      }
    });
  };

  if (!lockExpiresAt) {
    return null;
  }

  return (
    <>
      {isWarning ? (
        <Alert className="border-amber-500/50 bg-amber-500/10">
          <ClockIcon className="size-4 text-amber-600 dark:text-amber-400" />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-col gap-0.5">
              <AlertTitle className="text-amber-800 dark:text-amber-300">
                Table Lock Expiring Soon ({formatCountdown(remainingMs ?? 0)})
              </AlertTitle>
              <AlertDescription className="text-amber-800/90 dark:text-amber-200/90">
                Your table lock will expire soon. Wrap up your evaluation or
                extend your lock if you need more time.
              </AlertDescription>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isExtending}
              onClick={() => handleExtend(false)}>
              {isExtending ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <RefreshCwIcon data-icon="inline-start" />
              )}
              Extend Lock
            </Button>
          </div>
        </Alert>
      ) : null}

      <AlertDialog open={isExpired} onOpenChange={() => {}}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-destructive">
              <AlertTriangleIcon className="size-5" />
              Table Lock Expired
            </AlertDialogTitle>
            <AlertDialogDescription>
              Your table lock has expired. You can attempt to extend your lock
              to continue evaluating this project.
              {isTrackJudge
                ? " If extending fails because another judge has claimed this table, any completed challenge scores will still be saved without recording a track comparison, and you will be taken back to request your next project."
                : " If extending fails because another judge or panel has claimed this table, you will be taken back to continue judging."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button
              type="button"
              disabled={isExtending}
              onClick={() => handleExtend(true)}>
              {isExtending ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <RefreshCwIcon data-icon="inline-start" />
              )}
              Attempt to Extend Lock
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export const TableLockGuard = memo(TableLockGuardImpl);
