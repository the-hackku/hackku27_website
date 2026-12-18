"use client";

import { Copy, Download, RefreshCw } from "lucide-react";
import encodeQR from "qr";
import { useEffect, useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { regenerateGroupJoinCode } from "@/app/actions/groupRegistration/manage";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";

interface GroupQRCodeCardProps {
  organizationId: string;
  groupName: string;
  slug: string;
  onSlugRegenerated?(newSlug: string): void;
}

export function GroupQRCodeCard({
  organizationId,
  groupName,
  slug,
  onSlugRegenerated,
}: GroupQRCodeCardProps) {
  const [origin, setOrigin] = useState("");
  const [isRegenerating, startRegenerate] = useTransition();

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const joinPath = `/register/group/${slug}`;
  const joinUrl = origin ? `${origin}${joinPath}` : joinPath;

  const qrSvg = useMemo(() => encodeQR(joinUrl, "svg"), [joinUrl]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(joinUrl);
      toast.success("Invite link copied to clipboard.");
    } catch {
      toast.error("Could not copy invite link.");
    }
  };

  const handleDownloadSvg = () => {
    const blob = new Blob([qrSvg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${slug}-qr.svg`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadPng = () => {
    const matrix = encodeQR(joinUrl, "raw");
    const scale = 12;
    const margin = 4;
    const size = (matrix.length + margin * 2) * scale;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      toast.error("Unable to export PNG.");
      return;
    }
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = "#000000";
    for (let y = 0; y < matrix.length; y++) {
      for (let x = 0; x < matrix[y].length; x++) {
        if (matrix[y][x]) {
          ctx.fillRect(
            (x + margin) * scale,
            (y + margin) * scale,
            scale,
            scale,
          );
        }
      }
    }
    const pngUrl = canvas.toDataURL("image/png");
    const anchor = document.createElement("a");
    anchor.href = pngUrl;
    anchor.download = `${slug}-qr.png`;
    anchor.click();
  };

  const handleRegenerate = () => {
    startRegenerate(async () => {
      const result = await regenerateGroupJoinCode(organizationId);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success("Join code regenerated. Previous links are now invalid.");
      onSlugRegenerated?.(result.data.slug);
    });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Invite Link & QR Code</CardTitle>
        <CardDescription>
          Share this link or QR code with students joining{" "}
          <strong>{groupName}</strong>.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <InputGroup>
          <InputGroupInput
            value={joinUrl}
            readOnly
            aria-label="Group registration invite link"
          />
          <InputGroupAddon align="inline-end">
            <InputGroupButton onClick={handleCopy} variant="secondary">
              <Copy data-icon="inline-start" />
              Copy
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>

        <div className="flex flex-col items-center gap-4 rounded-lg border bg-background p-6">
          <div
            className="size-56 rounded-md bg-white p-3 shadow-xs [&>svg]:size-full"
            // biome-ignore lint/security/noDangerouslySetInnerHtml: SVG generated locally from trusted joinUrl via qr package
            dangerouslySetInnerHTML={{ __html: qrSvg }}
          />
          <div className="flex flex-wrap justify-center gap-2">
            <Button variant="outline" size="sm" onClick={handleDownloadPng}>
              <Download data-icon="inline-start" />
              Download PNG
            </Button>
            <Button variant="outline" size="sm" onClick={handleDownloadSvg}>
              <Download data-icon="inline-start" />
              Download SVG
            </Button>
          </div>
        </div>
      </CardContent>
      <CardFooter className="flex items-center justify-between gap-2 border-t pt-4">
        <p className="text-xs text-muted-foreground">
          Join code: <code className="font-mono">{slug}</code>
        </p>
        <AlertDialog>
          <AlertDialogTrigger
            render={
              <Button variant="outline" size="sm" disabled={isRegenerating} />
            }>
            {isRegenerating ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <RefreshCw data-icon="inline-start" />
            )}
            Regenerate Join Code
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Regenerate Join Code?</AlertDialogTitle>
              <AlertDialogDescription>
                This will immediately invalidate the current invite link and QR
                code for <strong>{groupName}</strong>. Existing members will
                remain in the group.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={handleRegenerate}>
                Regenerate
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardFooter>
    </Card>
  );
}
