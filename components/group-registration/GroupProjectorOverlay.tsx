"use client";

import { Copy, Minimize2, RefreshCw, Users } from "lucide-react";
import encodeQR from "qr";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  type GroupProjectorStats,
  getGroupProjectorStats,
} from "@/app/actions/groupRegistration/manage";
import { useDialogStackItem } from "@/components/providers/DialogStackProvider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { GroupRegistrationSummary } from "@/types/schemas/groupRegistrationOrg";

interface GroupProjectorOverlayProps {
  group: GroupRegistrationSummary;
  open: boolean;
  onClose(): void;
}

const AUTO_REFRESH_INTERVAL_MS = 30_000;

export function GroupProjectorOverlay({
  group,
  open,
  onClose,
}: GroupProjectorOverlayProps) {
  const isTop = useDialogStackItem(open);
  const [origin, setOrigin] = useState("");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [stats, setStats] = useState<GroupProjectorStats>(() => ({
    joinedCount: group.members.length,
    headCount: group.metadata.headCount,
    completedCount: group.members.filter((m) => m.isRegistered).length,
    pendingApprovalCount: group.pendingRequests.length,
    requireApproval: Boolean(group.metadata.requireApproval),
  }));

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  useEffect(() => {
    setStats({
      joinedCount: group.members.length,
      headCount: group.metadata.headCount,
      completedCount: group.members.filter((m) => m.isRegistered).length,
      pendingApprovalCount: group.pendingRequests.length,
      requireApproval: Boolean(group.metadata.requireApproval),
    });
  }, [group]);

  const refreshStats = useCallback(async () => {
    setIsRefreshing(true);
    try {
      const result = await getGroupProjectorStats(group.id);
      if (result.success) {
        setStats(result.data);
      }
    } finally {
      setIsRefreshing(false);
    }
  }, [group.id]);

  useEffect(() => {
    if (!open) {
      return;
    }

    const requestFs = async () => {
      try {
        if (!document.fullscreenElement) {
          await document.documentElement.requestFullscreen?.();
        }
      } catch {
        // Fallback cleanly to the fixed fullscreen overlay when browser denies Fullscreen API
      }
    };
    requestFs();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);

    const intervalId = window.setInterval(() => {
      refreshStats();
    }, AUTO_REFRESH_INTERVAL_MS);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.clearInterval(intervalId);
      if (document.fullscreenElement) {
        document.exitFullscreen?.().catch(() => {
          // Ignore exitFullscreen errors
        });
      }
    };
  }, [open, onClose, refreshStats]);

  const joinPath = `/register/group/${group.slug}`;
  const joinUrl = origin ? `${origin}${joinPath}` : joinPath;
  const qrSvg = useMemo(() => encodeQR(joinUrl, "svg"), [joinUrl]);

  if (!(open && isTop)) {
    return null;
  }

  const memberCountLabel =
    stats.headCount !== undefined
      ? `${stats.joinedCount} / ${stats.headCount} joined`
      : `${stats.joinedCount} joined`;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(joinUrl);
      toast.success("Invite link copied to clipboard.");
    } catch {
      toast.error("Could not copy invite link.");
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Projector view for ${group.name}`}
      className="fixed inset-0 z-50 flex flex-col justify-between overflow-y-auto bg-background p-6 sm:p-10">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">
            {group.name}
          </h2>
          <Badge variant="secondary" className="text-sm">
            {group.metadata.registrationType === "visiting"
              ? "Visiting Group"
              : "Participating Group"}
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={isRefreshing}
            onClick={refreshStats}>
            {isRefreshing ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <RefreshCw data-icon="inline-start" />
            )}
            Refresh
          </Button>
          <Button variant="outline" size="sm" onClick={onClose}>
            <Minimize2 data-icon="inline-start" />
            Exit Fullscreen
          </Button>
        </div>
      </div>

      <div className="my-8 flex flex-col items-center justify-center gap-6 text-center">
        <p className="text-base text-muted-foreground sm:text-lg">
          Scan the QR code or visit the link below to join this group
          registration
        </p>
        <div
          className="size-64 rounded-2xl border bg-white p-5 shadow-md sm:size-80 md:size-96 [&>svg]:size-full"
          // biome-ignore lint/security/noDangerouslySetInnerHtml: SVG generated locally from trusted joinUrl via qr package
          dangerouslySetInnerHTML={{ __html: qrSvg }}
        />
        <div className="flex max-w-full flex-wrap items-center justify-center gap-3 rounded-xl border bg-muted/40 px-4 py-3">
          <code className="break-all font-mono text-base font-semibold sm:text-xl">
            {joinUrl}
          </code>
          <Button variant="secondary" size="sm" onClick={handleCopy}>
            <Copy data-icon="inline-start" />
            Copy
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-center gap-3 border-t pt-6">
        <Badge variant="secondary" className="gap-1.5 px-3 py-1.5 text-sm">
          <Users className="size-4" />
          {memberCountLabel}
        </Badge>
        <Badge variant="default" className="px-3 py-1.5 text-sm">
          {stats.completedCount} registered
        </Badge>
        {stats.requireApproval || stats.pendingApprovalCount > 0 ? (
          <Badge variant="outline" className="px-3 py-1.5 text-sm">
            {stats.pendingApprovalCount} awaiting approval
          </Badge>
        ) : null}
      </div>
    </div>
  );
}
